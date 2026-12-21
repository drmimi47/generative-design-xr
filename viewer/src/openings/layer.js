import * as THREE from 'three';
import { WALLS, WALL_T, wallFrame, openingUV, skylightsOf, openingKey, skylightKey } from '../generate/model.js';
import { isPassable } from '../generate/world.js';
import { sunDirection, onSun, ROOF_T, SUN_GLSL, daylightUniforms } from '../sunlight.js';
import { wallCells } from '../room.js';
import { SYSTEMS, build, freshGenome, mutate, blend } from './systems.js';
import { openness } from './openness.js';

/**
 * Parametric systems in the openings (systems.js): every window and skylight
 * of the rooms around you carries one (a perforated plate, a Voronoi screen,
 * kinetic folding panels, rotating fins, louvers, a waffle grid), each with
 * its own genes. Doorways and openings down to the floor stay clear: you
 * walk through those.
 *
 * Transform mode: every 3 steps you walk, every opening's genes mutate (now
 * and then it takes up another system) and it morphs into its next
 * generation: the geometry is rebuilt from the blended genes each frame, so
 * fins turn, holes grow and cells drift continuously. Attractors follow
 * where you stand; blades turn with the sun.
 *
 * The systems cast real sun shadows into the room you are in: the room's
 * own surfaces are drawn by a daylight shader, so invisible shadow catchers
 * lie over its walls, floor and ceiling (cut around the openings).
 *
 * And they count: once a system settles, how much sky it lets through is
 * measured from its geometry (openness.js), and screens() hands those to the
 * design, where they scale each opening's daylight (metrics.js). A denser
 * generation makes the room dimmer, in the numbers as well as to the eye,
 * and the feel search works from the room as it is now.
 */

const MORPH = 1.6;            // s, one generation flowing into the next
const STEP = 0.7;             // m, one step
export const LIVE_STEPS = 3;  // transform mode: a new generation every 3 steps
const NEAR = 22;              // m, rooms this close carry their systems
const ease = (x) => x * x * (3 - 2 * x);

function systemMaterial() {
  const u = { uFade: { value: 1 } };
  const mat = new THREE.MeshLambertMaterial({ color: '#d9d6cf', side: THREE.DoubleSide, shadowSide: THREE.DoubleSide });
  mat.onBeforeCompile = (sh) => {
    Object.assign(sh.uniforms, u);
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', '#include <common>\nuniform float uFade;\nfloat sysHash(vec2 p) { return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }')
      .replace('void main() {', 'void main() {\nif (uFade < 0.999 && sysHash(gl_FragCoord.xy) > uFade) discard;');
  };
  mat.userData.u = u;
  return mat;
}

/**
 * The shadow catcher: shows a system's sun shadow, but only where the room
 * really gets direct sun (the room's own sun test, sunlight.js sunAt, with
 * the same uniforms as the room you stand in). Everywhere else the room is
 * already out of the sun, and stays exactly as the room shader draws it.
 */
function catcherMaterial() {
  // depthWrite off: a catcher is see-through, so it must never hide the wall it lies on
  // (drawn first, it would write depth and the wall behind would fail the test and vanish)
  const mat = new THREE.ShadowMaterial({ opacity: 0.5, side: THREE.DoubleSide, depthWrite: false });
  mat.onBeforeCompile = (sh) => {
    Object.assign(sh.uniforms, daylightUniforms);
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vSunWorld;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvSunWorld = (modelMatrix * vec4(position, 1.0)).xyz;');
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', `#include <common>\nvarying vec3 vSunWorld;\n${SUN_GLSL}`)
      .replace('gl_FragColor = vec4( color, opacity * ( 1.0 - getShadowMask() ) );',
        'gl_FragColor = vec4( color, opacity * ( 1.0 - getShadowMask() ) * sunAt( vSunWorld, 0.01 ) );');
  };
  return mat;
}

