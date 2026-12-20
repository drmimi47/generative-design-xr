import * as THREE from 'three';
import { INK } from './config.js';
import { WALLS, WALL_T, wallFrame, openingUV, aToU, skylightsOf } from './generate/model.js';
import { sharedWalls, distanceTo, openingsIn } from './generate/world.js';
import { sunDirection, onSun, ROOF_T } from './sunlight.js';
import { wallCells } from './room.js';

/**
 * The rest of the world: every room except the one you stand in (RoomView
 * draws that one, with its daylight). Seen from outside or through a
 * doorway, so they are drawn simply and cheaply, as solid "arctic" model
 * massing in the overcast: built walls are thick (both faces, reveals, caps),
 * built ceilings are slabs, unbuilt walls and ceilings are hairline
 * outlines. Rebuilt only when the world changes; rooms far away are hidden
 * (only nearby "chunks" are drawn).
 */

const VIEW_DIST = 45; // m from you to a room's footprint
const T = WALL_T;
const INSET = 0.004; // m, roof slab edges in from the walls' outer faces (no shared planes)
const EDGE_BUILT = new THREE.Color('#b9bcc2');

const shaded = new Set(); // every massing material, so they follow the sun (setSun)
onSun(() => { for (const m of shaded) sunDirection(m.uniforms.uSun.value).negate(); });

function shadeMaterial(color, amb, sunE) {
  const m = new THREE.ShaderMaterial({
    uniforms: {
      uColor: { value: new THREE.Color().setStyle(color, THREE.LinearSRGBColorSpace) },
      uSun: { value: sunDirection().negate() },
      uAmb: { value: amb },
      uSunE: { value: sunE },
    },
    vertexShader: /* glsl */ `
      varying vec3 vN;
      void main() {
        vN = normal;
        gl_Position = projectionMatrix * viewMatrix * modelMatrix * vec4(position, 1.0);
      }`,
    fragmentShader: /* glsl */ `
      uniform vec3 uColor; uniform vec3 uSun; uniform float uAmb; uniform float uSunE;
      varying vec3 vN;
      void main() {
        vec3 n = normalize(vN);
        float sky = 0.62 + 0.38 * n.y;
        vec3 col = uColor * (uAmb * sky + uSunE * max(dot(n, uSun), 0.0));
        gl_FragColor = vec4(col, 1.0);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`,
  });
  shaded.add(m);
  return m;
}

/** Collects quads ({ 4 points, normal }) and turns them into one geometry. */
class Quads {
  constructor() { this.pos = []; this.nor = []; }
  add(pts, n) {
    for (const p of pts) { this.pos.push(p[0], p[1], p[2]); this.nor.push(n[0], n[1], n[2]); }
  }
  geometry() {
    const n = this.pos.length / 12, idx = [];
    for (let c = 0; c < n; c++) { const b = c * 4; idx.push(b, b + 1, b + 2, b, b + 2, b + 3); }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(this.nor, 3));
    g.setIndex(idx);
    g.computeBoundingSphere();
    return g;
  }
}

/** A quad from 4 corners, wound to face along n (both winding orders are fine for FrontSide). */
function face(Q, pts, n) {
  const e1 = pts[1].map((v, i) => v - pts[0][i]), e2 = pts[3].map((v, i) => v - pts[0][i]);
  const c = [e1[1] * e2[2] - e1[2] * e2[1], e1[2] * e2[0] - e1[0] * e2[2], e1[0] * e2[1] - e1[1] * e2[0]];
  Q.add(c[0] * n[0] + c[1] * n[1] + c[2] * n[2] >= 0 ? pts : [pts[0], pts[3], pts[2], pts[1]], n);
}

const rect = (P, u0, v0, u1, v1) => [...P(u0, v0), ...P(u1, v0), ...P(u1, v0), ...P(u1, v1), ...P(u1, v1), ...P(u0, v1), ...P(u0, v1), ...P(u0, v0)];

/**
 * One room's massing.
 *   others  the other rooms ({ id, state }), for its shared walls
 *   drawn   ids of the rooms a RoomView draws (the one you stand in, and the
 *           lit rooms next door, worldLight.js): they draw their own inner
 *           faces, reveals and the wall ends in their inner planes
 *   lit     this room is one of them: only its outside is drawn here (outer
 *           faces, wall end caps, the roof slab), never a face twice
 * Every room draws its own half of a shared wall's reveals (they meet in the
 * middle of the wall), so a reveal is never drawn twice either.
 */
