import * as THREE from 'three';
import { WALLS, WORK_PLANE, WALL_T } from './generate/model.js';
import { openingsIn, inSharedSpan } from './generate/world.js';
import { TAU } from './generate/metrics.js';

/**
 * Daylight through the room's openings, shared by every surface, the light
 * shafts and the dust: one list of apertures (wall windows / doors and ceiling
 * skylights) and the GLSL that answers "is this point in the sun?".
 *
 * The room is a convex box, so the ray from an interior point towards the sun
 * leaves it through exactly one face. The point is sunlit iff that ray passes
 * through an opening of that face, i.e. through its inner AND its outer
 * aperture (walls are WALL_T thick, the reveals splay wider inside). Both tests
 * collapse to one rectangle on the inner plane (uOpSun, computed here in JS),
 * so the sun patches on the floor, walls and reveals are exact, with the sun's
 * real penumbra (0.53 deg), for one rectangle test per opening.
 *
 * Faces: 0 north (z = z0), 1 east (x = x1), 2 south (z = z1), 3 west (x = x0),
 * 4 ceiling (y = H). Face coordinates (a, b): north / south (x, y),
 * east / west (z, y), ceiling (x, z). World frame: x east, y up, z south.
 */

export const SUN = { azimuth: 200, elevation: 35 }; // deg, azimuth clockwise from north

/**
 * Times of day to look at the room in (the Sun row of the Openings tray):
 * the sun's real position at about 40 deg north at the equinox, with north
 * where the walls' names say. Afternoon is the sun the project always had.
 * Only the direct sun moves: the daylight numbers (metrics.js) are for an
 * overcast sky, which looks the same from every side.
 */
export const SUN_TIMES = {
  morning: { label: 'Morning', title: 'Morning sun, low from the east-southeast (9:00)', azimuth: 123, elevation: 33 },
  afternoon: { label: 'Afternoon', title: 'Afternoon sun from the south-southwest (13:30)', azimuth: 200, elevation: 35 },
  evening: { label: 'Evening', title: 'Evening sun, low from the west (16:30)', azimuth: 255, elevation: 16 },
};

/** Direction the sunlight travels (from the sun into the room). */
export function sunDirection(out = new THREE.Vector3()) {
  const az = THREE.MathUtils.degToRad(SUN.azimuth), el = THREE.MathUtils.degToRad(SUN.elevation);
  // Towards the sun: east = +x, north = -z. Light travels the other way.
  return out.set(Math.sin(az) * Math.cos(el), Math.sin(el), -Math.cos(az) * Math.cos(el)).negate();
}
const TO_SUN = sunDirection().negate();
const sunListeners = new Set();

/** Call `fn` whenever the sun moves (setSun). */
export const onSun = (fn) => sunListeners.add(fn);

/**
 * Move the sun ({ azimuth, elevation } in deg). Everything that draws with
 * it follows: the shared uniforms here, and every listener (onSun), which
 * rebuilds what it worked out from the old direction (sun apertures, the
 * massing's shading, the systems' blades and shadows).
 */
export function setSun({ azimuth, elevation }) {
  if (SUN.azimuth === azimuth && SUN.elevation === elevation) return;
  SUN.azimuth = azimuth;
  SUN.elevation = elevation;
  sunDirection(TO_SUN).negate();
  daylightUniforms.uSunDir.value.copy(TO_SUN);
  for (const fn of sunListeners) fn();
}

export const MAX_OPEN = 16;
export { WALL_T }; // m, wall thickness (the inner face stays on the room bounds; model.js)
export const ROOF_T = 0.3; // m, skylight upstand
const SPLAY = 0.09;        // m per side, reveals narrow towards the outside (Ronchamp)
const NONE = [1e3, -1e3, 1e3, -1e3]; // an empty rectangle

export const FACE_IDS = [...WALLS, 'ceiling'];
const OUT = [[0, 0, -1], [1, 0, 0], [0, 0, 1], [-1, 0, 0], [0, 1, 0]]; // outward normals
const AX_A = [[1, 0, 0], [0, 0, 1], [1, 0, 0], [0, 0, 1], [1, 0, 0]];
const AX_B = [[0, 1, 0], [0, 1, 0], [0, 1, 0], [0, 1, 0], [0, 0, 1]];
const dot = (a, b) => a[0] * b.x + a[1] * b.y + a[2] * b.z;

