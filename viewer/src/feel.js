import * as THREE from 'three';
import { cloneState } from './generate/model.js';
import { searchAsync } from './generate/client.js';
import { applyOption } from './generate/search.js';
import { morph, ease } from './generate/tween.js';
import { cellById, cellTitle, targetsFor } from './generate/targets.js';
import { daylight, space } from './generate/metrics.js';
import { feelField, feelPrep, feelReference, ghostReach, AMOUNT } from './generate/feelField.js';

/**
 * The generative loop, driven by two gestures (aim + pinch), around the feel
 * dial that is always on screen (feelPanel.js):
 *
 *   idle       the dial shows how the room feels from where you stand and
 *              look; aim at a wall (ghost or built) and pinch       -> pad
 *   pad        the dial becomes the feel pad: pinch a direction     -> searching
 *   searching  the real search log plays back: the room glides through the
 *              best design so far, one step per real improvement, while the
 *              dial blooms with the sampled options (petals) and converges
 *              (pinch = skip)
 *   choosing   hover A / B / C to preview in the room and on the dial, pinch
 *              one to build it; Again = new seed, Discard = back to how it was
 *
 * The search itself runs in a worker and takes a fraction of a second; the
 * ~3 s playback exists so people can see that many options were tried, how
 * the score converged, and the search for genuinely different alternatives.
 *
 * The target is a wall or the ceiling. Look up clearly (or pinch the ceiling)
 * and the dial works on the ceiling: Brighter adds or enlarges skylights,
 * Dimmer shrinks or removes them, Roomier raises it, Cozier lowers it. A
 * ceiling step builds the ceiling (ceilingLocked, ceilingBy = 'ceiling'), and
 * from then on wall steps leave its height alone; a ceiling step may change a
 * height that a wall step set. History entries carry `target` ('ceiling' or
 * the wall id); wall entries keep `wall` too.
 */
// Playback: the room glides through at most STEPS improvements of the best
// design so far (never a random sample, which read as glitching). Each step
// eases over GLIDE s, then holds still so the diff labels can settle in.
const STEPS = 7;
const GLIDE = 0.45;
const PREVIEW_GLIDE = 0.35; // hovering A / B / C
const PETAL_EVERY = 0.16; // s between petal refreshes on the dial (calm, not strobing)
// Camera forward y: above ENTER the dial targets the ceiling, below LEAVE it
// goes back to the wall ahead (hysteresis, so it doesn't flicker at the edge).
const LOOK_UP = { enter: 0.35, leave: 0.25 };
const CEILING = 'ceiling';
export class FeelController {
  constructor({ laser, room, design, hud, panel }) {
    this.laser = laser;
    this.room = room;
    this.design = design;
    this.hud = hud;
    this.panel = panel; // the always-on feel instrument (feelPanel.js)
    this.camera = panel.camera;
    this.state = 'idle';
    this.wallId = null;
    this.result = null;
    this.play = null;
    this.previewed = null;
    this.seed = 1;
    this.cell = null;
    this.token = 0; // invalidates searches that finish after a cancel
    this.skipWhenReady = false;
    this.optionClock = 0;
    this.glide = null; // a running morph of the room (see #glide)
    this.buildable = true; // results snap to standard sizes (key 3 toggles)
    // Neutral = the room as you found it, from where you started.
    this.ref = feelReference(design.state, this.camera.position, this.camera.rotation.y);
    this.preps = new WeakMap();
    this.metrics = new WeakMap();
    this.amount = AMOUNT.default; // how strong the last picked feel was (1..10)
    laser.overlay = panel.overlayTargets;
    this.armed = true; // the dial is always a feel pad for the wall you face (off while an edge is dragged)
    this.facingId = null;
    this.lookingUp = false;
    this.focusShown = false;
    this.tmp = new THREE.Vector3();
    this.#arm();
  }

  get busy() {
    return this.state !== 'idle';
  }