function buildRoom(id, state, others, drawn, lit, mats) {
  const outer = new Quads(), inner = new Quads(), floor = new Quads();
  const built = [], ghost = [];
  const { x0, x1, z0, z1 } = state.bounds;
  const H = state.height;
  const shared = sharedWalls(state, others);
  const up = [0, 1, 0];

  for (const wid of WALLS) {
    const w = state.walls[wid];
    const f = wallFrame(state, wid);
    const L = f.length, U = f.u, N = f.normal, O = f.origin;
    const P = (u, v, d = 0) => [O[0] + U[0] * u - N[0] * d, v, O[2] + U[2] * u - N[2] * d];
    const ops = openingsIn(state, wid);
    const holes = ops.map((o) => openingUV(f, o));
    if (!lit) {
      const lines = w.locked ? built : ghost;
      lines.push(...rect((u, v) => P(u, v, -0.003), 0, 0, L, H));
      for (const h of holes) lines.push(...rect((u, v) => P(u, v, -0.003), ...h));
    }
    if (!w.locked) continue;

    const sh = shared[wid];
    const minus = N.map((x) => -x || 0), back = U.map((x) => -x || 0);
    // Inner face (into this room).
    if (!lit) for (const [u0, v0, u1, v1] of wallCells(L, H, holes)) face(inner, [P(u0, v0), P(u1, v0), P(u1, v1), P(u0, v1)], N);
    // Outer face, WALL_T out, past both corners; not where a neighbour's wall is (its inner face is
    // there), up to the neighbour's height (a taller room shows its outside above a lower one).
    const cut = sh.map((s) => {
      const a = aToU(f, s.lo), b = aToU(f, s.hi);
      const nh = others.find((o) => o.id === s.id)?.state.height ?? H;
      const e = drawn.has(s.id) ? T : 0; // a RoomView draws that room's wall ends there
      return [Math.min(a, b) + T - e, 0, Math.max(a, b) + T + e, Math.min(H, nh)];
    });
    for (const [u0, v0, u1, v1] of wallCells(L + 2 * T, H, [...holes.map(([a, b, c, d]) => [a + T, b, c + T, d]), ...cut])) {
      face(outer, [P(u0 - T, v0, T), P(u1 - T, v0, T), P(u1 - T, v1, T), P(u0 - T, v1, T)], minus);
    }
    // Top, and the ends where the wall it meets is not built (a RoomView draws the top and the
    // end strips in the inner plane of a lit room; the end caps are drawn here).
    if (!lit) face(outer, [P(-T, H, 0), P(L + T, H, 0), P(L + T, H, T), P(-T, H, T)], up);
    const [wStart, wEnd] = { north: ['west', 'east'], east: ['north', 'south'], south: ['east', 'west'], west: ['south', 'north'] }[wid];
    if (!state.walls[wStart].locked) {
      face(outer, [P(-T, 0, 0), P(-T, 0, T), P(-T, H, T), P(-T, H, 0)], back);
      if (!lit) face(outer, [P(-T, 0, 0), P(0, 0, 0), P(0, H, 0), P(-T, H, 0)], N);
    }
    if (!state.walls[wEnd].locked) {
      face(outer, [P(L + T, 0, 0), P(L + T, 0, T), P(L + T, H, T), P(L + T, H, 0)], U);
      if (!lit) face(outer, [P(L, 0, 0), P(L + T, 0, 0), P(L + T, H, 0), P(L, H, 0)], N);
    }
    // Reveals (straight): this room's own side; half deep on a shared stretch.
    if (!lit) {
      ops.forEach((o, i) => {
        const [u0, v0, u1, v1] = holes[i];
        const c = (o.a0 + o.a1) / 2;
        const d = sh.some((s) => c >= s.lo - 1e-6 && c <= s.hi + 1e-6) ? T / 2 : T;
        face(outer, [P(u0, v0, 0), P(u0, v0, d), P(u0, v1, d), P(u0, v1, 0)], U);
        face(outer, [P(u1, v0, 0), P(u1, v0, d), P(u1, v1, d), P(u1, v1, 0)], back);
        if (v0 > 0.02) face(outer, [P(u0, v0, 0), P(u1, v0, 0), P(u1, v0, d), P(u0, v0, d)], up);
        face(outer, [P(u0, v1, 0), P(u1, v1, 0), P(u1, v1, d), P(u0, v1, d)], [0, -1, 0]);
      });
    }
  }

  // Floor.
  if (!lit) face(floor, [[x0, 0.002, z0], [x1, 0.002, z0], [x1, 0.002, z1], [x0, 0.002, z1]], up);

  // Ceiling: a slab with skylight holes, or an outline. Its edges sit a few mm inside the walls'
  // outer faces, so they never share a plane with the wall of a taller room next door.
  const sky = skylightsOf(state);
  const C = (x, z, y = H) => [x, y, z];
  if (state.ceilingLocked) {
    const X0 = x0 - T + INSET, Z0 = z0 - T + INSET, W = x1 - x0 + 2 * T - 2 * INSET, D = z1 - z0 + 2 * T - 2 * INSET, top = H + ROOF_T;
    const skyHoles = sky.map((o) => [o.x0 - X0, o.z0 - Z0, o.x1 - X0, o.z1 - Z0]);
    // A lit room draws its own soffit and slab edges (RoomView): here only the top.
    if (!lit) {
      for (const [a0, b0, a1, b1] of wallCells(W, D, skyHoles)) {
        face(inner, [C(X0 + a0, Z0 + b0), C(X0 + a1, Z0 + b0), C(X0 + a1, Z0 + b1), C(X0 + a0, Z0 + b1)], [0, -1, 0]);
      }
    }
    for (const [a0, b0, a1, b1] of wallCells(W, D, skyHoles)) {
      face(outer, [C(X0 + a0, Z0 + b0, top), C(X0 + a1, Z0 + b0, top), C(X0 + a1, Z0 + b1, top), C(X0 + a0, Z0 + b1, top)], up);
    }
    const X1 = X0 + W, Z1 = Z0 + D;
    if (!lit) {
      face(outer, [C(X0, Z0), C(X1, Z0), C(X1, Z0, top), C(X0, Z0, top)], [0, 0, -1]);
      face(outer, [C(X0, Z1), C(X1, Z1), C(X1, Z1, top), C(X0, Z1, top)], [0, 0, 1]);
      face(outer, [C(X0, Z0), C(X0, Z1), C(X0, Z1, top), C(X0, Z0, top)], [-1, 0, 0]);
      face(outer, [C(X1, Z0), C(X1, Z1), C(X1, Z1, top), C(X1, Z0, top)], [1, 0, 0]);
      for (const o of sky) {
        face(outer, [C(o.x0, o.z0), C(o.x0, o.z1), C(o.x0, o.z1, top), C(o.x0, o.z0, top)], [1, 0, 0]);
        face(outer, [C(o.x1, o.z0), C(o.x1, o.z1), C(o.x1, o.z1, top), C(o.x1, o.z0, top)], [-1, 0, 0]);
        face(outer, [C(o.x0, o.z0), C(o.x1, o.z0), C(o.x1, o.z0, top), C(o.x0, o.z0, top)], [0, 0, 1]);
        face(outer, [C(o.x0, o.z1), C(o.x1, o.z1), C(o.x1, o.z1, top), C(o.x0, o.z1, top)], [0, 0, -1]);
      }
    }
  }
  if (!lit) {
    const cl = state.ceilingLocked ? built : ghost;
    const CP = (u, v) => C(u, v, H - 0.003);
    cl.push(...rect(CP, x0, z0, x1, z1));
    for (const o of sky) cl.push(...rect(CP, o.x0, o.z0, o.x1, o.z1));
  }

  const g = new THREE.Group();
  g.name = `world-room-${id}`;
  for (const [q, m] of [[outer, mats.outer], [inner, mats.inner], [floor, mats.floor]]) if (q.pos.length) g.add(new THREE.Mesh(q.geometry(), m));
  const seg = (pts, mat) => {
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
    const l = new THREE.LineSegments(geo, mat);
    l.renderOrder = 3;
    return l;
  };
  if (built.length) g.add(seg(built, mats.builtLine));
  if (ghost.length) g.add(seg(ghost, mats.ghostLine));
  return g;
}

