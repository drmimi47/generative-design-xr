import * as THREE from 'three';
import { INK } from './config.js';
import { WALLS, wallFrame, openingUV } from './generate/model.js';
import { daylight, space } from './generate/metrics.js';
import { createSurfaceMaterial, daylightUniforms } from './surfaceMaterial.js';
import { apertures, setApertures, faceToWorld, FACE_IDS, MAX_OPEN, WALL_T } from './sunlight.js';
import { LightShafts } from './lightShafts.js';
import { DiffOverlay } from './diffOverlay.js';

/**
 * The room, rebuilt from a design state on demand (cheap enough to call on
 * every frame of a search playback).
 *
 * Each surface keeps the same mesh and the same `userData.surface` object for
 * its whole life (only their contents change), so the laser and the sketch
 * tool can hold on to them. Surface frames match the exchange convention:
 *   origin = corner where u = v = 0, u = left -> right from inside,
 *   v = up (walls) / towards north (floor, ceiling), u x v = inward normal.
 * The inner faces sit exactly on the room bounds; built walls are WALL_T
 * thick outward, with splayed reveals around every opening (separate meshes,
 * not hit-tested), and skylights get an upstand in the ceiling.
 *
 * Unbuilt walls / ceiling are ghosts: faint cool translucent planes with
 * hairline edges. When a design is approved they solidify (and lock).
 */

const LABEL = {
  north: 'North wall', east: 'East wall', south: 'South wall', west: 'West wall',
  floor: 'Floor', ceiling: 'Ceiling',
};
const IDS = [...WALLS, 'floor', 'ceiling'];
const FOCUS_GHOST = 0.45; // the surface under design: between ghost (1) and built (0)

// One neutral matte albedo (arctic model look): no material reads as concrete, plaster or wood.
const ALBEDO = { wall: '#9c9c9c', ceiling: '#a2a2a2', floor: '#8a8a8a', reveal: '#9c9c9c' };
const EDGE_GHOST = new THREE.Color(INK);
const EDGE_BUILT = new THREE.Color('#b9bcc2');

/** Quads for a set of [u0, v0, u1, v1] cells in a surface frame (world space). */
function cellsGeometry(o, U, V, N, cells) {
  const pos = new Float32Array(cells.length * 12);
  const nor = new Float32Array(cells.length * 12);
  const idx = [];
  let p = 0;
  cells.forEach(([u0, v0, u1, v1], c) => {
    for (const [u, v] of [[u0, v0], [u1, v0], [u1, v1], [u0, v1]]) {
      pos[p] = o.x + U.x * u + V.x * v;
      pos[p + 1] = o.y + U.y * u + V.y * v;
      pos[p + 2] = o.z + U.z * u + V.z * v;
      nor[p] = N.x; nor[p + 1] = N.y; nor[p + 2] = N.z;
      p += 3;
    }
    const b = c * 4;
    idx.push(b, b + 1, b + 2, b, b + 2, b + 3);
  });
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
  g.setIndex(idx);
  g.computeBoundingSphere();
  return g;
}

/** Planar quads [{ pts: [4 x Vector3], n: Vector3, open: index | -1 }] -> geometry with aOpen. */
function quadsGeometry(quads) {
  const pos = new Float32Array(quads.length * 12);
  const nor = new Float32Array(quads.length * 12);
  const open = new Float32Array(quads.length * 4);
  const idx = [];
  quads.forEach((q, c) => {
    q.pts.forEach((pt, k) => {
      pt.toArray(pos, c * 12 + k * 3);
      q.n.toArray(nor, c * 12 + k * 3);
      open[c * 4 + k] = q.open;
    });
    const b = c * 4;
    idx.push(b, b + 1, b + 2, b, b + 2, b + 3);
  });
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
  g.setAttribute('aOpen', new THREE.BufferAttribute(open, 1));
  g.setIndex(idx);
  g.computeBoundingSphere();
  return g;
}

/** A planar quad whose normal faces `toward`. */
function quad(pts, toward, open) {
  const n = new THREE.Vector3().subVectors(pts[1], pts[0]).cross(new THREE.Vector3().subVectors(pts[3], pts[0]));
  if (n.lengthSq() < 1e-12) n.subVectors(pts[2], pts[1]).cross(new THREE.Vector3().subVectors(pts[0], pts[1]));
  n.normalize();
  const c = pts.reduce((s, p) => s.add(p), new THREE.Vector3()).multiplyScalar(0.25);
  if (n.dot(toward.clone().sub(c)) < 0) n.negate();
  return { pts, n, open };
}