  // ------------------------------------------------------------ actions
  /** Pinch on a wall (or the ceiling) while idle. */
  open(hit) {
    const s = hit.surface;
    // A built wall or ceiling can be reopened: the search starts from it as built.
    this.wallId = s.kind === 'ceiling' ? CEILING : s.id;
    this.rebuilding = this.room.isLocked(this.wallId);
    this.panel.pad(this.#labelOf(this.wallId), this.#baseMetrics(), { built: this.rebuilding, edits: this.#edits(this.wallId) });
    this.room.setFocus(this.wallId); // the pad is locked to it: show what will change
    this.focusShown = true;
    this.#capture();
    this.state = 'pad';
    this.hud.setStep('Pick how it should feel · pinch');
  }

  /** A pinch while busy. Returns true when consumed. */
  press(hit) {
    const opt = hit?.option;
    const ready = this.state === 'pad' || (this.state === 'idle' && this.armed);
    if (ready && opt?.startsWith('cell:')) {
      // No wall click needed: from idle, the dial works on the wall you face.
      if (this.state === 'idle') {
        this.wallId = this.facingId ?? this.#facingTarget();
        this.rebuilding = this.room.isLocked(this.wallId);
        this.#capture();
      }
      // The direction picks the feel; how far out you pinched, how strong.
      this.#run(cellById(opt.slice(5)), this.seed++, this.#amountOf(hit, opt));
      return true;
    }
    if (this.state === 'pad') return true;
    if (this.state === 'choosing') {
      if (opt === 'again') this.#run(this.cell, this.seed++, this.amount);
      else if (opt === 'discard') this.cancel('Discarded');
      else if (opt && opt.length === 1 && 'ABC'.includes(opt)) this.#approve(opt);
      return true;
    }
    return this.busy;
  }

  skip() {
    if (this.state !== 'searching') return;
    if (this.result) this.#choose();
    else this.skipWhenReady = true;
  }

  cancel(message = 'Cancelled') {
    if (!this.busy) return;
    this.token++;
    this.#arm();
    this.#release();
    this.room.hideBaseline();
    this.room.setFocus(null);
    this.glide = null;
    this.room.update(this.design.state);
    this.state = 'idle';
    this.result = this.play = this.previewed = null;
    this.hud.setStep('Face a wall or look up · pick a feel on the dial');
    this.hud.toast(message);
  }

  // ------------------------------------------------------------ states
  #run(cell, seed, amount) {
    amount ??= AMOUNT.default; // the centre cell ("new take") has no amount
    this.cell = cell;
    this.amount = amount;
    const token = ++this.token;
    this.result = this.play = this.previewed = null;
    this.skipWhenReady = false;
    // The dashed ghost: which way this feel pushes, from the room as it is.
    const ghost = ghostReach(this.#field(this.design.state).reach, cell, amount);
    this.panel.search({ title: cellTitle(cell), wall: this.#wallLabel(), seed, ghost });
    this.laser.extraTargets = [];
    this.laser.overlay = this.panel.overlayTargets; // the pad's sector meshes are gone
    this.focusShown = false;
    this.room.setFocus(this.wallId);
    this.glide = null;
    this.room.update(this.design.state); // "Again" starts from the current room, not the last preview
    // The ceiling has no wall baseline; the before / after diff shows its change.
    if (this.wallId === CEILING) this.room.diff.setBase(this.design.state);
    else this.room.showBaseline(this.design.state, this.wallId);
    this.state = 'searching';
    this.hud.setStep('Generating · pinch to skip');

    searchAsync({ state: this.design.state, wallId: this.wallId, cell, seed, amount, buildable: this.buildable })
      .then((result) => {
        if (token !== this.token || this.state !== 'searching') return; // cancelled meanwhile
        this.result = result;
            // Wall-clock timed: the same ~3 s on a slow machine as on a fast one.
        const frames = this.#trajectory(result);
        this.play = {
          start: performance.now(), t: 0, frames, step: -1, gi: -1, petalAt: -1,
          dur: Math.min(3.6, Math.max(2.2, 0.6 + frames.length * 0.42)),
        };
        this.panel.searchReady(result);
        if (this.skipWhenReady) this.#choose();
      })
      .catch((err) => {
        if (token !== this.token) return;
        console.error(err);
        this.cancel('Search failed · see console');
      });
  }

  #choose() {
    const r = this.result;
    this.state = 'choosing';
    this.play = null;
    this.panel.choices(r.top, cellTitle(this.cell), r.reach.limited ? r.reach.note : '', r.base);
    this.laser.extraTargets = this.panel.targets;
    this.previewed = null;
    this.#preview('A');
    this.#showOptions();
    this.hud.setStep('Hover to compare · pinch to build');
  }

  #approve(id) {
    const r = this.result;
    const opt = r.top.find((o) => o.id === id);
    if (!opt) return;
    const next = cloneState(opt.state);
    const ceiling = this.wallId === CEILING;
    if (ceiling) {
      // A ceiling step builds the ceiling: walls leave its height alone from now on.
      next.ceilingLocked = true;
      next.ceilingBy = CEILING;
    } else {
      next.walls[this.wallId].locked = true;
      if (Math.abs(opt.height - r.spec.h0) > 0.01) {
        next.ceilingLocked = true;
        next.ceilingBy = this.wallId;
      }
    }
    const revision = this.#edits(this.wallId) + 1;
    const entry = {
      at: new Date().toISOString(),
      target: this.wallId, // 'ceiling' or a wall id
      ...(ceiling ? {} : { wall: this.wallId }),
      revision, // 1 = first time this wall was built, 2 = reshaped once, ...
      feel: this.cell.id,
      // How far out it was picked on the pad: 1 (a nudge) .. 5 (one step) .. 10 (a strong push).
      amount: this.cell.light || this.cell.space ? Math.round(this.amount * 10) / 10 : null,
      title: cellTitle(this.cell),
      seed: r.seed,
      base: r.base,
      targets: { df: r.targets.df, volume: r.targets.volume },
      chosen: { id, caption: opt.caption, df: opt.df, volume: opt.volume, match: opt.match },
      alternatives: r.top.filter((o) => o.id !== id).map((o) => ({ id: o.id, caption: o.caption, match: o.match })),
      search: {
        evaluated: r.evaluated,
        generations: r.log.length,
        ms: Math.round(r.ms * 10) / 10,
        // Convergence of the main run (alternatives are searched after it).
        best: r.log.filter((g) => g.phase === 'A').map((g) => Math.round(g.best * 1e4) / 1e4),
        mean: r.log.filter((g) => g.phase === 'A').map((g) => Math.round(g.mean * 1e4) / 1e4),
      },
    };
    this.#arm();
    this.#release();
    this.room.hideBaseline();
    this.room.setFocus(null);
    this.state = 'idle';
    this.result = this.play = this.previewed = this.glide = null;
    this.design.commit(next, entry); // -> room.update + solidify, exchange
    this.hud.toast(`${revision > 1 ? 'Reshaped' : 'Built'} ${id} · ${opt.caption}`);
    this.hud.setStep('Face a wall or look up · pick a feel on the dial');
  }

  // ------------------------------------------------------------ per frame
  update(dt) {
    // The dial always shows the room as it is on screen (including previews),
    // felt from where you stand, looking where you look.
    const field = this.#field(this.room.state ?? this.design.state);
    this.panel.setLive(field, this.#roomInfo());
    this.#tickGlide();

    if (this.state === 'idle') this.#idleHover();
    if (this.state === 'pad') {
      this.panel.showWords = true;
      const opt = this.laser.hit?.option || null;
      const cell = opt?.startsWith('cell:') ? cellById(opt.slice(5)) : null;
      const base = this.panel.info.base;
      const amount = cell ? this.#amountOf(this.laser.hit, opt) : null;
      const rho = cell ? this.panel.amountAt(this.laser.hit.point).rho : 0;
      this.panel.padHover(cell, cell ? targetsFor(cell, base, amount ?? AMOUNT.default) : null,
        cell ? ghostReach(field.reach, cell, amount ?? AMOUNT.default) : null, amount, rho);
    } else if (this.state === 'searching') {
      this.#playback();
    } else if (this.state === 'choosing') {
      const opt = this.laser.hit?.option || null;
      // Hover previews, and the preview sticks, so moving to "Again" keeps it
      // (and its row stays highlighted).
      if (opt && opt.length === 1 && 'ABC'.includes(opt)) this.#preview(opt);
      this.panel.setHover(this.previewed, opt);
      this.optionClock += dt;
      if (this.optionClock > 0.2) this.#showOptions(); // follow the viewer as they move
    }
    this.panel.update(dt, performance.now() / 1000);
  }

  #playback() {
    if (!this.play) return; // still computing
    const p = this.play, log = this.result.log, frames = p.frames;
    p.t = (performance.now() - p.start) / 1000;
    const k = Math.min(1, p.t / p.dur);
    // Room: one glide per improvement of the best so far, then hold.
    const step = Math.min(frames.length - 1, Math.floor(k * frames.length));
    if (step !== p.step) {
      p.step = step;
      const f = frames[step];
      this.#glide(f.state, Math.min(GLIDE, 0.7 * p.dur / frames.length));
      this.panel.searchFrame({ rec: f.rec, gi: log.indexOf(f.rec), cand: f.cand, result: this.result }, k);
    } else this.panel.searchFrame(this.panel.info.frame, k);
    // Dial: the sampled options of each generation as petals, at a calm rate.
    const gi = Math.min(log.length - 1, Math.floor(k * log.length));
    if (gi !== p.gi && p.t - p.petalAt >= PETAL_EVERY) {
      p.gi = gi;
      p.petalAt = p.t;
      this.panel.setPetals(log[gi].samples.map((s) => this.#field(applyOption(this.result.spec, s.ph)).reach));
    }
    if (k >= 1 && !this.glide) this.#choose();
  }

  /**
   * The playback's keyframes: each generation of the main run whose leader
   * clearly improved (at most STEPS, spread evenly), ending on option A
   * itself. Steps that wouldn't visibly change the room are dropped.
   */
  #trajectory(result) {
    const main = result.log.filter((g) => g.phase === 'A');
    const better = [];
    let last = -Infinity;
    for (const rec of main) {
      if (rec.top.fitness > last + 1e-4) { better.push(rec); last = rec.top.fitness; }
    }
    const picked = better.length <= STEPS ? better
      : Array.from({ length: STEPS }, (_, i) => better[Math.round((i * (better.length - 1)) / (STEPS - 1))]);
    const A = result.top[0];
    const frames = picked.map((rec) => ({ rec, cand: rec.top, state: applyOption(result.spec, rec.top.ph) }));
    frames.push({ rec: main.at(-1) ?? result.log.at(-1), cand: A, state: A.state });
    const out = [];
    let prev = this.design.state;
    frames.forEach((f, i) => {
      const end = i === frames.length - 1;
      if (!end && sameRoom(prev, f.state)) return;
      if (end && out.length && sameRoom(out.at(-1).state, f.state)) out.pop(); // land exactly on A
      out.push(f);
      prev = f.state;
    });
    return out;
  }

  /** Ease the room from what is on screen now to `to` over `dur` seconds. */
  #glide(to, dur) {
    const from = this.room.state ?? this.design.state;
    if (from === to) { this.glide = null; return; }
    this.glide = { f: morph(from, to), t0: performance.now(), dur: Math.max(0.05, dur) };
    this.#tickGlide();
  }

  #tickGlide() {
    const g = this.glide;
    if (!g) return;
    const m = ease((performance.now() - g.t0) / 1000 / g.dur);
    if (m >= 1) this.glide = null;
    // Light follows the geometry without re-growing; the diff labels wait until it settles.
    this.room.update(g.f(m), { steady: true, quiet: m < 1 });
  }

