import * as THREE from 'three';
import { wallFrame } from './generate/model.js';
import { CELLS } from './generate/targets.js';
import { amountRadius } from './generate/feelField.js';

/**
 * The director: the viewer driven by a script, through the same inputs a
 * person uses, for footage and walkthroughs that can be shot again and come
 * out the same. In the browser console (or from a test):
 *
 *   const d = window.director;
 *   await d.enter();
 *   await d.walkTo(0, -1.2);                 // walks (collisions, doorways, new rooms)
 *   await d.face('north');                   // turns at a person's pace
 *   await d.aim({ wall: 'north', u: 0.5, v: 1.5 });
 *   await d.click();                         // the feel dial opens on that wall
 *   await d.pick('bright', 6);               // aims at Brighter, amount 6, and clicks
 *   await d.waitFor(() => d.feelState === 'choosing');
 *   await d.aim({ chip: 'B' }); await d.wait(1.5); await d.click();   // preview, approve
 *
 * Walking goes through the look controls' walk (look.steer), so it collides,
 * passes doorways and starts new rooms exactly as the keys do. Turning eases
 * the look target over a duration, as a hand on a trackpad would. The cursor
 * is the app's own: the reticle over the room and the dial, the ring over the
 * trays (ui/handUI.js), and a click closes it as a press does. Keys go in as
 * real key events. A real mouse moved meanwhile takes over, as it always does.
 *
 * Takes: record() captures where you stand and look every frame as you move
 * by hand; play(take) walks it again (through the same walk). Takes are plain
 * JSON: save(take, name) / load(name) keep them in this browser.
 *
 * Every motion returns a promise; stop() ends whatever is running.
 */

const WALK = 1.4, RUN = 3.0;        // m/s, a person walking / hurrying
const TURN_RATE = 110;              // deg/s at most, for a turn with no duration given
const AIM_RATE = 1.6;               // screen widths/s at most, for an aim with no duration given
const smooth = (t) => t * t * (3 - 2 * t);
const wrap = (a) => Math.atan2(Math.sin(a), Math.cos(a));
const deg = THREE.MathUtils.radToDeg, rad = THREE.MathUtils.degToRad;

export class Director {
  /** `ctx`: { camera, look, pointer, panel (FeelPanel), feel, design, enter: () => void, started: () => bool } */
  constructor(ctx) {
    this.ctx = ctx;
    this.tasks = new Set(); // per-frame callbacks of the motions running: (dt) => done?
    this.take = null;       // a recording in progress
    this.v = new THREE.Vector3();
    ctx.look.steer = (dt) => this.step;   // the walk step this frame (set in update)
    this.step = null;
  }

  // ------------------------------------------------------------ frame
  /** Every frame, before the look controls and the pointer update. */
  update(dt) {
    this.step = null;
    for (const t of [...this.tasks]) if (t(dt)) this.tasks.delete(t);
    const p = this.ctx.pointer;
    if (p.scripted) {
      p.lastMouseAt = performance.now(); // the scripted cursor stays the live one
      p.mouseInside = true;
    }
    // The system's arrow would sit wherever the real mouse was left: hidden
    // while a script has the cursor (style.css .is-scripted), so footage shows only the app's.
    document.body.classList.toggle('is-scripted', p.scripted);
    if (this.take) {
      const c = this.ctx.camera.position, L = this.ctx.look;
      this.take.t += dt;
      this.take.frames.push([+this.take.t.toFixed(3), +c.x.toFixed(3), +c.z.toFixed(3), +L.yaw.toFixed(4), +L.pitch.toFixed(4)]);
    }
  }