export class WorldView {
  constructor(scene, world) {
    this.world = world;
    this.group = new THREE.Group();
    this.group.name = 'world';
    scene.add(this.group);
    this.mats = {
      outer: shadeMaterial('#9c9c9c', 1.25, 1.1),
      inner: shadeMaterial('#9c9c9c', 0.16, 0),
      floor: shadeMaterial('#8a8a8a', 0.55, 0.25),
      builtLine: new THREE.LineBasicMaterial({ color: EDGE_BUILT, transparent: true, opacity: 0.35, depthWrite: false }),
      ghostLine: new THREE.LineBasicMaterial({ color: INK, transparent: true, opacity: 0.15, depthWrite: false }),
    };
    this.rooms = new Map(); // id -> group
    this.key = '';
  }

  /**
   * Rebuild when the world changed; show only the rooms near you.
   *   lit  ids of the rooms next door drawn with daylight (worldLight.js):
   *        only their outside is drawn here
   */
  update(eye, lit = new Set()) {
    const w = this.world;
    const key = `${w.version}:${w.activeId}:${[...lit].sort((a, b) => a - b).join(',')}`;
    if (key !== this.key) {
      this.key = key;
      for (const g of this.rooms.values()) this.#dispose(g);
      this.rooms.clear();
      const all = w.rooms.map((r) => ({ id: r.id, state: w.stateOf(r) }));
      for (const r of all) {
        if (r.id === w.activeId) continue;
        const g = buildRoom(r.id, r.state, all.filter((o) => o.id !== r.id), new Set([w.activeId, ...lit]), lit.has(r.id), this.mats);
        g.userData.state = r.state;
        this.rooms.set(r.id, g);
        this.group.add(g);
      }
    }
    for (const g of this.rooms.values()) g.visible = distanceTo(g.userData.state, eye) < VIEW_DIST;
  }

  #dispose(g) {
    this.group.remove(g);
    g.traverse((o) => o.geometry?.dispose());
  }
}