  #preview(id) {
    if (id === this.previewed) return;
    this.previewed = id;
    const opt = this.result.top.find((o) => o.id === id);
    if (!opt) return;
    this.#glide(opt.state, PREVIEW_GLIDE);
    this.#showOptions();
  }

  /** The top 3 as contours on the dial, felt from where you are now. */
  #showOptions() {
    this.optionClock = 0;
    if (!this.result) return;
    this.panel.setOptions(this.result.top.map((o) => this.#field(o.state).reach), this.previewed);
  }

  // ------------------------------------------------------------ helpers
  /** The amount (1..10) of a pad hit: how far from the dial's centre it is (null = the centre cell). */
  #amountOf(hit, opt) {
    if (!hit?.point || opt === 'cell:same') return null;
    return this.panel.amountAt(hit.point).amount ?? AMOUNT.min;
  }

  #field(state) {
    let pre = this.preps.get(state);
    if (!pre) this.preps.set(state, (pre = feelPrep(state)));
    return feelField(state, this.camera.position, this.camera.rotation.y, this.ref, pre);
  }

  /** The room as built (not previews): the base for the pad's targets. */
  #roomInfo() {
    const st = this.design.state;
    let m = this.metrics.get(st);
    if (!m) {
      const sp = space(st);
      m = { df: daylight(st).avg, volume: sp.volume, dims: `${sp.width.toFixed(1)} × ${sp.depth.toFixed(1)} × ${sp.height.toFixed(1)} m` };
      this.metrics.set(st, m);
    }
    return m;
  }

  /** The dial as a pad while idle: the facing wall (or the ceiling, looking up) is the one it would change. */
  #arm() {
    this.facingId = this.#facingTarget();
    this.panel.pad(this.#labelOf(this.facingId), this.#baseMetrics(), { built: this.room.isLocked(this.facingId), edits: this.#edits(this.facingId) });
    this.panel.showWords = false;
    this.laser.overlay = this.panel.targets; // sectors first, then the dial disc
  }

  /** Turn the dial on / off as a pad (off while an edge is dragged, edgeEdit.js). */
  setArmed(on) {
    this.armed = on;
    if (!on && this.focusShown) {
      this.room.setFocus(null);
      this.focusShown = false;
    }
  }

  #idleHover() {
    const hit = this.laser.hit;
    const onDial = this.armed && hit?.surface?.kind === 'panel';
    const id = this.#facingTarget();
    if (id !== this.facingId) {
      this.facingId = id;
      Object.assign(this.panel.info, { wall: this.#labelOf(id), built: this.room.isLocked(id), edits: this.#edits(id) });
    }
    // Pointing at the dial half-ghosts the wall that would change (the axis words are always on).
    this.panel.showWords = onDial;
    if (onDial !== this.focusShown || (onDial && this.room.focusId !== id)) {
      this.room.setFocus(onDial ? id : null);
      this.focusShown = onDial;
    }
    const opt = onDial ? hit.option || null : null;
    const cell = opt?.startsWith('cell:') ? cellById(opt.slice(5)) : null;
    const base = this.#baseMetrics(); // the room as built now (undo may have changed it)
    this.panel.info.base = base;
    const amount = cell ? this.#amountOf(hit, opt) : null;
    const rho = cell ? this.panel.amountAt(hit.point).rho : 0;
    const field = this.#field(this.room.state ?? this.design.state);
    this.panel.padHover(cell, cell ? targetsFor(cell, base, amount ?? AMOUNT.default) : null,
      cell ? ghostReach(field.reach, cell, amount ?? AMOUNT.default) : null, amount, rho);
  }

  /** The ceiling while you clearly look up (with hysteresis), otherwise the wall straight ahead. */
  #facingTarget() {
    const y = this.camera.getWorldDirection(this.tmp).y;
    this.lookingUp = y > (this.lookingUp ? LOOK_UP.leave : LOOK_UP.enter);
    return this.lookingUp ? CEILING : this.#facingWall();
  }

  /** The wall straight ahead (horizontally), even when looking at the floor or ceiling. */
  #facingWall() {
    const d = this.camera.getWorldDirection(this.tmp), p = this.camera.position;
    const { x0, x1, z0, z1 } = this.design.state.bounds;
    let best = 'north', bt = Infinity;
    const test = (t, id) => { if (t > 1e-6 && t < bt) { bt = t; best = id; } };
    if (Math.abs(d.x) > 1e-6) { test((x1 - p.x) / d.x, 'east'); test((x0 - p.x) / d.x, 'west'); }
    if (Math.abs(d.z) > 1e-6) { test((z1 - p.z) / d.z, 'south'); test((z0 - p.z) / d.z, 'north'); }
    return best;
  }

  #labelOf(id) {
    if (id === CEILING) return 'Ceiling';
    return `${id[0].toUpperCase()}${id.slice(1)} wall`;
  }

  #capture() {
    this.laser.exclusive = true;
    this.laser.extraTargets = this.panel.targets;
    this.laser.showLabel = false;
  }

  #release() {
    this.laser.exclusive = false;
    this.laser.extraTargets = [];
    this.laser.showLabel = true;
  }

  #baseMetrics() {
    const m = this.#roomInfo();
    return { df: m.df, volume: m.volume };
  }

  /** How many approved steps have shaped this wall (or the ceiling) so far. */
  #edits(id) {
    if (id === CEILING) return this.design.history.filter((e) => e.target === CEILING).length;
    return this.design.history.filter((e) => e.wall === id).length;
  }

  #wallLabel() {
    return this.wallId ? this.#labelOf(this.wallId) : '';
  }
}

/** True when two states would look the same (to the centimetre). */
function sameRoom(a, b) {
  const r = (v) => Math.round(v * 100);
  const key = (s) => JSON.stringify([
    Object.values(s.bounds).map(r), r(s.height),
    Object.values(s.walls).map((w) => w.openings.map((o) => [o.type, r(o.a0), r(o.a1), r(o.v0), r(o.v1)])),
    (s.ceiling?.openings ?? []).map((o) => [r(o.x0), r(o.x1), r(o.z0), r(o.z1)]),
  ]);
  return key(a) === key(b);
}
