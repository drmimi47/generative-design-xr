import { ROOM, WALK_MARGIN, toRhino, round } from './config.js';
import { WALLS, WALL_T, skylightsOf } from './generate/model.js';
import {
  WALK, inside, roomAt, crossedWall, wallSolids, collide, spawnBounds, ghostRoom,
  sharedWalls, envFor, pullShared, pushShared, markDoorway, phantomCells, sameBounds, fitsAmong, clash,
} from './generate/world.js';

/**
 * The walkable world: every room you have shaped, plus the one you are in.
 * Plain logic (no three.js), so Node can check it (scripts/check-engine.mjs).
 *
 * The Design object always holds the ACTIVE room (the one you stand in), so
 * the feel dial, edge editing, the diff, daylight, undo and the exchange keep
 * working on one room exactly as before. Each room record keeps its own
 * state, undo stack and history; walking into another room swaps them in.
 *
 *   rooms       [{ id, state, undoStack, history, ref }]
 *   kept        a room you changed (it has history or undo steps); a ghost
 *               room you never touched is dropped once you walk out of it,
 *               so ghost space follows you like loaded chunks
 *   neighbours  a room's walls stop at other rooms (state.env, used by the
 *               search and edge editing); a wall two rooms share stays put,
 *               and its openings / built status are mirrored to the other
 *               side whenever the active room changes
 */
export class World {
  constructor(design, { size = ROOM } = {}) {
    this.design = design;
    this.size = { width: size.width, depth: size.depth }; // a fresh ghost room's length in the direction you walk
    this.rooms = [{ id: 1, state: design.state, undoStack: design.undoStack, history: design.history, ref: null }];
    this.activeId = 1;
    this.nextId = 2;
    this.version = 0;      // bumps on any change to any room (WorldView rebuilds)
    this.recall = false;   // a wall moved past you: glide back inside first
    this.onSwitch = null;  // (room, { spawned, from, dropped }) => void
    this.solids = null;
    this.ghosts = { key: '', p: null, list: [] }; // phantom cells around you (see phantoms())
    design.prepare = (next, prev) => this.#prepare(next, prev);
    // An undo may not grow the room into one built next to it since.
    design.canRestore = (next) => fitsAmong(next, this.others());
  }

  get active() {
    return this.rooms.find((r) => r.id === this.activeId);
  }

  /** The live state of a room (the active one lives in the Design). */
  stateOf(r) {
    return r.id === this.activeId ? this.design.state : r.state;
  }

  others(id = this.activeId) {
    return this.rooms.filter((r) => r.id !== id).map((r) => ({ ...r, state: this.stateOf(r) }));
  }

  /** A room you changed stays; an untouched ghost room is dropped when you leave it. */
  isKept(r) {
    const rec = r.id === this.activeId ? this.design : r;
    return rec.history.length > 0 || rec.undoStack.length > 0;
  }

  /** Is the active room alone (no other rooms yet)? */
  get alone() {
    return this.rooms.length === 1;
  }

  // ------------------------------------------------------------ walking
  /**
   * Move p ({ x, z }) by d.
   *   free   walk the world: built walls block (except their walkable
   *          openings), ghost walls don't, and stepping out of the room
   *          switches to the room you walk into (or spawns one)
   *   else   the classic single room: stay WALK_MARGIN inside its walls,
   *          gliding back in if a wall moved past you
   * Returns the new { x, z }.
   */
  walk(p, d, dt, { free = true } = {}) {
    if (!free || this.recall) {
      const q = this.#keepInside(p, d, dt);
      if (this.recall && inside(this.design.state, q, -WALK_MARGIN + 0.05)) this.recall = false;
      return q;
    }
    this.solids ??= this.rooms.flatMap((r) => wallSolids(this.stateOf(r)));
    const q = collide(p, d, this.solids);
    this.#transition(q);
    return q;
  }

  /**
   * Replace the whole world with these room states (generate/demo.js): every
   * one kept (as if you had shaped it), the first one active. Rooms must not
   * overlap; shared walls already carry their doorways on both sides.
   */
  load(states) {
    const recs = states.map((s) => ({ id: this.nextId++, state: s, undoStack: [{ state: s, entry: null }], history: [], ref: null }));
    for (const r of recs) r.state.env = envFor(r.state, recs.filter((o) => o !== r));
    this.rooms = recs;
    const first = recs[0];
    this.design.swap(first); // the old rooms are gone
    this.activeId = first.id;
    this.recall = false;
    this.ghosts = { key: '', p: null, list: [] };
    this.#bump();
    this.onSwitch?.(first, { spawned: false, from: first, dropped: false });
  }

