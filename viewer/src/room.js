import * as THREE from 'three';
import { INK } from './config.js';
import { WALLS, wallFrame, openingUV } from './generate/model.js';
import { openingsIn, withSpans } from './generate/world.js';
import { daylight, space } from './generate/metrics.js';
import { materialOf, tint } from './generate/materials.js';
import { createSurfaceMaterial, daylightUniforms } from './surfaceMaterial.js';
import { apertures, setApertures, faceToWorld, FACE_IDS, MAX_OPEN, WALL_T, ROOF_T } from './sunlight.js';
import { LightShafts } from './lightShafts.js';
import { DiffOverlay } from './diffOverlay.js';
import { LINE, fatSegments, setSegments, setFatOpacity } from './ui/lines.js';

/**
 * The room, rebuilt from a design state on demand (cheap enough to call on
 * every frame of a search playback).
 *
 * Each surface keeps the same mesh and the same `userData.surface` object for
 * its whole life (only their contents change), so the laser and the edge
 * editor can hold on to them. Surface frames match the exchange convention:
 *   origin = corner where u = v = 0, u = left -> right from inside,
 *   v = up (walls) / towards north (floor, ceiling), u x v = inward normal.
 * The inner faces sit exactly on the room bounds; built walls are WALL_T
 * thick outward, with splayed reveals around every opening (separate meshes,
 * not hit-tested), and skylights get an upstand in the ceiling.
 *
 * Unbuilt walls / ceiling are ghosts: faint cool translucent planes with
 * hairline edges. When a design is approved they solidify (and lock).
 * The wall or ceiling being designed is outlined in luminous white (its
 * perimeter, and its openings at the hair weight); its surface is unchanged.
 */

const LABEL = {
  north: 'North wall', east: 'East wall', south: 'South wall', west: 'West wall',
  floor: 'Floor', ceiling: 'Ceiling',
};
const IDS = [...WALLS, 'floor', 'ceiling'];
const FOCUS_IN = 0.01;
const SLAB_INSET = 0.004; // m, roof slab edges in from the walls' outer faces (as in worldView.js) // the focus outline sits this far inside the room and in from the corners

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

/**
 * The splayed tunnel of every opening on face f. Openings are plain holes
 * (subtractions) for now: no glass, frames or doors; that specificity comes later.
 */
function revealQuads(state, f, list, quads) {
  for (const { ap, i } of list) {
    const [a0, a1, b0, b1] = ap.inner, [A0, A1, B0, B1] = ap.outer, T = ap.depth ?? ap.T; // half on a shared wall
    const P = (a, b, o) => faceToWorld(state, f, a, b, o);
    const axis = P((a0 + a1) / 2, (b0 + b1) / 2, T / 2);
    const k = i < MAX_OPEN ? i : -2;
    quads.push(quad([P(a0, b0, 0), P(a0, b1, 0), P(A0, B1, T), P(A0, B0, T)], axis, k));
    quads.push(quad([P(a1, b0, 0), P(a1, b1, 0), P(A1, B1, T), P(A1, B0, T)], axis, k));
    if (f === 4 || b0 > 0.02) quads.push(quad([P(a0, b0, 0), P(a1, b0, 0), P(A1, B0, T), P(A0, B0, T)], axis, k));
    quads.push(quad([P(a0, b1, 0), P(a1, b1, 0), P(A1, B1, T), P(A0, B1, T)], axis, k));
  }
}