/** The splayed tunnel of every opening on face f (+ glass at the outside). */
function revealQuads(state, f, list, quads, glass) {
  for (const { ap, i } of list) {
    const [a0, a1, b0, b1] = ap.inner, [A0, A1, B0, B1] = ap.outer, T = ap.T;
    const P = (a, b, o) => faceToWorld(state, f, a, b, o);
    const axis = P((a0 + a1) / 2, (b0 + b1) / 2, T / 2);
    const k = i < MAX_OPEN ? i : -2;
    quads.push(quad([P(a0, b0, 0), P(a0, b1, 0), P(A0, B1, T), P(A0, B0, T)], axis, k));
    quads.push(quad([P(a1, b0, 0), P(a1, b1, 0), P(A1, B1, T), P(A1, B0, T)], axis, k));
    if (f === 4 || b0 > 0.02) quads.push(quad([P(a0, b0, 0), P(a1, b0, 0), P(A1, B0, T), P(A0, B0, T)], axis, k));
    quads.push(quad([P(a0, b1, 0), P(a1, b1, 0), P(A1, B1, T), P(A0, B1, T)], axis, k));
    if (ap.type !== 'door') {
      const o = T - 0.04;
      glass.push(P(A0, B0, o), P(A1, B0, o), P(A1, B1, o), P(A0, B1, o));
    }
  }
}

function glassGeometry(pts) {
  const g = new THREE.BufferGeometry();
  g.setFromPoints(pts);
  const idx = [];
  for (let b = 0; b < pts.length; b += 4) idx.push(b, b + 1, b + 2, b, b + 2, b + 3);
  g.setIndex(idx);
  g.computeBoundingSphere();
  return g;
}

/** Split a wall rectangle into cells around its openings (robust, no triangulator). */
function wallCells(L, H, holes) {
  const us = [...new Set([0, L, ...holes.flatMap((h) => [h[0], h[2]])])].filter((x) => x >= 0 && x <= L).sort((a, b) => a - b);
  const vs = [...new Set([0, H, ...holes.flatMap((h) => [h[1], h[3]])])].filter((y) => y >= 0 && y <= H).sort((a, b) => a - b);
  const cells = [];
  for (let i = 0; i < us.length - 1; i++) {
    for (let j = 0; j < vs.length - 1; j++) {
      const uc = (us[i] + us[i + 1]) / 2, vc = (vs[j] + vs[j + 1]) / 2;
      const open = holes.some(([a, b, c, d]) => uc > a && uc < c && vc > b && vc < d);
      if (!open && us[i + 1] - us[i] > 1e-6 && vs[j + 1] - vs[j] > 1e-6) cells.push([us[i], vs[j], us[i + 1], vs[j + 1]]);
    }
  }
  return cells;
}

function lineGeometry(points) {
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(points), 3));
  g.computeBoundingSphere();
  return g;
}

/** The outside: a pale overcast ground with a faint survey grid, fading into the sky. */
function groundMesh(sky) {
  const mat = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    uniforms: { uColor: { value: new THREE.Color(INK) }, uGround: { value: new THREE.Color('#d6d5d1') }, uSky: { value: sky } },
    vertexShader: /* glsl */ `
      varying vec3 vW;
      void main() {
        vec4 w = modelMatrix * vec4(position, 1.0);
        vW = w.xyz;
        gl_Position = projectionMatrix * viewMatrix * w;
      }`,
    fragmentShader: /* glsl */ `
      uniform vec3 uColor; uniform vec3 uGround; uniform vec3 uSky; varying vec3 vW;
      float line(vec2 p, float s, float px) {
        vec2 g = p / s; vec2 fw = max(fwidth(g), vec2(1e-5));
        vec2 l = abs(fract(g - 0.5) - 0.5) / fw;
        return 1.0 - min(min(l.x, l.y) / px, 1.0);
      }
      void main() {
        float d = length(vW.xz);
        float fade = 1.0 - smoothstep(5.0, 24.0, d);
        vec3 c = mix(uSky, uGround, 1.0 - smoothstep(6.0, 40.0, d));
        float a = (line(vW.xz, 1.0, 1.0) * 0.07 + line(vW.xz, 5.0, 1.4) * 0.09) * fade;
        gl_FragColor = vec4(mix(c, uColor, a), 1.0);
        #include <colorspace_fragment>
      }`,
  });
  const m = new THREE.Mesh(new THREE.PlaneGeometry(110, 110), mat);
  m.rotation.x = -Math.PI / 2;
  m.position.y = -0.004;
  m.renderOrder = -1;
  return m;
}