/** Every opening a system can fill, in a room: wall windows (not walk-through) and skylights. */
function openingsOf(rec, state) {
  const out = [];
  for (const id of WALLS) {
    const f = wallFrame(state, id);
    for (const o of state.walls[id].openings) {
      if (isPassable(o) || o.type === 'doorway') continue;
      const [u0, v0, u1, v1] = openingUV(f, o);
      const uc = (u0 + u1) / 2, vc = (v0 + v1) / 2;
      const centre = new THREE.Vector3(f.origin[0] + f.u[0] * uc, vc, f.origin[2] + f.u[2] * uc);
      out.push({
        local: openingKey(id, u0, u1, v0, v1),
        room: rec.id, sky: false, a: (u1 - u0) / 2, b: (v1 - v0) / 2, T: WALL_T, centre,
        U: new THREE.Vector3(...f.u), V: new THREE.Vector3(0, 1, 0), N: new THREE.Vector3(...f.normal),
      });
    }
  }
  for (const k of skylightsOf(state)) {
    const x0 = Math.min(k.x0, k.x1), x1 = Math.max(k.x0, k.x1), z0 = Math.min(k.z0, k.z1), z1 = Math.max(k.z0, k.z1);
    out.push({
      local: skylightKey(x0, x1, z0, z1, state.height),
      room: rec.id, sky: true, a: (x1 - x0) / 2, b: (z1 - z0) / 2, T: ROOF_T,
      centre: new THREE.Vector3((x0 + x1) / 2, state.height, (z0 + z1) / 2),
      U: new THREE.Vector3(1, 0, 0), V: new THREE.Vector3(0, 0, 1), N: new THREE.Vector3(0, -1, 0),
    });
  }
  for (const o of out) o.key = `${rec.id}:${o.local}`;
  return out;
}

let seedCounter = 1;

export class OpeningsLayer {
  constructor(scene, world, { renderer, room }) {
    this.world = world;
    this.room = room;
    this.group = new THREE.Group();
    this.group.name = 'opening-systems';
    scene.add(this.group);
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    // The sun (shadows) and a soft sky light: these only reach the systems and the catchers.
    this.travel = sunDirection(new THREE.Vector3());
    this.sun = new THREE.DirectionalLight(0xfff3e2, 2.6);
    this.sun.castShadow = true;
    this.sun.shadow.mapSize.set(2048, 2048);
    const sc = this.sun.shadow.camera;
    sc.left = -14; sc.right = 14; sc.top = 14; sc.bottom = -14; sc.near = 1; sc.far = 90;
    this.sun.shadow.bias = -0.0005;
    this.sun.shadow.normalBias = 0.03;
    this.sky = new THREE.HemisphereLight(0xf4f6f8, 0x8a8780, 1.1);
    this.group.add(this.sun, this.sun.target, this.sky);
    this.catchers = new THREE.Group();
    this.group.add(this.catchers);
    this.catcherKey = '';

    this.on = false;          // systems in the openings at all
    this.live = false;        // transform mode
    this.generation = 0;
    this.history = [];        // earlier generations: Map key -> genome
    this.records = new Map(); // key -> { o, genome, from, t, mesh, old: [], builtAt, open }
    this.screensVersion = 0;  // bumps whenever a measured openness changes (see screens())
    this.sunVersion = 0;      // bumps when the sun moves (onSun)
    onSun(() => this.sunVersion++);
    this.walked = 0;
    this.last = null;
    this.focused = null;      // the opening you face (for the panel)
    this.onChange = null;
  }

  get stepsLeft() {
    return Math.max(1, Math.ceil(LIVE_STEPS - this.walked / STEP));
  }

  /**
   * How much sky each opening of room `roomId` lets through, for
   * state.screens (metrics.js transmittance): { openingKey: 0..1, '*': the
   * room's mean, for openings the search tries out }. null while the systems
   * are off or none has settled yet.
   */
  screens(roomId) {
    if (!this.on) return null;
    const out = {};
    let sum = 0, n = 0;
    for (const [, r] of this.records) {
      if (r.o.room !== roomId || r.open === undefined) continue;
      out[r.o.local] = r.open;
      sum += r.open; n++;
    }
    if (!n) return null;
    out['*'] = sum / n;
    return out;
  }