  /** The design changed under you: if you are now outside the room, glide back in. */
  checkInside(p) {
    if (!inside(this.design.state, p, 0)) this.recall = true;
  }

  #keepInside(p, d, dt) {
    const b = this.design.state.bounds;
    const x = p.x + d.x, z = p.z + d.z;
    const cx = Math.min(b.x1 - WALK_MARGIN, Math.max(b.x0 + WALK_MARGIN, x));
    const cz = Math.min(b.z1 - WALK_MARGIN, Math.max(b.z0 + WALK_MARGIN, z));
    const glide = 1 - Math.exp(-dt * 12);
    return {
      x: x + (cx - x) * (Math.abs(cx - x) > 0.05 ? glide : 1),
      z: z + (cz - z) * (Math.abs(cz - z) > 0.05 ? glide : 1),
    };
  }

  /** Left the active room? Switch to the room you are in now, or spawn a ghost one there. */
  #transition(p) {
    const st = this.design.state;
    if (inside(st, p, WALK.pad + 0.05)) return; // a little hysteresis at the wall's middle
    const others = this.others();
    const cur = this.active;
    const dropping = !this.isKept(cur);
    const crossed = crossedWall(st, p);
    let target = roomAt(others, p);
    let spawned = false;
    if (!target) {
      const keep = others.filter((r) => this.isKept(r));
      // The phantom drawn ahead of you (worldLight.js), if you stepped into it, else a fresh cell.
      const ph = this.ghosts.key.startsWith(`${this.#ghostKey()}:`)
        ? this.ghosts.list.find((g) => g.owner === this.activeId && inside(g.state, p, WALK.pad)) : null;
      const nb = ph?.state.bounds ?? spawnBounds(st, p, keep, this.size);
      if (!nb) return; // nothing fits here (a narrow gap between rooms): walk on
      target = { id: this.nextId++, state: ghostRoom(nb, st.height), undoStack: [], history: [], ref: null };
      this.rooms.push(target);
      spawned = true;
    }
    // The opening you walked through becomes a doorway (both sides, see #activate).
    const left = crossed ? markDoorway(st, crossed.wall, crossed.a) : st;
    this.#activate(this.rooms.find((r) => r.id === target.id), { spawned, from: cur, fromState: left, dropping });
  }

  #activate(rec, { spawned = false, from = this.active, fromState = this.design.state, dropping = false } = {}) {
    // Put the room you leave back in its record (with the doorway you used).
    const out = this.design.swap(rec);
    from.state = fromState;
    from.undoStack = out.undoStack;
    from.history = out.history;
    if (dropping && from !== rec) this.rooms = this.rooms.filter((r) => r !== from);
    this.activeId = rec.id;
    // The neighbours' side of every shared wall, then the neighbours as constraints.
    const others = this.others();
    const s = pullShared(rec.state, others);
    s.env = envFor(s, others);
    rec.state = s;
    this.design.state = s;
    this.recall = false;
    this.#bump();
    this.onSwitch?.(rec, { spawned, from, dropped: dropping });
  }

  /** Design.prepare: every committed / undone state of the active room passes here. */
  #prepare(next, prev) {
    const others = this.others();
    let s = next;
    if (others.length) {
      // A wall that just came to touch a neighbour takes the neighbour's side first ...
      const before = sharedWalls(prev, others), after = sharedWalls(next, others);
      const fresh = new Set(WALLS.filter((id) => after[id].some((a) => !before[id].some((b) => b.id === a.id))));
      if (fresh.size) s = pullShared(next, others, fresh);
      // ... then this room's side of every shared wall goes to the neighbours.
      for (const { id, state } of pushShared(s, others)) this.rooms.find((r) => r.id === id).state = state;
    }
    s.env = envFor(s, others);
    this.active.state = s;
    this.#bump();
    return s;
  }

  #bump() {
    this.version++;
    this.solids = null;
  }

  #ghostKey() {
    return `${this.version}:${this.activeId}:${this.isKept(this.active)}`;
  }

  // ------------------------------------------------------------ phantoms
  /**
   * The ghost cells you could step into next, as full room states (exactly
   * what #transition would spawn and #activate would set up: the shared wall
   * taken from this room, the neighbours as env), so they can be drawn ahead
   * of you and become the room you walk into without any change on screen.
   *
   * Also, for each room in `lit` (ids of shaped rooms drawn with daylight
   * next to you), the cells beyond its doorways: each room draws its own half
   * of a doorway's reveals, so the cell beyond draws the other half (and the
   * room's reveals look the same whichever room you stand in).
   *
   * [{ key, wall, owner (room id), state }], the room you are in first, no two
   * overlapping. Cached: a cell keeps the same state object while nothing changes.
   */
  phantoms(p, lit = []) {
    const st = this.design.state;
    const others = this.others();
    const keep = others.filter((r) => this.isKept(r));
    // An untouched room you leave is dropped: the next room does not see it.
    const ctx = this.isKept(this.active) ? [{ id: this.activeId, state: st }, ...keep] : keep;
    const key = `${this.#ghostKey()}:${lit.join(',')}`;
    const g = this.ghosts;
    const prev = g.key === key ? g.list : [];
    const cells = phantomCells(st, p, keep, this.size).map((c) => ({ ...c, owner: this.activeId, height: st.height }));
    for (const id of lit) {
      const r = others.find((o) => o.id === id);
      if (!r) continue;
      const doors = phantomCells(r.state, p, [{ id: this.activeId, state: st }, ...others.filter((o) => o.id !== id)], this.size)
        .filter((c) => r.state.walls[c.wall].locked); // only beyond its doorways
      cells.push(...doors.map((c) => ({ ...c, owner: id, height: r.state.height })));
    }
    const list = [];
    for (const c of cells) {
      if (list.some((o) => clash(o.state.bounds, c.bounds))) continue;
      const old = prev.find((o) => sameBounds(o.state.bounds, c.bounds) && o.owner === c.owner);
      if (old) { list.push(old); continue; }
      let s = ghostRoom(c.bounds, c.height);
      s = pullShared(s, ctx);
      s.env = envFor(s, ctx);
      const b = c.bounds;
      list.push({ key: `ph:${b.x0.toFixed(3)},${b.z0.toFixed(3)},${b.x1.toFixed(3)},${b.z1.toFixed(3)}`, wall: c.wall, owner: c.owner, state: s });
    }
    g.key = key;
    g.list = list;
    return list;
  }

  // ------------------------------------------------------------ exchange
  /**
   * Every room you shaped, plus the one you are in, in place (NOT re-centred:
   * the `openings` message still carries the active room exactly as before).
   * Rhino frame (x, y, z up); wall openings as their two bottom corners on the
   * wall's inner face plus sill and head; shared walls list the room on the
   * other side.
   */
  worldMessage() {
    const T = (x, y, z) => toRhino({ x, y, z });
    const rooms = this.rooms.filter((r) => r.id === this.activeId || this.isKept(r)).map((r) => {
      const s = this.stateOf(r), b = s.bounds;
      const sh = sharedWalls(s, this.others(r.id));
      const walls = {};
      for (const id of WALLS) {
        const w = s.walls[id];
        const at = (a) => (id === 'north' ? T(a, 0, b.z0) : id === 'south' ? T(a, 0, b.z1) : id === 'west' ? T(b.x0, 0, a) : T(b.x1, 0, a));
        walls[id] = {
          built: !!w.locked,
          sharedWith: sh[id].map((x) => x.id),
          openings: w.openings.map((o) => ({
            type: o.type, start: at(Math.min(o.a0, o.a1)), end: at(Math.max(o.a0, o.a1)),
            width: round(Math.abs(o.a1 - o.a0)), sill: round(o.v0), head: round(o.v1),
          })),
        };
      }
      return {
        id: r.id,
        active: r.id === this.activeId,
        min: T(b.x0, 0, b.z1), max: T(b.x1, s.height, b.z0),
        width: round(b.x1 - b.x0), depth: round(b.z1 - b.z0), height: round(s.height),
        walls,
        ceiling: {
          built: !!s.ceilingLocked,
          skylights: skylightsOf(s).map((o) => ({ min: T(o.x0, s.height, o.z1), max: T(o.x1, s.height, o.z0) })),
        },
      };
    });
    return { type: 'world', units: 'm', frame: 'rhino-z-up', wallThickness: WALL_T, active: this.activeId, rooms };
  }
}