export class RoomView {
  constructor(scene) {
    this.group = new THREE.Group();
    this.group.name = 'room';
    this.items = {};
    this.surfaces = [];
    this.metrics = null;
    this.focusId = null; // the wall / ceiling being designed: half-solid so its openings read

    for (const id of IDS) {
      const kind = id === 'floor' ? 'floor' : id === 'ceiling' ? 'ceiling' : 'wall';
      const face = FACE_IDS.indexOf(id);
      const mat = createSurfaceMaterial({
        color: ALBEDO[kind], kind, face,
        transparent: kind !== 'floor',
        gloss: 0,
      });
      if (kind === 'floor') mat.userData.local.uWallAlbedo.value.setStyle(ALBEDO.wall, THREE.LinearSRGBColorSpace);
      const mesh = new THREE.Mesh(new THREE.BufferGeometry(), mat);
      mesh.name = id;
      mesh.userData.surface = {
        id, label: LABEL[id], kind,
        origin: new THREE.Vector3(), u: new THREE.Vector3(), v: new THREE.Vector3(),
        normal: new THREE.Vector3(), size: [1, 1],
      };
      const edges = new THREE.LineSegments(
        lineGeometry([]),
        new THREE.LineBasicMaterial({ color: INK, transparent: true, opacity: 0.4, depthWrite: false })
      );
      edges.renderOrder = 3;
      this.group.add(mesh, edges);
      let glass = null, reveal = null, revealMat = null;
      if (kind !== 'floor') {
        glass = new THREE.Mesh(new THREE.BufferGeometry(), new THREE.MeshBasicMaterial({
          color: '#dde7ec', transparent: true, opacity: 0, depthWrite: false, side: THREE.DoubleSide,
        }));
        glass.renderOrder = 1;
        revealMat = createSurfaceMaterial({ color: ALBEDO.reveal, kind: 'reveal', transparent: true });
        reveal = new THREE.Mesh(new THREE.BufferGeometry(), revealMat);
        reveal.name = `${id}-reveals`;
        this.group.add(glass, reveal);
      }
      const ghost = kind === 'floor' ? 0 : 1;
      this.items[id] = { mesh, mat, edges, glass, reveal, revealMat, kind, face, ghost, ghostTarget: ghost };
      this.surfaces.push(mesh);
    }

    // Previous position of the wall being worked on (dashed), during a search.
    this.baseline = new THREE.LineSegments(
      new THREE.BufferGeometry(),
      new THREE.LineDashedMaterial({ color: INK, dashSize: 0.12, gapSize: 0.08, transparent: true, opacity: 0.55, depthWrite: false })
    );
    this.baseline.visible = false;
    this.baseline.renderOrder = 4;
    this.sky = new THREE.Color('#eef0f2');
    this.group.add(this.baseline, groundMesh(this.sky));

    // No scene lights: the surfaces are lit by daylight through the openings
    // only (surfaceMaterial.js / sunlight.js).
    this.dayMap = 0;
    this.dayMapTarget = 0;
    // Experiments: light shafts through windows, and a before / after diff.
    this.light = new LightShafts(this.group);
    this.diff = new DiffOverlay(this.group);
    scene.add(this.group);
  }

