import { RoomView } from './room.js';
import { createDaylightUniforms } from './sunlight.js';
import { envFor, distanceTo, withSpans, clash, sameBounds } from './generate/world.js';

/**
 * The rooms next to you, drawn and lit exactly like the room you stand in
 * (their own daylight, sun patches, light shafts and dust, see RoomView
 * `lite`), so crossing into one changes nothing on screen: no light pouring
 * in again, no surface switching shading. Two kinds:
 *
 *   rooms     the rooms you shaped, nearest first (up to MAX_ROOMS within
 *             LIT_DIST); farther ones stay simple massing (worldView.js)
 *   phantoms  the ghost cells you could step into next (world.phantoms), like
 *             chunks loading ahead of you: each fades in as you walk up to
 *             the wall it lies behind and is exactly the room that spawns
 *             when you cross, so the "next block" is already there
 *
 * A small pool of lite RoomViews is reused (rebuilt only when a room's state
 * changes), to keep the frame rate on an integrated GPU.
 */

const LIT_DIST = 16;  // m from you to a shaped room's footprint
const MAX_ROOMS = 3;
const MAX_PHANTOMS = 4;
const SHOW = [0.35, 3.0]; // m from you to a phantom: fully there .. gone
const ease = (t) => t * t * (3 - 2 * t);

export class WorldLight {
  constructor(scene, world) {
    this.scene = scene;
    this.world = world;
    this.pool = []; // { view, key, state }
    this.envs = new Map(); // room id -> { key, src, state }: its state with a fresh env
    this.enabled = true;
  }

  /**
   * Choose and refresh the lit rooms for this frame. Returns the ids of the
   * shaped rooms drawn here (worldView draws only their outside).
   *   phantoms  show the cells ahead (walk-through on)
   */
  /** The sun moved (sunlight.js setSun): every room next door works out its sun patches again. */
  resun() {
    for (const s of this.pool) s.state = null;
  }

  update(eye, { phantoms = true, dt = 1 / 60 } = {}) {
    const w = this.world;
    const want = [];
    const others = this.enabled ? w.others() : [];
    const near = others
      .map((r) => ({ r, d: distanceTo(r.state, eye) }))
      .filter((x) => x.d < LIT_DIST)
      .sort((a, b) => a.d - b.d)
      .slice(0, MAX_ROOMS);
    const cells = this.enabled && phantoms ? w.phantoms(eye, near.map((x) => x.r.id).sort((a, b) => a - b)) : [];
    this.cells = cells;
    const envKey = `${w.version}:${w.activeId}:${cells.map((c) => c.key).join('|')}`;
    for (const { r, d } of near) {
      // A fresh env (neighbours as they are now), as #activate will set it when you walk in.
      let c = this.envs.get(r.id);
      if (!c) this.envs.set(r.id, (c = {}));
      if (c.key !== envKey || c.src !== r.state) {
        c.key = envKey;
        c.src = r.state;
        c.state = withSpans({ ...r.state, env: envFor(r.state, w.others(r.id)) }, cells);
      }
      want.push({ key: `room:${r.id}`, id: r.id, state: c.state, presence: 1, d });
    }
    // Phantoms are always assigned (their half of a doorway's reveals is always drawn). The
    // cells ahead of you fade in as you come near; the rest of a phantom costs nothing while out.
    for (const ph of cells) {
      const d = distanceTo(ph.state, eye);
      const t = Math.min(1, Math.max(0, (d - SHOW[0]) / (SHOW[1] - SHOW[0])));
      want.push({ key: ph.key, state: ph.state, presence: ph.owner === w.activeId ? 1 - ease(t) : 0, d });
    }

    // Keep the views already showing a wanted room; give the rest to free views.
    const keep = new Set();
    for (const it of want) {
      const slot = this.pool.find((s) => s.key === it.key);
      if (slot) { it.slot = slot; keep.add(slot); }
    }
    const k = 1 - Math.exp(-dt * 6); // presence eases (nothing pops in or out)
    // A phantom no longer wanted fades out where it is (unless a room or another phantom now
    // stands there: then it goes at once, so nothing is ever drawn twice).
    const taken = [w.design.state, ...others.map((r) => r.state), ...cells.map((c) => c.state)].map((x) => x.bounds);
    for (const s of this.pool) {
      if (keep.has(s) || !s.key) continue;
      s.shown -= s.shown * k;
      if (!s.key.startsWith('ph:') || s.shown < 0.01 || taken.some((q) => clash(q, s.state.bounds))) {
        s.key = '';
        s.view.group.visible = false;
        continue;
      }
      s.view.setPresence(s.shown, s.order, { reveals: false });
    }
    // The room you just left, if it was untouched, is a phantom now: already on screen.
    const left = this.lastActive && this.lastActive.id !== w.activeId ? this.lastActive.bounds : null;
    for (const it of want) {
      if (it.slot) continue;
      let slot = this.pool.find((s) => !s.key);
      if (!slot) {
        const view = new RoomView(this.scene, { daylight: createDaylightUniforms(), lite: true });
        slot = { view, key: '', state: null, shown: 0 };
        this.pool.push(slot);
      }
      slot.key = it.key;
      slot.state = null;
      slot.shown = it.id || (left && sameBounds(left, it.state.bounds)) ? it.presence : 0;
      it.slot = slot;
    }
    this.lastActive = { id: w.activeId, bounds: { ...w.design.state.bounds } };
    const lit = new Set();
    for (const it of want) {
      const s = it.slot;
      if (s.state !== it.state) {
        s.state = it.state;
        s.view.update(it.state, { steady: true });
        s.view.settle();
      }
      s.shown = it.id ? 1 : s.shown + (it.presence - s.shown) * k;
      if (Math.abs(it.presence - s.shown) < 1e-3) s.shown = it.presence;
      s.order = -0.5 - 0.001 * it.d; // farther rooms first, all before yours
      s.view.group.visible = true;
      s.view.setPresence(s.shown, s.order);
      if (it.id) lit.add(it.id);
    }
    return lit;
  }

  /**
   * The phantom cells around the room you are in (RoomView.cells): the room
   * draws its side of a wall shared with one like a shared wall. Returns
   * true when they changed (the room must be rebuilt).
   */
  applyCells(room) {
    const key = this.cells?.map((c) => c.key).join('|') ?? '';
    if (key === this.cellKey) return false;
    this.cellKey = key;
    room.cells = this.cells ?? [];
    return true;
  }

  tick(dt, eye) {
    for (const s of this.pool) {
      if (!s.key) continue;
      s.view.light.eye = eye;
      s.view.tick(dt);
    }
  }
}