  #run(task) {
    return new Promise((resolve) => {
      const t = (dt) => {
        const r = task(dt);
        if (r === undefined || r === false) return false;
        resolve(r);
        return true;
      };
      t.cancel = () => resolve({ stopped: true });
      this.tasks.add(t);
    });
  }

  /** End every motion running (each resolves with { stopped: true }). */
  stop() {
    for (const t of this.tasks) t.cancel?.();
    this.tasks.clear();
    this.ctx.look.keys.clear();
  }

  // ------------------------------------------------------------ state
  get started() { return this.ctx.started(); }
  get feelState() { return this.ctx.feel.state; }
  /** Where you stand and look: { x, z, yaw, pitch } (deg). */
  get pose() {
    const c = this.ctx.camera.position, L = this.ctx.look;
    return { x: +c.x.toFixed(3), z: +c.z.toFixed(3), yaw: +deg(L.yaw).toFixed(1), pitch: +deg(L.pitch).toFixed(1) };
  }

  /** Press Enter on the intro (and wait for the room to come into focus). */
  async enter() {
    if (!this.started) this.ctx.enter();
    await this.wait(1.6);
  }

  wait(seconds) {
    let t = 0;
    return this.#run((dt) => ((t += dt) >= seconds ? true : undefined));
  }

  /** Until `test()` is true (or `timeout` s pass: resolves false). */
  waitFor(test, timeout = 20) {
    let t = 0;
    return this.#run((dt) => (test() ? true : (t += dt) > timeout ? { timedOut: true } : undefined));
  }

  // ------------------------------------------------------------ looking
  /**
   * Turn to `yaw` / `pitch` (deg; yaw 0 = north, 90 = east; pitch + looks
   * down) over `seconds` (default: at a person's pace). Either may be null.
   */
  turnTo(yaw, pitch = null, { seconds } = {}) {
    const L = this.ctx.look;
    const y0 = L.targetYaw, p0 = L.targetPitch;
    const dy = yaw === null ? 0 : wrap(rad(yaw) - y0);
    const dp = pitch === null ? 0 : rad(pitch) - p0;
    const T = seconds ?? Math.max(0.35, deg(Math.max(Math.abs(dy), Math.abs(dp))) / TURN_RATE);
    let t = 0;
    return this.#run((dt) => {
      t = Math.min(T, t + dt);
      const k = smooth(t / T);
      L.targetYaw = y0 + dy * k;
      L.targetPitch = p0 + dp * k;
      return t >= T ? this.pose : undefined;
    });
  }

  /** Turn by `dyaw` / `dpitch` (deg). */
  turn(dyaw, dpitch = 0, opts) {
    const L = this.ctx.look;
    return this.turnTo(deg(L.targetYaw) + dyaw, deg(L.targetPitch) + dpitch, opts);
  }

  /** Look at a point { x, y, z } (world, m). */
  lookAt(p, opts) {
    const c = this.ctx.camera.position;
    const dx = p.x - c.x, dz = p.z - c.z, dy = (p.y ?? c.y) - c.y;
    return this.turnTo(deg(Math.atan2(dx, -dz)), deg(Math.atan2(-dy, Math.hypot(dx, dz))), opts);
  }

  /** Look at a wall of the room you are in ('north' ...), at height `v` (m). */
  face(wall, { v = 1.5, ...opts } = {}) {
    return this.lookAt(this.wallPoint(wall, 0.5, v), opts);
  }

  /** A point on a wall of the room you are in: `u` 0..1 along it (as you face it, left to right), `v` m up. */
  wallPoint(wall, u = 0.5, v = 1.5) {
    const f = wallFrame(this.ctx.design.state, wall);
    // The wall's frame runs along its inside face; seen from inside, u grows to the right.
    return { x: f.origin[0] + f.u[0] * f.length * u, y: v, z: f.origin[2] + f.u[2] * f.length * u };
  }

  // ------------------------------------------------------------ walking
  /**
   * Walk to (x, z) (m), turning to where you go (unless `keepLook`). Resolves
   * with { reached, x, z } once there, or when stopped by a wall for a moment.
   */
  walkTo(x, z, { run = false, keepLook = false, within = 0.1 } = {}) {
    const L = this.ctx.look, c = this.ctx.camera.position;
    const top = run ? RUN : WALK;
    let speed = 0, best = Infinity, stuck = 0;
    return this.#run((dt) => {
      const dx = x - c.x, dz = z - c.z, d = Math.hypot(dx, dz);
      if (d < within) return this.#halt(true);
      if (d < best - 0.01) { best = d; stuck = 0; } else if ((stuck += dt) > 1.2) return this.#halt(false);
      if (!keepLook) {
        const want = Math.atan2(dx, -dz), turn = wrap(want - L.targetYaw);
        L.targetYaw += Math.sign(turn) * Math.min(Math.abs(turn), rad(TURN_RATE) * 1.4 * dt);
        L.targetPitch += (rad(4) - L.targetPitch) * Math.min(1, dt * 3); // eyes ahead, a little down
      }
      // Ease in, and ease out over the last metre (no sliding stop).
      speed = Math.min(top, speed + top * dt * 2.5, Math.max(0.25, Math.sqrt(2 * 1.6 * d)));
      const s = Math.min(d, speed * dt);
      this.step = { x: (dx / d) * s, z: (dz / d) * s };
      return undefined;
    });
  }

  /** Stand still where you are (no drift on from the last step). */
  #halt(reached) {
    this.ctx.look.velocity.set(0, 0, 0);
    return { reached, ...this.pose };
  }

  /** Walk along a list of [x, z] points without stopping in between. */
  async path(points, opts) {
    for (let i = 0; i < points.length; i++) {
      const [x, z] = points[i];
      const r = await this.walkTo(x, z, { ...opts, within: i < points.length - 1 ? 0.35 : 0.1 });
      if (!r.reached) return r;
    }
    return { reached: true, ...this.pose };
  }

  // ------------------------------------------------------------ the cursor
  /**
   * Glide the cursor to a target over `seconds` (default: at a hand's pace):
   *   { x, y }                    screen, 0..1
   *   { point: { x, y, z } }      a point in the world
   *   { wall, u, v }              a point on a wall (wallPoint)
   *   { dial: 'bright', amount }  a direction on the feel dial (amount 1..10)
   *   { chip: 'B' }               a chip beside the dial (A, B, C, again, discard, how:even ...)
   *   { el: '#gen-live' }         a button in the trays (any selector)
   * The cursor keeps following a target in the world as you move.
   */
  aim(target, { seconds } = {}) {
    const p = this.ctx.pointer;
    this.#takeCursor();
    const from = { x: p.mx ?? 0.5, y: p.my ?? 0.5 };
    const first = this.where(target);
    if (!first) return Promise.resolve({ missing: target });
    const T = seconds ?? Math.max(0.3, Math.hypot(first.x - from.x, first.y - from.y) / AIM_RATE + 0.25);
    let t = 0;
    this.aimed = target;
    return this.#run((dt) => {
      t = Math.min(T, t + dt);
      const to = this.where(target) ?? first;
      const k = smooth(t / T);
      p.mx = from.x + (to.x - from.x) * k;
      p.my = from.y + (to.y - from.y) * k;
      return t >= T ? { x: p.mx, y: p.my } : undefined;
    });
  }

  /** A click where the cursor is: the press shows (the reticle / ring close), then lands. */
  async click() {
    const p = this.ctx.pointer;
    this.#takeCursor();
    p.pressing = true;
    await this.wait(0.12);
    p.pendingSelect = true;
    await this.wait(0.1);
    p.pressing = false;
    await this.wait(0.15);
  }

  /** On the open feel dial: aim at a direction (a CELLS id: bright, dim, roomy, cozy, bright-roomy ..., same) and click. */
  async pick(cell, amount = 5, opts) {
    const r = await this.aim({ dial: cell, amount }, opts);
    if (r.missing) return r;
    await this.wait(0.35);
    await this.click();
    return { picked: cell, amount };
  }

  /** Press the button `selector` in the trays (aims at it first). */
  async press(selector, opts) {
    const r = await this.aim({ el: selector }, opts);
    if (r.missing) return r;
    await this.wait(0.25);
    await this.click();
    return { pressed: selector };
  }

  /** Hand the cursor back (the real mouse, or nothing). */
  release() {
    const p = this.ctx.pointer;
    p.scripted = false;
    p.pressing = false;
    p.lastMouseAt = 0;
  }

  #takeCursor() {
    const p = this.ctx.pointer;
    if (!p.scripted) {
      p.scripted = true;
      p.mx ??= 0.5;
      p.my ??= 0.5;
    }
  }

  /** A target (see aim) on the screen, 0..1, or null if it isn't there. */
  where(target) {
    if (target.x !== undefined && target.y !== undefined && target.z === undefined) return { x: target.x, y: target.y };
    if (target.el) {
      const el = document.querySelector(target.el);
      if (!el || !el.getClientRects().length) return null;
      const r = el.getBoundingClientRect();
      return { x: (r.left + r.width / 2) / innerWidth, y: (r.top + r.height / 2) / innerHeight };
    }
    let w = null;
    if (target.point) w = new THREE.Vector3(target.point.x, target.point.y, target.point.z);
    else if (target.wall) { const q = this.wallPoint(target.wall, target.u ?? 0.5, target.v ?? 1.5); w = new THREE.Vector3(q.x, q.y, q.z); }
    else if (target.dial) w = this.#dialPoint(target.dial, target.amount ?? 5);
    else if (target.chip) {
      const it = this.ctx.panel.items.find((i) => i.option === target.chip && i.off);
      if (it) w = it.mesh.getWorldPosition(new THREE.Vector3());
    }
    if (!w) return null;
    w.project(this.ctx.camera);
    if (w.z > 1) return null; // behind you
    return { x: (w.x + 1) / 2, y: (1 - w.y) / 2 };
  }

  #dialPoint(id, amount) {
    const panel = this.ctx.panel;
    const it = panel.items.find((i) => i.option === `cell:${id}`);
    if (!it) return null;
    if (id === 'same') return it.mesh.getWorldPosition(new THREE.Vector3());
    // The sector's middle direction, at the radius that stands for `amount`.
    const geo = it.mesh.geometry.parameters; // RingGeometry(r0, r1, ..., thetaStart, thetaLength)
    const a = geo.thetaStart + geo.thetaLength / 2;
    const r = (amountRadius(amount) * panel.dialSize) / 2;
    return it.mesh.localToWorld(new THREE.Vector3(Math.cos(a) * r, Math.sin(a) * r, 0));
  }

  // ------------------------------------------------------------ keys
  /** Press a key as the keyboard would ('t', 'Escape', 'Backspace', 'w' ...); `hold` s to keep it down. */
  async key(key, { hold = 0.08 } = {}) {
    const opts = { key, bubbles: true };
    window.dispatchEvent(new KeyboardEvent('keydown', opts));
    await this.wait(hold);
    window.dispatchEvent(new KeyboardEvent('keyup', opts));
  }

  // ------------------------------------------------------------ takes
  /** Start recording where you stand and look (move by hand, or by script). */
  record() {
    this.take = { t: 0, frames: [], at: new Date().toISOString() };
  }

  /** Stop recording: the take ({ at, frames: [[t, x, z, yaw, pitch], ...] }). */
  stopRecording() {
    const take = this.take;
    this.take = null;
    if (take) delete take.t;
    return take;
  }

  /**
   * Walk a take again (`speed` 1 = as recorded). It starts by walking to the
   * take's first spot, then follows it frame by frame through the same walk.
   */
  async play(take, { speed = 1 } = {}) {
    const F = take.frames;
    if (!F?.length) return { reached: false };
    const [, x0, z0, y0, p0] = F[0];
    await this.walkTo(x0, z0, { keepLook: true, within: 0.05 });
    await this.turnTo(deg(y0), deg(p0));
    const L = this.ctx.look, c = this.ctx.camera.position;
    let t = F[0][0], i = 0;
    return this.#run((dt) => {
      t += dt * speed;
      while (i < F.length - 2 && F[i + 1][0] < t) i++;
      const a = F[i], b = F[Math.min(i + 1, F.length - 1)];
      const k = b[0] > a[0] ? Math.min(1, Math.max(0, (t - a[0]) / (b[0] - a[0]))) : 1;
      const x = a[1] + (b[1] - a[1]) * k, z = a[2] + (b[2] - a[2]) * k;
      L.targetYaw = a[3] + wrap(b[3] - a[3]) * k;
      L.targetPitch = a[4] + (b[4] - a[4]) * k;
      this.step = { x: x - c.x, z: z - c.z };
      return t >= F.at(-1)[0] ? this.#halt(true) : undefined;
    });
  }

  /** Keep a take in this browser (localStorage), by name. */
  save(take, name) {
    localStorage.setItem(`director:${name}`, JSON.stringify(take));
    return name;
  }

  load(name) {
    const s = localStorage.getItem(`director:${name}`);
    return s ? JSON.parse(s) : null;
  }

  /** The names of the takes kept in this browser. */
  get takes() {
    return Object.keys(localStorage).filter((k) => k.startsWith('director:')).map((k) => k.slice(9));
  }

  // ------------------------------------------------------------ stills
  /**
   * Save one frame at `height` px (default 3000) as captures/<name>.png
   * (dev server only: vite.config.js). `pose` ({ position, target, fov })
   * renders from a free camera, e.g. an aerial of the world. Resolves with
   * { file, width, height }.
   */
  async still(name, { height = 3000, pose = null, cursor = true } = {}) {
    const blob = await this.ctx.still({ height, pose, cursor });
    const res = await fetch(`/__capture?name=${encodeURIComponent(name)}`, { method: 'POST', body: blob });
    if (!res.ok) throw new Error(`capture failed (${res.status}): run the dev server`);
    const { file } = await res.json();
    const bmp = await createImageBitmap(blob);
    return { file, width: bmp.width, height: bmp.height };
  }

  /** The feel cells by id, for pick(). */
  get cells() {
    return CELLS.map((c) => c.id);
  }
}