  /**
   * Rebuild every surface from a design state.
   *   steady  light shafts follow the geometry without re-growing (a morph)
   *   quiet   the room is mid-morph: hide the before / after diff and rebuild
   *           it (fading in) once the room settles, instead of on every frame
   */
  update(state, { steady = false, quiet = false } = {}) {
    this.state = state; // what is on screen (the feel dial reads it)
    const { x0, x1, z0, z1 } = state.bounds;
    const H = state.height;
    const W = x1 - x0, D = z1 - z0;
    const aps = apertures(state);
    setApertures(state, aps);
    const onFace = (f) => aps.map((ap, i) => ({ ap, i })).filter((e) => e.ap.face === f);

    WALLS.forEach((id, f) => {
      const fr = wallFrame(state, id);
      const o = new THREE.Vector3(...fr.origin);
      const U = new THREE.Vector3(...fr.u);
      const V = new THREE.Vector3(0, 1, 0);
      const N = new THREE.Vector3(...fr.normal);
      const holes = state.walls[id].openings.map((op) => openingUV(fr, op));
      const it = this.items[id];
      this.#setSurface(it, o, U, V, N, [fr.length, H]);

      it.mesh.geometry.dispose();
      it.mesh.geometry = cellsGeometry(o, U, V, N, wallCells(fr.length, H, holes));

      // Hairlines: wall outline + every opening, a touch inside the room.
      const lift = N.clone().multiplyScalar(0.003);
      const P = (u, v) => o.clone().addScaledVector(U, u).addScaledVector(V, v).add(lift).toArray();
      const rect = (u0, v0, u1, v1) => [
        ...P(u0, v0), ...P(u1, v0), ...P(u1, v0), ...P(u1, v1),
        ...P(u1, v1), ...P(u0, v1), ...P(u0, v1), ...P(u0, v0),
      ];
      const pts = rect(0, 0, fr.length, H);
      for (const h of holes) pts.push(...rect(...h));
      it.edges.geometry.dispose();
      it.edges.geometry = lineGeometry(pts);

      // Thickness: splayed reveals, glass at the outside, and (seen through
      // a ghost neighbour or ceiling) the wall's ends and top.
      const quads = [], glass = [];
      revealQuads(state, f, onFace(f), quads, glass);
      const T = WALL_T;
      const [s0, s1] = f === 1 || f === 3 ? [z0, z1] : [x0, x1];
      const Q = (a, b, d) => faceToWorld(state, f, a, b, d);
      const inside = Q((s0 + s1) / 2, H / 2, -1);
      quads.push(quad([Q(s0 - T, 0, 0), Q(s0, 0, 0), Q(s0, H, 0), Q(s0 - T, H, 0)], inside, -1));
      quads.push(quad([Q(s1, 0, 0), Q(s1 + T, 0, 0), Q(s1 + T, H, 0), Q(s1, H, 0)], inside, -1));
      quads.push(quad([Q(s0 - T, H, 0), Q(s1 + T, H, 0), Q(s1 + T, H, T), Q(s0 - T, H, T)], Q((s0 + s1) / 2, H + 1, T / 2), -1));
      it.reveal.geometry.dispose();
      it.reveal.geometry = quadsGeometry(quads);
      it.glass.geometry.dispose();
      it.glass.geometry = glassGeometry(glass);
      it.locked = state.walls[id].locked;
      it.ghostTarget = id === this.focusId ? FOCUS_GHOST : it.locked ? 0 : 1;
    });

    // Floor: u = +x, v = towards north (-z), normal up.
    const floor = this.items.floor;
    const fo = new THREE.Vector3(x0, 0, z1), fu = new THREE.Vector3(1, 0, 0), fv = new THREE.Vector3(0, 0, -1);
    this.#setSurface(floor, fo, fu, fv, new THREE.Vector3(0, 1, 0), [W, D]);
    floor.mesh.geometry.dispose();
    floor.mesh.geometry = cellsGeometry(fo, fu, fv, new THREE.Vector3(0, 1, 0), [[0, 0, W, D]]);

    // Ceiling: u = +x, v = +z, normal down; skylights are holes with an upstand.
    const ceil = this.items.ceiling;
    const co = new THREE.Vector3(x0, H, z0), cu = new THREE.Vector3(1, 0, 0), cv = new THREE.Vector3(0, 0, 1);
    const cn = new THREE.Vector3(0, -1, 0);
    this.#setSurface(ceil, co, cu, cv, cn, [W, D]);
    const sky = onFace(4);
    const skyHoles = sky.map(({ ap }) => [ap.inner[0] - x0, ap.inner[2] - z0, ap.inner[1] - x0, ap.inner[3] - z0]);
    ceil.mesh.geometry.dispose();
    ceil.mesh.geometry = cellsGeometry(co, cu, cv, cn, wallCells(W, D, skyHoles));
    {
      const lift = cn.clone().multiplyScalar(0.003);
      const P = (u, v) => co.clone().addScaledVector(cu, u).addScaledVector(cv, v).add(lift).toArray();
      const pts = [];
      for (const [u0, v0, u1, v1] of skyHoles) {
        pts.push(...P(u0, v0), ...P(u1, v0), ...P(u1, v0), ...P(u1, v1), ...P(u1, v1), ...P(u0, v1), ...P(u0, v1), ...P(u0, v0));
      }
      ceil.edges.geometry.dispose();
      ceil.edges.geometry = lineGeometry(pts);
      const quads = [], glass = [];
      revealQuads(state, 4, sky, quads, glass);
      ceil.reveal.geometry.dispose();
      ceil.reveal.geometry = quadsGeometry(quads);
      ceil.glass.geometry.dispose();
      ceil.glass.geometry = glassGeometry(glass);
    }
    ceil.locked = state.ceilingLocked;
    ceil.ghostTarget = this.focusId === 'ceiling' ? FOCUS_GHOST : state.ceilingLocked ? 0 : 1;

    this.metrics = { day: daylight(state), space: space(state) };
    daylightUniforms.uIRC.value = this.metrics.day.irc;
    this.light.update(state, aps, steady);
    if (quiet) this.diff.group.visible = false;
    else {
      const hidden = !this.diff.group.visible;
      this.diff.update(state);
      if (hidden) { this.diff.group.visible = true; this.diff.alpha = 0; }
    }
  }