export const faceAxes = (f) => ({
  a: new THREE.Vector3(...AX_A[f]), b: new THREE.Vector3(...AX_B[f]), out: new THREE.Vector3(...OUT[f]),
});

/** Face coordinates (a, b) at depth o beyond the inner plane -> world point. */
export function faceToWorld(state, f, a, b, o = 0, out = new THREE.Vector3()) {
  const { x0, x1, z0, z1 } = state.bounds;
  switch (f) {
    case 0: return out.set(a, b, z0 - o);
    case 1: return out.set(x1 + o, b, a);
    case 2: return out.set(a, b, z1 + o);
    case 3: return out.set(x0 - o, b, a);
    default: return out.set(a, state.height + o, b);
  }
}

function aperture(f, a0, a1, b0, b1, type, straight = false, half = false) {
  const T = f === 4 ? ROOF_T : WALL_T;
  const atFloor = f !== 4 && b0 < 0.02;
  // A wall shared with a neighbouring room (world.js) has straight reveals, so
  // the hole lines up with the neighbour's side of the same wall.
  const s = straight ? 0 : type === 'door' || atFloor ? 0 : Math.min(SPLAY, 0.2 * Math.min(a1 - a0, b1 - b0));
  const inner = [a0, a1, b0, b1];
  const outer = [a0 + s, a1 - s, atFloor ? b0 : b0 + s, b1 - s];
  // Where the sun gets through both apertures, on the inner plane.
  let sun = null;
  const sn = dot(OUT[f], TO_SUN);
  if (sn > 0.02) {
    const k = T / sn, sa = dot(AX_A[f], TO_SUN) * k, sb = dot(AX_B[f], TO_SUN) * k;
    const r = [Math.max(a0, outer[0] - sa), Math.min(a1, outer[1] - sa), Math.max(b0, outer[2] - sb), Math.min(b1, outer[3] - sb)];
    if (r[1] - r[0] > 0.01 && r[3] - r[2] > 0.01) sun = r;
  }
  // depth: how deep this room draws the reveal. A wall shared with a neighbour
  // is drawn half by each room (they meet in the middle of the wall), so no
  // face is ever drawn twice and nothing changes when you switch rooms.
  return { face: f, type, inner, outer, sun, T, depth: half ? T / 2 : T, sig: `${f}:${inner.map((v) => v.toFixed(2)).join(',')}` };
}

/** Every opening of the room (walls first, in WALLS order, then skylights). */
export function apertures(state) {
  const list = [];
  WALLS.forEach((id, f) => {
    const straight = !!state.env?.shared?.[id];
    for (const o of openingsIn(state, id)) {
      const a0 = Math.min(o.a0, o.a1), a1 = Math.max(o.a0, o.a1);
      list.push(aperture(f, a0, a1, o.v0, o.v1, o.type, straight, inSharedSpan(state, id, (a0 + a1) / 2)));
    }
  });
  const { x0, x1, z0, z1 } = state.bounds;
  for (const o of state.ceiling?.openings ?? []) {
    const a0 = Math.max(x0, Math.min(o.x0, o.x1)), a1 = Math.min(x1, Math.max(o.x0, o.x1));
    const b0 = Math.max(z0, Math.min(o.z0, o.z1)), b1 = Math.min(z1, Math.max(o.z0, o.z1));
    if (a1 - a0 > 0.05 && b1 - b0 > 0.05) list.push(aperture(4, a0, a1, b0, b1, 'skylight'));
  }
  return list;
}

const vecs = (n) => Array.from({ length: n }, () => new THREE.Vector4());