  /**
   * The systems in the windows of room `roomId` as they stand, for Grasshopper
   * (design.js openingsMessage): each one's triangles in world coordinates
   * ({ key, system, open, centre, v: [x, y, z, ...], f: [a, b, c, ...] }).
   * Skylights are left out: the Rhino room has no roof openings to put them in.
   */
  screenMeshes(roomId) {
    const out = [];
    if (!this.on) return out;
    const p = new THREE.Vector3();
    for (const [, r] of this.records) {
      if (r.o.room !== roomId || r.o.sky || !r.mesh) continue;
      const g = r.mesh.geometry, pos = g.attributes.position;
      const v = new Array(pos.count * 3);
      for (let i = 0; i < pos.count; i++) {
        p.fromBufferAttribute(pos, i).applyMatrix4(r.mesh.matrix);
        v[3 * i] = p.x; v[3 * i + 1] = p.y; v[3 * i + 2] = p.z;
      }
      const f = g.index ? Array.from(g.index.array) : Array.from({ length: pos.count }, (_, i) => i);
      out.push({ key: r.o.key, system: r.genome.system, open: r.open ?? null, centre: r.o.centre, v, f });
    }
    return out;
  }

  /** Fill every opening with a fresh system. */
  start() {
    this.on = true;
    this.generation = 1;
    this.history = [];
    for (const [, r] of this.records) this.#retire(r);
    this.records.clear();
    this.#sync();
    this.onChange?.();
  }

  next() {
    if (!this.on) return this.start();
    this.history.push(new Map([...this.records].map(([k, r]) => [k, r.genome])));
    if (this.history.length > 50) this.history.shift();
    for (const [, r] of this.records) this.#retarget(r, mutate(r.genome, r.o.sky));
    this.generation++;
    this.walked = 0;
    this.onChange?.();
  }

  back() {
    const prev = this.history.pop();
    if (!prev) return false;
    for (const [k, r] of this.records) if (prev.has(k)) this.#retarget(r, prev.get(k));
    this.generation = Math.max(1, this.generation - 1);
    this.walked = 0;
    this.onChange?.();
    return true;
  }

  setLive(on) {
    if (on && !this.on) this.start();
    this.live = on;
    this.walked = 0;
    this.onChange?.();
  }

  /** Plain openings again. */
  clear() {
    this.on = false;
    this.live = false;
    this.generation = 0;
    this.history = [];
    for (const [, r] of this.records) this.#retire(r);
    this.records.clear();
    this.screensVersion++;
    this.onChange?.();
  }