  #setSurface(it, o, U, V, N, size) {
    const s = it.mesh.userData.surface;
    s.origin.copy(o);
    s.u.copy(U);
    s.v.copy(V);
    s.normal.copy(N);
    s.size = size;
    const l = it.mat.userData.local;
    l.uOrigin.value.copy(o);
    l.uAxisU.value.copy(U);
    l.uAxisV.value.copy(V);
    l.uNormal.value.copy(N);
    l.uSize.value.set(size[0], size[1]);
  }

  /** Dashed outline of where a wall stood before the search. */
  showBaseline(state, wallId) {
    if (!WALLS.includes(wallId)) {
      this.baseline.visible = false;
      this.diff.setBase(state);
      return;
    }
    const f = wallFrame(state, wallId);
    const o = new THREE.Vector3(...f.origin), U = new THREE.Vector3(...f.u), N = new THREE.Vector3(...f.normal);
    const H = state.height, L = f.length;
    const P = (u, v) => o.clone().addScaledVector(U, u).add(new THREE.Vector3(0, v, 0)).addScaledVector(N, 0.004).toArray();
    this.baseline.geometry.dispose();
    this.baseline.geometry = lineGeometry([
      ...P(0, 0), ...P(L, 0), ...P(L, 0), ...P(L, H), ...P(L, H), ...P(0, H), ...P(0, H), ...P(0, 0),
    ]);
    this.baseline.computeLineDistances();
    this.baseline.visible = !this.diff.enabled; // the diff draws the whole old room instead
    this.diff.setBase(state);
  }

  /** The search is over (built or cancelled): the diff lingers on what changed, if anything. */
  hideBaseline() {
    this.baseline.visible = false;
    this.diff.release();
  }

  /** Half-solidify the wall or ceiling being designed (null = none), so its openings read while comparing. */
  setFocus(id) {
    this.focusId = id;
    for (const [wid, it] of Object.entries(this.items)) {
      if (it.kind === 'floor') continue;
      it.ghostTarget = wid === id ? FOCUS_GHOST : it.locked ? 0 : 1; // a built wall reopens too
    }
  }

  /** Is this wall (or the ceiling) built (locked)? */
  isLocked(id) {
    return !!this.items[id]?.locked;
  }

  toggleDaylightMap() {
    this.dayMapTarget = this.dayMapTarget ? 0 : 1;
    return !!this.dayMapTarget;
  }

  tick(dt) {
    const k = 1 - Math.exp(-dt * 5);
    const fg = daylightUniforms.uFaceGhost.value;
    for (const it of Object.values(this.items)) {
      it.ghost += (it.ghostTarget - it.ghost) * k;
      if (Math.abs(it.ghostTarget - it.ghost) < 1e-3) it.ghost = it.ghostTarget;
      const g = it.ghost;
      it.mat.userData.local.uGhost.value = g;
      it.mat.depthWrite = g < 0.5;
      it.mesh.userData.aoSolid = g < 0.5; // cinematic AO (main.js) only sees the built room
      if (it.face >= 0 && it.face < 5) fg[it.face] = g;
      // Ghosts: crisp blueprint hairlines. Built: the reveals draw the openings.
      it.edges.material.opacity = it.kind === 'floor' ? 0 : 0.06 + 0.38 * g;
      it.edges.material.color.lerpColors(EDGE_BUILT, EDGE_GHOST, Math.min(1, g * 1.6));
      if (it.glass) it.glass.material.opacity = 0.16 * (1 - g);
      if (it.reveal) {
        it.revealMat.userData.local.uGhost.value = g;
        it.revealMat.depthWrite = g < 0.5;
        it.reveal.visible = g < 0.97;
        it.reveal.userData.aoSolid = g < 0.5;
      }
    }
    this.dayMap += (this.dayMapTarget - this.dayMap) * (1 - Math.exp(-dt * 8));
    daylightUniforms.uDayMap.value = this.dayMap;
    daylightUniforms.uTime.value = performance.now() / 1000;
    this.light.tick(dt);
    this.diff.tick(dt, performance.now() / 1000);
  }
}