/** One uniform block for all surfaces, shafts and dust. */
export const daylightUniforms = {
  uOpCount: { value: 0 },
  uOpInfo: { value: vecs(MAX_OPEN) }, // face, reach along the light (m, grows in), kind (0 window, 1 door, 2 skylight), -
  uOpIn: { value: vecs(MAX_OPEN) },   // inner rectangle (a0, a1, b0, b1)
  uOpOut: { value: vecs(MAX_OPEN) },  // outer rectangle (narrower)
  uOpSun: { value: vecs(MAX_OPEN) },  // sun aperture on the inner plane (empty if no sun)
  uBox: { value: new THREE.Vector4(-3.6, 3.6, -3, 3) }, // x0, x1, z0, z1
  uH: { value: 3 },
  uThick: { value: new THREE.Vector2(WALL_T, ROOF_T) },
  uSunDir: { value: TO_SUN.clone() }, // towards the sun
  uSunAmt: { value: 1 },              // light experiment fade (key 1)
  uSunE: { value: 3.6 },              // direct sun irradiance (normal incidence)
  uSkyE: { value: 1.5 },               // outdoor sky irradiance: E = uSkyE * DF / 100
  uAmbBase: { value: 0.004 },         // the darkest the room gets
  uGhostSky: { value: 0.22 },         // how much overcast a ghost face lets in
  uBounce: { value: 0 },              // sun bounced off the room (uniform)
  uSkyL: { value: new THREE.Color(1.75, 1.8, 1.86) }, // the overcast outside, as seen through openings
  uFaceGhost: { value: [1, 1, 1, 1, 1] },
  uTau: { value: TAU },
  uIRC: { value: 0 },
  uWorkPlane: { value: WORK_PLANE },
  uDayMap: { value: 0 },
  uTime: { value: 0 },
};

/**
 * A fresh uniform block for one more room drawn with daylight (the rooms
 * next to you, worldLight.js): its own openings, box and ghost faces; the
 * sun, the sky, the light toggle and the clock are shared with the room you
 * are in, so every room is lit the same way.
 */
export function createDaylightUniforms() {
  const g = daylightUniforms;
  return {
    ...g,
    uOpCount: { value: 0 },
    uOpInfo: { value: vecs(MAX_OPEN) },
    uOpIn: { value: vecs(MAX_OPEN) },
    uOpOut: { value: vecs(MAX_OPEN) },
    uOpSun: { value: vecs(MAX_OPEN) },
    uBox: { value: g.uBox.value.clone() },
    uH: { value: g.uH.value },
    uBounce: { value: 0 },
    uFaceGhost: { value: [1, 1, 1, 1, 1] },
    uIRC: { value: 0 },
  };
}

/** Write the apertures into the uniforms (reach is animated by LightShafts). */
export function setApertures(state, aps, u = daylightUniforms) {
  const n = Math.min(aps.length, MAX_OPEN);
  u.uOpCount.value = n;
  for (let i = 0; i < n; i++) {
    const ap = aps[i];
    u.uOpInfo.value[i].set(ap.face, 1e4, ap.type === 'door' ? 1 : ap.type === 'skylight' ? 2 : 0, 0);
    u.uOpIn.value[i].fromArray(ap.inner);
    u.uOpOut.value[i].fromArray(ap.outer);
    u.uOpSun.value[i].fromArray(ap.sun ?? NONE);
  }
  const { x0, x1, z0, z1 } = state.bounds;
  u.uBox.value.set(x0, x1, z0, z1);
  u.uH.value = state.height;
  // Sun that gets in, bounced around the room (split-flux, uniform): a
  // sunny room is brighter everywhere, not only in the patches.
  let flux = 0;
  for (const ap of aps) {
    if (!ap.sun) continue;
    flux += (ap.sun[1] - ap.sun[0]) * (ap.sun[3] - ap.sun[2]) * Math.max(0, dot(OUT[ap.face], TO_SUN));
  }
  const W = x1 - x0, D = z1 - z0, H = state.height;
  const A = 2 * (W * D + W * H + D * H);
  u.uBounce.value = (0.5 * u.uSunE.value * TAU * flux * 0.45) / (A * (1 - 0.45));
}