  // ------------------------------------------------------------ internals
  #retarget(r, genome) {
    if (genome.system !== r.genome.system) {
      // Another system: the old one dissolves while the new one appears.
      if (r.mesh) { r.old.push(r.mesh); r.mesh = null; }
      r.from = null;
    } else {
      r.from = r.t < 1 ? blend(r.from ?? r.genome, r.genome, ease(r.t)) : r.genome;
    }
    r.genome = genome;
    r.t = 0;
  }

  #retire(r) {
    if (r.mesh) r.old.push(r.mesh);
    for (const m of r.old) (this.fading ??= []).push(m);
    r.mesh = null; r.old = [];
  }

  #sync() {
    const seen = new Set();
    const eye = this.eye ?? new THREE.Vector3();
    for (const rec of this.world.rooms) {
      const state = this.world.stateOf(rec);
      const b = state.bounds;
      const d = Math.hypot(Math.max(b.x0 - eye.x, 0, eye.x - b.x1), Math.max(b.z0 - eye.z, 0, eye.z - b.z1));
      if (rec.id !== this.world.activeId && d > NEAR) continue;
      for (const o of openingsOf(rec, state)) {
        seen.add(o.key);
        if (this.records.has(o.key)) { this.records.get(o.key).o = o; continue; }
        const r = { o, genome: freshGenome(o.sky), from: null, t: 1, mesh: null, old: [], seed: seedCounter++, builtAt: null };
        this.records.set(o.key, r);
      }
    }
    for (const [k, r] of this.records) {
      if (seen.has(k)) continue;
      this.#retire(r); // the opening changed or is too far away
      this.records.delete(k);
      if (r.open !== undefined) this.screensVersion++;
    }
  }

  #context(r, eye) {
    const o = r.o;
    const local = (v, p = false) => {
      const w = p ? v.clone().sub(o.centre) : v;
      return [w.dot(o.U), w.dot(o.V), w.dot(o.N)];
    };
    const toSun = this.travel.clone().negate();
    return { a: o.a, b: o.b, T: o.T, sky: o.sky, seed: r.seed, sun: local(toSun), eye: local(eye, true) };
  }

  #rebuild(r, genome, eye) {
    const m = build(genome, this.#context(r, eye));
    // Settled on its genome (not mid-morph): measure what it lets through,
    // once per genome (an attractor following you shifts it a little; that
    // is not re-measured every step).
    if (genome === r.genome && r.openFor !== genome) {
      r.openFor = genome;
      const open = openness(m.pos, r.o.a, r.o.b);
      if (Math.abs(open - (r.open ?? -1)) > 1e-4) { r.open = open; this.screensVersion++; }
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(m.pos, 3));
    geo.setAttribute('normal', new THREE.Float32BufferAttribute(m.nor, 3));
    geo.computeBoundingSphere();
    if (!r.mesh) {
      r.mesh = new THREE.Mesh(geo, systemMaterial());
      r.mesh.castShadow = true;
      r.mesh.receiveShadow = true;
      r.mesh.matrixAutoUpdate = false;
      r.mesh.material.userData.u.uFade.value = 0;
      this.group.add(r.mesh);
    } else {
      r.mesh.geometry.dispose();
      r.mesh.geometry = geo;
    }
    const o = r.o;
    r.mesh.matrix.makeBasis(o.U, o.V, o.N).setPosition(o.centre);
    r.mesh.matrixWorldNeedsUpdate = true;
    r.builtAt = eye.clone();
  }

  /** Invisible surfaces over the room you are in that show the systems' sun shadows. */
  #catchers() {
    const s = this.world.stateOf(this.world.active);
    const key = JSON.stringify([s.bounds, s.height, Object.values(s.walls).map((w) => w.openings), skylightsOf(s)]);
    if (key === this.catcherKey) return;
    this.catcherKey = key;
    for (const c of [...this.catchers.children]) { c.geometry.dispose(); this.catchers.remove(c); }
    const mat = this.catcherMat ??= catcherMaterial();
    const H = s.height, { x0, x1, z0, z1 } = s.bounds;
    const add = (cells, place) => {
      for (const [u0, v0, u1, v1] of cells) {
        const g = new THREE.PlaneGeometry(u1 - u0, v1 - v0);
        const mesh = new THREE.Mesh(g, mat);
        mesh.receiveShadow = true;
        mesh.renderOrder = 10; // after the room's surfaces
        place(mesh, (u0 + u1) / 2, (v0 + v1) / 2);
        this.catchers.add(mesh);
      }
    };
    for (const id of WALLS) {
      const f = wallFrame(s, id);
      const holes = s.walls[id].openings.map((o) => openingUV(f, o));
      const U = new THREE.Vector3(...f.u), N = new THREE.Vector3(...f.normal), V = new THREE.Vector3(0, 1, 0);
      add(wallCells(f.length, H, holes), (mesh, u, v) => {
        mesh.matrix.makeBasis(U, V, N).setPosition(f.origin[0] + f.u[0] * u + f.normal[0] * 0.004, v, f.origin[2] + f.u[2] * u + f.normal[2] * 0.004);
        mesh.matrixAutoUpdate = false;
      });
    }
    add([[0, 0, x1 - x0, z1 - z0]], (mesh) => { mesh.rotation.x = -Math.PI / 2; mesh.position.set((x0 + x1) / 2, 0.004, (z0 + z1) / 2); });
    const sky = skylightsOf(s).map((k) => [Math.min(k.x0, k.x1) - x0, Math.min(k.z0, k.z1) - z0, Math.max(k.x0, k.x1) - x0, Math.max(k.z0, k.z1) - z0]);
    add(wallCells(x1 - x0, z1 - z0, sky), (mesh, u, v) => { mesh.rotation.x = Math.PI / 2; mesh.position.set(x0 + u, H - 0.004, z0 + v); });
  }

  update(dt, eye, camera) {
    this.eye = eye;
    sunDirection(this.travel); // (the sun may have moved: setSun)
    if (this.last) {
      const d = Math.hypot(eye.x - this.last.x, eye.z - this.last.z);
      if (d < 1) this.walked += d;
    }
    this.last = { x: eye.x, z: eye.z };
    this.group.visible = this.on || (this.fading?.length ?? 0) > 0;
    if (this.on) {
      if (this.live && this.walked >= LIVE_STEPS * STEP) this.next();
      this.#sync();
      this.#catchers();
    }
    this.catchers.visible = this.on;
    this.sun.target.position.set(eye.x, 0, eye.z);
    this.sun.position.copy(this.sun.target.position).addScaledVector(this.travel, -45);

    // Morph, appear, and follow you.
    for (const [, r] of this.records) {
      const morphing = r.t < 1;
      if (morphing) r.t = Math.min(1, r.t + dt / MORPH);
      const follows = (r.genome.g.follow ?? 0) > 0.05 && r.o.room === this.world.activeId;
      const moved = r.builtAt && follows && r.builtAt.distanceTo(eye) > 0.12;
      const resun = r.sunAt !== this.sunVersion; // blades turn with the sun: rebuilt (and re-measured) when it moves
      if (resun) { r.sunAt = this.sunVersion; r.openFor = null; }
      if (!r.mesh || morphing || moved || resun) {
        // (the last frame of a morph builds the genome itself, so it is measured: #rebuild)
        const g = r.t < 1 && r.from ? blend(r.from, r.genome, ease(r.t)) : r.genome;
        this.#rebuild(r, g, eye);
      }
      const u = r.mesh.material.userData.u;
      u.uFade.value = Math.min(1, u.uFade.value + dt * 1.4);
      for (const m of r.old) m.material.userData.u.uFade.value -= dt * 1.4;
      r.old = r.old.filter((m) => {
        if (m.material.userData.u.uFade.value > 0) return true;
        this.#dispose(m);
        return false;
      });
    }
    this.fading = (this.fading ?? []).filter((m) => {
      m.material.userData.u.uFade.value -= dt * 1.4;
      if (m.material.userData.u.uFade.value > 0) return true;
      this.#dispose(m);
      return false;
    });

    // The opening you face (for the panel): the closest to the middle of your view.
    let best = null, bestA = 0.6;
    const fwd = camera.getWorldDirection(new THREE.Vector3());
    for (const [, r] of this.records) {
      if (r.o.room !== this.world.activeId) continue;
      const to = r.o.centre.clone().sub(eye);
      const a = to.angleTo(fwd);
      if (a < bestA) { bestA = a; best = r; }
    }
    if (best !== this.focused) { this.focused = best; this.onChange?.(); }
  }

  #dispose(m) {
    this.group.remove(m);
    m.geometry.dispose();
    m.material.dispose();
  }

  /** For the design exchange: every opening's system and genes. */
  message() {
    if (!this.on) return null;
    return { generation: this.generation, openings: [...this.records.values()].map((r) => ({ key: r.o.key, system: r.genome.system, genes: r.genome.g, open: r.open ?? null })) };
  }
}

export { SYSTEMS };