/** Split a wall rectangle into cells around its openings (robust, no triangulator). */
export function wallCells(L, H, holes) {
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

/** Segments of the rectangle [u0, v0, u1, v1] in a surface frame, `lift` metres along N, onto out. */
function rectSegments(o, U, V, N, lift, [u0, v0, u1, v1], out = []) {
  const P = (u, v) => out.push(o.x + U.x * u + V.x * v + N.x * lift, o.y + U.y * u + V.y * v + N.y * lift, o.z + U.z * u + V.z * v + N.z * lift);
  P(u0, v0); P(u1, v0); P(u1, v0); P(u1, v1);
  P(u1, v1); P(u0, v1); P(u0, v1); P(u0, v0);
  return out;
}

/** The focus outline of a surface: its perimeter (just inside) and its openings. */
function outlineOf(o, U, V, N, [L, H], holes) {
  const e = FOCUS_IN;
  const rim = rectSegments(o, U, V, N, e, [e, e, L - e, H - e]);
  const open = [];
  for (const h of holes) rectSegments(o, U, V, N, e, h, open);
  return { rim, open };
}

/**
 * A luminous white outline at `css` px, with a faint, wide, unoffset dark
 * diffusion under it (three soft bands, like edgeEdit's grabbed edge), so it
 * separates from a pale ghost wall. Parts: [shade x 3, core].
 */
const SHADE = [3, 6, 10]; // band widths, in strokes
function glowOutline(css) {
  const parts = SHADE.map((w) => {
    const g = fatSegments(4, css * w, { opacity: 0, bloom: false, renderOrder: 5 });
    for (const p of g.userData.fat.parts) p.line.material.color.set(0x000000);
    return g;
  });
  parts.push(fatSegments(4, css, { opacity: 0, renderOrder: 6 }));
  const group = new THREE.Group();
  group.add(...parts);
  return {
    group,
    set: (pts) => { for (const g of parts) setSegments(g, pts); },
    opacity: (a) => {
      parts.forEach((g, i) => setFatOpacity(g, i < SHADE.length ? 0.035 * a : a));
      group.visible = a > 0;
    },
  };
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
        // Centred on you (main.js keeps the plane under you), so the plane never ends.
        float d = length(vW.xz - cameraPosition.xz);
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
  /**
   *   daylight  the room's daylight uniforms (sunlight.js; the room you are in by default)
   *   lite      a room next door (worldLight.js): drawn and lit exactly like the room
   *             you are in, so walking in changes nothing on screen, but with no
   *             focus outline, diff, ground or pointing, and a presence (fade in)
   */
  constructor(scene, { daylight = daylightUniforms, lite = false } = {}) {
    this.group = new THREE.Group();
    this.group.name = lite ? 'room-next-door' : 'room';
    this.daylight = daylight;
    this.lite = lite;
    this.presence = 1;
    // Phantom cells next to this room (worldLight.js): their shared stretches are drawn
    // like shared walls (half-deep straight reveals), as they will be once you step in.
    this.cells = [];
    this.items = {};
    this.surfaces = [];
    this.metrics = null;
    this.focusId = null; // the wall / ceiling being designed: outlined in white

    for (const id of IDS) {
      const kind = id === 'floor' ? 'floor' : id === 'ceiling' ? 'ceiling' : 'wall';
      const face = FACE_IDS.indexOf(id);
      const mat = createSurfaceMaterial({
        color: ALBEDO[kind], kind, face,
        transparent: kind !== 'floor',
        gloss: 0,
        daylight, see: kind === 'wall', pointable: !lite,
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
      let reveal = null, revealMat = null;
      if (kind !== 'floor') {
        // Reveals stay solid near you (only the wall faces clear): order-free, the same from either room.
        revealMat = createSurfaceMaterial({ color: ALBEDO.reveal, kind: 'reveal', face, transparent: true, daylight, pointable: !lite });
        reveal = new THREE.Mesh(new THREE.BufferGeometry(), revealMat);
        reveal.name = `${id}-reveals`;
        this.group.add(reveal);
      }
      const ghost = kind === 'floor' ? 0 : 1;
      this.items[id] = { mesh, mat, edges, reveal, revealMat, kind, face, ghost, ghostTarget: ghost };
      this.surfaces.push(mesh);
    }

    if (lite) {
      this.light = new LightShafts(this.group, { daylight, neighbour: true });
      scene.add(this.group);
      return;
    }

    // The focus outline: perimeter at the regular weight, openings at hair (ui/lines.js).
    this.focusRim = glowOutline(LINE.regular);
    this.focusOpen = glowOutline(LINE.hair);
    this.focusOpenEmpty = true;
    this.focusAlpha = 0;
    this.group.add(this.focusRim.group, this.focusOpen.group);

    this.sky = new THREE.Color('#eef0f2');
    this.ground = groundMesh(this.sky);
    this.group.add(this.ground);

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
    const aps = apertures(withSpans(state, this.cells));
    setApertures(state, aps, this.daylight);
    const onFace = (f) => aps.map((ap, i) => ({ ap, i })).filter((e) => e.ap.face === f);

    WALLS.forEach((id, f) => {
      const fr = wallFrame(state, id);
      const o = new THREE.Vector3(...fr.origin);
      const U = new THREE.Vector3(...fr.u);
      const V = new THREE.Vector3(0, 1, 0);
      const N = new THREE.Vector3(...fr.normal);
      const holes = openingsIn(state, id).map((op) => openingUV(fr, op));
      const it = this.items[id];
      this.#setSurface(it, o, U, V, N, [fr.length, H]);

      it.mesh.geometry.dispose();
      it.mesh.geometry = cellsGeometry(o, U, V, N, wallCells(fr.length, H, holes));

      // Hairlines: wall outline + every opening, a touch inside the room.
      const pts = rectSegments(o, U, V, N, 0.003, [0, 0, fr.length, H]);
      for (const h of holes) rectSegments(o, U, V, N, 0.003, h, pts);
      it.edges.geometry.dispose();
      it.edges.geometry = lineGeometry(pts);
      it.outline = outlineOf(o, U, V, N, [fr.length, H], holes);

      // Thickness: splayed reveals (the openings are plain holes), and (seen through
      // a ghost neighbour or ceiling) the wall's ends and top.
      const quads = [];
      revealQuads(state, f, onFace(f), quads);
      const T = WALL_T;
      const [s0, s1] = f === 1 || f === 3 ? [z0, z1] : [x0, x1];
      const Q = (a, b, d) => faceToWorld(state, f, a, b, d);
      const inside = Q((s0 + s1) / 2, H / 2, -1);
      // The corner pieces carry the inner face on past the corner (-3): lit
      // like the wall itself, not like an outside surface under open sky.
      quads.push(quad([Q(s0 - T, 0, 0), Q(s0, 0, 0), Q(s0, H, 0), Q(s0 - T, H, 0)], inside, -3));
      quads.push(quad([Q(s1, 0, 0), Q(s1 + T, 0, 0), Q(s1 + T, H, 0), Q(s1, H, 0)], inside, -3));
      quads.push(quad([Q(s0 - T, H, 0), Q(s1 + T, H, 0), Q(s1 + T, H, T), Q(s0 - T, H, T)], Q((s0 + s1) / 2, H + 1, T / 2), -1));
      it.reveal.geometry.dispose();
      it.reveal.geometry = quadsGeometry(quads);
      it.locked = state.walls[id].locked;
      it.ghostTarget = it.locked ? 0 : 1;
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
      const pts = [];
      for (const h of skyHoles) rectSegments(co, cu, cv, cn, 0.003, h, pts);
      ceil.edges.geometry.dispose();
      ceil.edges.geometry = lineGeometry(pts);
      const quads = [];
      revealQuads(state, 4, sky, quads);
      // A built ceiling is a slab: its soffit over the walls and its edges (seen from outside,
      // through an unbuilt wall), a few mm in from the walls' outer faces like worldView's.
      {
        const e = WALL_T - SLAB_INSET, top = H + ROOF_T;
        const X0 = x0 - e, X1 = x1 + e, Z0 = z0 - e, Z1 = z1 + e;
        const below = new THREE.Vector3((x0 + x1) / 2, H - 1, (z0 + z1) / 2);
        for (const [a0, b0, a1, b1] of wallCells(X1 - X0, Z1 - Z0, [[e, e, e + W, e + D]])) {
          const P = (a, b) => new THREE.Vector3(X0 + a, H, Z0 + b);
          quads.push(quad([P(a0, b0), P(a1, b0), P(a1, b1), P(a0, b1)], below, -1));
        }
        const V3 = (x, y, z) => new THREE.Vector3(x, y, z);
        const mid = (x0 + x1) / 2, mz = (z0 + z1) / 2;
        quads.push(quad([V3(X0, H, Z0), V3(X1, H, Z0), V3(X1, top, Z0), V3(X0, top, Z0)], V3(mid, H, Z0 - 1), -1));
        quads.push(quad([V3(X0, H, Z1), V3(X1, H, Z1), V3(X1, top, Z1), V3(X0, top, Z1)], V3(mid, H, Z1 + 1), -1));
        quads.push(quad([V3(X0, H, Z0), V3(X0, H, Z1), V3(X0, top, Z1), V3(X0, top, Z0)], V3(X0 - 1, H, mz), -1));
        quads.push(quad([V3(X1, H, Z0), V3(X1, H, Z1), V3(X1, top, Z1), V3(X1, top, Z0)], V3(X1 + 1, H, mz), -1));
      }
      ceil.reveal.geometry.dispose();
      ceil.reveal.geometry = quadsGeometry(quads);
      ceil.outline = outlineOf(co, cu, cv, cn, [W, D], skyHoles);
    }
    ceil.locked = state.ceilingLocked;
    ceil.ghostTarget = state.ceilingLocked ? 0 : 1;
    this.#applyMaterials(state);
    if (this.lite) {
      this.daylight.uIRC.value = daylight(state).irc;
      this.light.update(state, aps, true);
      return;
    }
    this.#drawFocus();

    this.metrics = { day: daylight(state), space: space(state) };
    this.daylight.uIRC.value = this.metrics.day.irc;
    this.light.update(state, aps, steady);
    if (quiet) this.diff.group.visible = false;
    else {
      const hidden = !this.diff.group.visible;
      this.diff.update(state);
      if (hidden) { this.diff.group.visible = true; this.diff.alpha = 0; }
    }
  }

  /**
   * Each surface's material (generate/materials.js): its clay-toned colour and
   * its joint lines; the wall's reveals take the colour, without lines. A
   * surface with none keeps the neutral albedo. Only touches the uniforms
   * when a surface's material changed (update runs every playback frame).
   */
  #applyMaterials(state) {
    for (const id of IDS) {
      const it = this.items[id];
      const key = state.materials?.[id] ?? '';
      if (it.material === key) continue;
      it.material = key;
      const m = materialOf(state, id);
      const l = it.mat.userData.local;
      if (m) {
        l.uColor.value.setRGB(...tint(m));
        const [type, a, b, w, amt] = m.pattern;
        l.uPatType.value = type;
        l.uPat.value.set(a, b, w, amt);
        const [tex, amount, unit] = m.tex ?? [0, 0, 0];
        l.uTexType.value = tex;
        l.uTex.value.set(amount, unit, m.joint === 'light' ? 1 : 0);
      } else {
        l.uColor.value.setStyle(ALBEDO[it.kind], THREE.LinearSRGBColorSpace);
        l.uPatType.value = 0;
        l.uTexType.value = 0;
        l.uTex.value.set(0, 0, 0);
      }
      if (it.revealMat) {
        const r = it.revealMat.userData.local.uColor.value;
        if (m) r.copy(l.uColor.value);
        else r.setStyle(ALBEDO.reveal, THREE.LinearSRGBColorSpace);
      }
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

  /**
   * Outline the wall or ceiling being designed (null = none) in luminous
   * white: which surface will change, with its openings readable while
   * comparing. The surface itself (ghost or built) is left as it is.
   */
  setFocus(id) {
    this.focusId = id;
    this.#drawFocus();
  }

  /** The focus outline follows the focused surface as it morphs (fading out, it keeps the last one). */
  #drawFocus() {
    const ol = this.items[this.focusId]?.outline;
    if (!ol) return;
    this.focusRim.set(ol.rim);
    if (ol.open.length) this.focusOpen.set(ol.open);
    this.focusOpenEmpty = !ol.open.length;
  }

  /** Another room became the one you are in (world.js): no fading from the last one's walls. */
  settle() {
    for (const it of Object.values(this.items)) it.ghost = it.ghostTarget;
    if (!this.lite) this.focusAlpha = this.focusId ? 1 : 0;
  }

  /**
   * A room next door (lite): how present it is (0..1, a cell ahead of you
   * fades in as you walk up to it), and its draw order (all of it before the
   * room you are in, which is always in front of it; farther rooms first).
   */
  setPresence(a, order = -0.5, { reveals = true } = {}) {
    this.presence = a;
    this.light.presence = a;
    for (const it of Object.values(this.items)) {
      it.mat.userData.local.uPresence.value = a;
      if (it.revealMat) it.revealMat.userData.local.uPresence.value = reveals ? 1 : a;
      if (it.reveal) it.reveal.userData.off = !reveals; // tick() leaves it hidden
      it.mesh.visible = a > 0.002;
      it.edges.visible = a > 0.002;
      // A wall's reveals belong to the wall (built, shared with the room you are in): always there.
      it.mesh.renderOrder = order;
      if (it.reveal) it.reveal.renderOrder = order;
      if (it.kind === 'floor') {
        // The floor is solid once the room is all there; translucent while it fades in.
        const t = a < 0.999;
        if (it.mat.transparent !== t) { it.mat.transparent = t; it.mat.needsUpdate = true; }
        it.mat.depthWrite = !t;
      }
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
    const fg = this.daylight.uFaceGhost.value;
    for (const it of Object.values(this.items)) {
      it.ghost += (it.ghostTarget - it.ghost) * k;
      if (Math.abs(it.ghostTarget - it.ghost) < 1e-3) it.ghost = it.ghostTarget;
      const g = it.ghost;
      it.mat.userData.local.uGhost.value = g;
      if (it.kind !== 'floor' || this.presence >= 0.999) it.mat.depthWrite = g < 0.5;
      if (it.face >= 0 && it.face < 5) fg[it.face] = g;
      // Ghosts: fine blueprint hairlines (light, so the next room reads through).
      // Built: the reveals draw the openings.
      it.edges.material.opacity = (it.kind === 'floor' ? 0 : 0.06 + 0.26 * g) * this.presence;
      it.edges.material.color.lerpColors(EDGE_BUILT, EDGE_GHOST, Math.min(1, g * 1.6));
      if (it.reveal) {
        it.revealMat.userData.local.uGhost.value = g;
        it.revealMat.depthWrite = g < 0.5;
        it.reveal.visible = g < 0.97 && !it.reveal.userData.off;
      }
    }
    if (this.lite) {
      this.light.tick(dt);
      return;
    }
    this.focusAlpha += ((this.focusId ? 1 : 0) - this.focusAlpha) * (1 - Math.exp(-dt * 7));
    const fa = this.focusAlpha > 0.004 ? this.focusAlpha : 0;
    this.focusRim.opacity(fa);
    this.focusOpen.opacity(this.focusOpenEmpty ? 0 : 0.85 * fa);
    this.dayMap += (this.dayMapTarget - this.dayMap) * (1 - Math.exp(-dt * 8));
    this.daylight.uDayMap.value = this.dayMap;
    this.daylight.uTime.value = performance.now() / 1000;
    this.light.tick(dt);
    this.diff.tick(dt, performance.now() / 1000);
  }
}