export const SUN_GLSL = /* glsl */ `
  #define MAX_OPEN ${MAX_OPEN}
  uniform int uOpCount;
  uniform vec4 uOpInfo[MAX_OPEN];
  uniform vec4 uOpIn[MAX_OPEN];
  uniform vec4 uOpOut[MAX_OPEN];
  uniform vec4 uOpSun[MAX_OPEN];
  uniform vec4 uBox; uniform float uH; uniform vec2 uThick;
  uniform vec3 uSunDir; uniform float uSunAmt; uniform float uSunE;
  uniform float uSkyE; uniform float uAmbBase; uniform float uGhostSky; uniform float uBounce; uniform vec3 uSkyL;
  uniform float uFaceGhost[5];
  uniform float uTau; uniform float uIRC; uniform float uWorkPlane; uniform float uDayMap;
  uniform float uTime;

  vec2 faceUV(int f, vec3 q) { return f == 4 ? q.xz : (f == 1 || f == 3) ? q.zy : q.xy; }
  vec3 faceOut(int f) {
    return f == 0 ? vec3(0.0, 0.0, -1.0) : f == 1 ? vec3(1.0, 0.0, 0.0) : f == 2 ? vec3(0.0, 0.0, 1.0)
      : f == 3 ? vec3(-1.0, 0.0, 0.0) : f == 4 ? vec3(0.0, 1.0, 0.0) : vec3(0.0, -1.0, 0.0);
  }
  vec3 faceA(int f) { return (f == 1 || f == 3) ? vec3(0.0, 0.0, 1.0) : vec3(1.0, 0.0, 0.0); }
  vec3 faceB(int f) { return f == 4 ? vec3(0.0, 0.0, 1.0) : vec3(0.0, 1.0, 0.0); }
  float faceT(int f) { return f == 4 ? uThick.y : uThick.x; }
  vec3 faceToWorld(int f, vec2 c, float o) {
    if (f == 0) return vec3(c.x, c.y, uBox.z - o);
    if (f == 1) return vec3(uBox.y + o, c.y, c.x);
    if (f == 2) return vec3(c.x, c.y, uBox.w + o);
    if (f == 3) return vec3(uBox.x - o, c.y, c.x);
    return vec3(c.x, uH + o, c.y);
  }
  int opFace(int i) { return int(uOpInfo[i].x + 0.5); }

  // Distance along d from p (inside the room) to where it leaves the box; f = face (5 = floor).
  float exitBox(vec3 p, vec3 d, out int f) {
    vec3 ad = max(abs(d), vec3(1e-6));
    float tx = (d.x > 0.0 ? uBox.y - p.x : p.x - uBox.x) / ad.x;
    float ty = (d.y > 0.0 ? uH - p.y : p.y) / ad.y;
    float tz = (d.z > 0.0 ? uBox.w - p.z : p.z - uBox.z) / ad.z;
    float t = tx; f = d.x > 0.0 ? 1 : 3;
    if (tz < t) { t = tz; f = d.z > 0.0 ? 2 : 0; }
    if (ty < t) { t = ty; f = d.y > 0.0 ? 4 : 5; }
    return max(t, 0.0);
  }

  // Signed distance into a rectangle (a0, a1, b0, b1), positive inside.
  float rectIn(vec2 c, vec4 r) { return min(min(c.x - r.x, r.y - c.x), min(c.y - r.z, r.w - c.y)); }

  // Direct sun at a point inside the room (0..1), with the sun's penumbra.
  float sunAt(vec3 p, float aa) {
    int f; float t = exitBox(p, uSunDir, f);
    if (f == 5) return 0.0;
    vec2 c = faceUV(f, p + uSunDir * t);
    float sn = max(dot(uSunDir, faceOut(f)), 0.05);
    float pen = 0.0047 * (t + faceT(f) / sn) / sn + aa / sn;
    float lit = 0.0;
    for (int i = 0; i < MAX_OPEN; i++) {
      if (i >= uOpCount) break;
      if (opFace(i) != f) continue;
      float k = smoothstep(-pen, pen, rectIn(c, uOpSun[i]));
      k *= 1.0 - smoothstep(uOpInfo[i].y - 0.4, uOpInfo[i].y, t); // light still pouring in
      lit = max(lit, k);
    }
    return lit * uSunAmt;
  }

  // Direct sun on a reveal of opening k: the ray must reach its outer aperture.
  float sunReveal(vec3 p, int k, float aa) {
    int f = opFace(k);
    vec3 no = faceOut(f);
    float sn = dot(uSunDir, no);
    if (sn < 0.02) return 0.0;
    float depth = dot(p - faceToWorld(f, vec2(0.0), 0.0), no);
    float t = max(faceT(f) - depth, 0.0) / sn;
    vec2 c = faceUV(f, p + uSunDir * t);
    float pen = 0.0047 * t / sn + aa / sn;
    return smoothstep(-pen, pen, rectIn(c, uOpOut[k])) * uSunAmt * smoothstep(0.0, 1.0, uOpInfo[k].y);
  }

  // Lambert's contour integral, receiver normal n: one edge.
  float edgeN(vec3 a, vec3 b, vec3 n) {
    vec3 c = cross(a, b);
    float cn = length(c);
    if (cn < 1e-6) return 0.0;
    return dot(c, n) / cn * atan(cn, dot(a, b));
  }
  // View factor from p (normal n) to the parallelogram c0, c0 + e1, c0 + e1 + e2, c0 + e2.
  float vfQuad(vec3 p, vec3 n, vec3 c0, vec3 e1, vec3 e2) {
    vec3 v1 = c0 - p, v2 = v1 + e1, v3 = v2 + e2, v4 = v1 + e2;
    return abs(edgeN(v1, v2, n) + edgeN(v2, v3, n) + edgeN(v3, v4, n) + edgeN(v4, v1, n)) / 6.28318530718;
  }
  float vfRect(vec3 p, vec3 n, int f, vec4 r, float o) {
    vec3 A = faceA(f), B = faceB(f);
    return vfQuad(p, n, faceToWorld(f, r.xz, o), A * (r.y - r.x), B * (r.w - r.z));
  }

  // Sky seen through every opening not on the receiver's own face (convex box:
  // all others are in front of it).
  float skyView(vec3 p, vec3 n, int own) {
    float s = 0.0;
    for (int i = 0; i < MAX_OPEN; i++) {
      if (i >= uOpCount) break;
      int f = opFace(i);
      if (f == own) continue;
      s += vfRect(p, n, f, uOpIn[i], 0.0);
    }
    return s;
  }

  // Unbuilt (ghost) faces let the overcast in, weighted by how unbuilt they
  // are: a lone built wall in a ghost room is not a black hole.
  float openSky(vec3 p, vec3 n, int own) {
    float s = 0.0;
    for (int f = 0; f < 5; f++) {
      float g = uFaceGhost[f];
      if (f == own || g < 0.01) continue;
      vec4 r = f == 4 ? uBox : (f == 1 || f == 3) ? vec4(uBox.zw, 0.0, uH) : vec4(uBox.xy, 0.0, uH);
      s += g * vfRect(p, n, f, r, 0.0);
    }
    return s;
  }

  // Skylight: point -> parallel rectangle above, corner-anchored closed form.
  float cornerF(float a, float b, float c) {
    float A = a / c, B = b / c;
    float sa = sqrt(1.0 + A * A), sb = sqrt(1.0 + B * B);
    return (A / sa * atan(B / sa) + B / sb * atan(A / sb)) / 6.28318530718;
  }

  // Daylight factor (%) on the work plane at p: exactly what the engine scores.
  float daylightAt(vec3 p) {
    float s = 0.0;
    for (int i = 0; i < MAX_OPEN; i++) {
      if (i >= uOpCount) break;
      int f = opFace(i);
      vec4 r = uOpIn[i];
      if (f == 4) {
        float c = uH - p.y;
        if (c <= 1e-4) continue;
        float x0 = r.x - p.x, x1 = r.y - p.x, z0 = r.z - p.z, z1 = r.w - p.z;
        s += cornerF(x1, z1, c) - cornerF(x0, z1, c) - cornerF(x1, z0, c) + cornerF(x0, z0, c);
      } else {
        float lo = max(r.z, p.y), hi = r.w;
        if (hi <= lo) continue;
        s += vfRect(p, vec3(0.0, 1.0, 0.0), f, vec4(r.xy, lo, hi), 0.0);
      }
    }
    return 100.0 * uTau * s + uIRC;
  }

  float hash12(vec2 p) {
    vec3 p3 = fract(vec3(p.xyx) * 0.1031);
    p3 += dot(p3, p3.yzx + 33.33);
    return fract((p3.x + p3.y) * p3.z);
  }
  float vnoise(vec2 p) {
    vec2 i = floor(p), f = fract(p);
    vec2 u = f * f * (3.0 - 2.0 * f);
    return mix(mix(hash12(i), hash12(i + vec2(1.0, 0.0)), u.x), mix(hash12(i + vec2(0.0, 1.0)), hash12(i + vec2(1.0, 1.0)), u.x), u.y);
  }
`;
