import * as THREE from 'three';
import { apertures, faceToWorld, faceAxes, daylightUniforms, SUN_GLSL, sunDirection, SUN, MAX_OPEN } from './sunlight.js';

export { SUN, sunDirection };

/**
 * Light as the story: the sun cuts crisp beams through the dark room, the
 * way it does at Ronchamp. Each opening (wall window, door or skylight)
 * throws a volumetric shaft:
 *
 *   - Direct sun (near-white, a hint of warmth, crisp) where the sun gets
 *     through both apertures of the opening's reveal tunnel. The sun is fixed
 *     (SSW, 35 deg up) so orientation matters.
 *   - Sky light (cool, soft, faint) through every other opening.
 *
 * The shafts are exact: the sun aperture (sunlight.js) is swept along the
 * light (an affine volume), clipped analytically to the room in the shader and
 * integrated with a few jittered samples, with dust streaks and a forward-
 * scattering phase (beams glow when you look towards the sun). Sunlit dust
 * motes drift through the room and only show inside the beams. The sun patches
 * on the surfaces are drawn by the surface shader; a new opening "pours" its
 * light in (shaft and patch grow together, via uOpInfo.y).
 *
 * World frame: x east, y up, z south (see generate/model.js).
 */

const SKY_TILT = 38; // deg below horizontal for sky light
const GROW = 1.1;    // s for a new opening's light to reach the floor
const MOTES = 900;

const SUNLIGHT = new THREE.Color(1.0, 0.965, 0.915); // display space, near-white
const SKYLIGHT = new THREE.Color(0.78, 0.86, 1.0);

const COMMON = /* glsl */ `
  uniform vec3 uP; uniform vec3 uU; uniform vec3 uV; uniform vec3 uN; uniform vec3 uD;
  uniform vec4 uRect;   // w, h, reach along the light, penumbra per metre
  uniform vec4 uRoom;   // x0, x1, z0, z1
  uniform float uH;
  // Point -> shaft coordinates (a, b across the aperture, l along the light).
  vec3 shaftCoords(vec3 p) {
    float l = dot(p - uP, uN) / dot(uD, uN);
    vec3 q = p - uD * l - uP;
    return vec3(dot(q, uU), dot(q, uV), l);
  }
`;

const SHAFT_FRAG = /* glsl */ `
  ${COMMON}
  uniform vec3 uColor; uniform float uDensity; uniform float uFade; uniform float uTime; uniform float uDust; uniform int uSteps;
  varying vec3 vW;
  #ifdef NEIGHBOUR
  // A room next door, seen from the room you are in: the volume's front faces
  // are depth-tested against everything in between, and the light only shows
  // where your line of sight enters the room through an opening or an unbuilt
  // face (never through its solid walls).
  uniform int uOpCount; uniform vec4 uOpInfo[${MAX_OPEN}]; uniform vec4 uOpIn[${MAX_OPEN}]; uniform float uFaceGhost[5];
  bool seenInto(vec3 C, vec3 R) {
    float te = -1e9; int f = -1;
    if (abs(R.x) > 1e-6) { float t = ((R.x > 0.0 ? uRoom.x : uRoom.y) - C.x) / R.x; if (t > te) { te = t; f = R.x > 0.0 ? 3 : 1; } }
    if (abs(R.z) > 1e-6) { float t = ((R.z > 0.0 ? uRoom.z : uRoom.w) - C.z) / R.z; if (t > te) { te = t; f = R.z > 0.0 ? 0 : 2; } }
    if (abs(R.y) > 1e-6) { float t = ((R.y > 0.0 ? 0.0 : uH) - C.y) / R.y; if (t > te) { te = t; f = R.y > 0.0 ? 5 : 4; } }
    if (te <= 0.0) return true; // inside
    if (f == 5) return false;   // from below the floor
    if (uFaceGhost[f] > 0.5) return true;
    vec3 q = C + R * te;
    vec2 c = f == 4 ? q.xz : (f == 1 || f == 3) ? q.zy : q.xy;
    for (int i = 0; i < ${MAX_OPEN}; i++) {
      if (i >= uOpCount) break;
      if (int(uOpInfo[i].x + 0.5) != f) continue;
      vec4 r = uOpIn[i];
      if (c.x > r.x && c.x < r.y && c.y > r.z && c.y < r.w) return true;
    }
    return false;
  }
  #endif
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
  // Clip t so that f(t) = f0 + f1 t stays inside [lo, hi].
  void slab(float f0, float f1, float lo, float hi, inout float t0, inout float t1) {
    if (abs(f1) < 1e-6) { if (f0 < lo || f0 > hi) { t0 = 1.0; t1 = 0.0; } return; }
    float a = (lo - f0) / f1, b = (hi - f0) / f1;
    t0 = max(t0, min(a, b)); t1 = min(t1, max(a, b));
  }
  void main() {
    vec3 C = cameraPosition;
    vec3 R = vW - C;
    #ifdef NEIGHBOUR
    R = normalize(R) * 80.0; // vW is on a front face: march on through the room
    if (!seenInto(C, R)) discard;
    #endif
    float t0 = 0.0, t1 = 1.0;
    vec3 c0 = shaftCoords(C), c1 = shaftCoords(C + R) - c0;
    slab(c0.x, c1.x, 0.0, uRect.x, t0, t1);
    slab(c0.y, c1.y, 0.0, uRect.y, t0, t1);
    slab(c0.z, c1.z, 0.0, uRect.z, t0, t1);
    slab(C.y, R.y, 0.0, uH, t0, t1);
    slab(C.x, R.x, uRoom.x, uRoom.y, t0, t1);
    slab(C.z, R.z, uRoom.z, uRoom.w, t0, t1);
    if (t1 <= t0) discard;
    float len = (t1 - t0) * length(R);
    float jit = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
    float acc = 0.0;
    float N = float(uSteps);
    for (int i = 0; i < 8; i++) {
      if (i >= uSteps) break;
      float t = mix(t0, t1, (float(i) + jit) / N);
      vec3 c = c0 + c1 * t;
      float e = min(min(c.x, uRect.x - c.x), min(c.y, uRect.y - c.y));
      float pen = 0.004 + uRect.w * c.z;
      float s = smoothstep(-pen, pen, e);
      float start = smoothstep(0.0, 0.2, c.z);
      float tip = 1.0 - smoothstep(uRect.z - 0.5, uRect.z, c.z);
      // Dust: fine streaks along the beam, drifting slowly.
      float dust = uDust > 0.0 ? 1.0 + uDust * (vnoise(c.xy * 13.0 + vec2(0.0, uTime * 0.04)) - 0.5) * 1.5 : 1.0;
      acc += s * start * tip * dust;
    }
    acc *= len / N;
    // Forward scattering: beams glow when you look towards the light.
    float phase = 0.75 + 1.4 * pow(max(dot(normalize(R), -uD), 0.0), 5.0);
    float a = (1.0 - exp(-acc * uDensity)) * uFade * phase;
    if (a < 0.002) discard;
    gl_FragColor = vec4(uColor * a, 1.0);
  }
`;

const VERT = /* glsl */ `
  varying vec3 vW;
  void main() {
    vec4 w = modelMatrix * vec4(position, 1.0);
    vW = w.xyz;
    gl_Position = projectionMatrix * viewMatrix * w;
  }
`;

const MOTE_VERT = /* glsl */ `
  ${SUN_GLSL}
  attribute vec4 aSeed;
  uniform float uPx;
  varying float vA;
  void main() {
    vec3 size = vec3(uBox.y - uBox.x, uH, uBox.w - uBox.z);
    vec3 drift = vec3(0.004, -0.0022, 0.003) * (0.4 + aSeed.w) * uTime
      + 0.015 * vec3(sin(uTime * 0.31 + aSeed.x * 40.0), sin(uTime * 0.23 + aSeed.y * 40.0), sin(uTime * 0.27 + aSeed.z * 40.0));
    vec3 p = vec3(uBox.x, 0.0, uBox.z) + fract(position + drift / max(size, vec3(1.0))) * size;
    float lit = sunAt(p, 0.0);
    vec4 mv = viewMatrix * vec4(p, 1.0);
    gl_Position = projectionMatrix * mv;
    float dist = -mv.z;
    float tw = 0.45 + 0.55 * sin(uTime * (0.7 + aSeed.w * 1.6) + aSeed.x * 50.0);
    float phase = 0.7 + 1.6 * pow(max(dot(normalize(p - cameraPosition), uSunDir), 0.0), 6.0);
    vA = lit * max(tw, 0.0) * phase * smoothstep(0.25, 0.9, dist) * (1.0 - smoothstep(5.0, 10.0, dist));
    gl_PointSize = vA > 0.004 ? clamp(uPx * 4.2 / dist, 1.3, 5.0) : 0.0;
  }
`;

const MOTE_FRAG = /* glsl */ `
  varying float vA;
  void main() {
    float r = length(gl_PointCoord - 0.5);
    float a = vA * (1.0 - smoothstep(0.15, 0.5, r));
    if (a < 0.004) discard;
    gl_FragColor = vec4(vec3(1.0, 0.97, 0.93) * min(a, 1.0), 1.0);
  }
`;

// Screen blending: light adds to the dark room without clipping the bright outside.
const SCREEN = {
  transparent: true, depthWrite: false,
  blending: THREE.CustomBlending, blendEquation: THREE.AddEquation,
  blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcColorFactor,
};

function uniforms() {
  return {
    uP: { value: new THREE.Vector3() }, uU: { value: new THREE.Vector3() }, uV: { value: new THREE.Vector3() },
    uN: { value: new THREE.Vector3() }, uD: { value: new THREE.Vector3() },
    uRect: { value: new THREE.Vector4() }, uRoom: { value: new THREE.Vector4() },
    uH: { value: 3 }, uColor: { value: new THREE.Color() },
    uDensity: { value: 1 }, uFade: { value: 0 }, uDust: { value: 0 }, uSteps: { value: 7 },
    uTime: daylightUniforms.uTime,
  };
}

/** Is p inside a light volume (the aperture P + a A + b B swept along D for L), with a margin? */
function insideBox({ P, A, B, N, D, w, h, L }, p, m = 0.08) {
  const dx = p.x - P.x, dy = p.y - P.y, dz = p.z - P.z;
  const l = (dx * N.x + dy * N.y + dz * N.z) / (D.x * N.x + D.y * N.y + D.z * N.z);
  const qx = dx - D.x * l, qy = dy - D.y * l, qz = dz - D.z * l;
  const a = qx * A.x + qy * A.y + qz * A.z, b = qx * B.x + qy * B.y + qz * B.z;
  return l > -m && l < L + m && a > -m && a < w + m && b > -m && b < h + m;
}

const BOX = [0, 2, 1, 0, 3, 2, 4, 5, 6, 4, 6, 7, 0, 1, 5, 0, 5, 4, 1, 2, 6, 1, 6, 5, 2, 3, 7, 2, 7, 6, 3, 0, 4, 3, 4, 7];
const BOX_FLIP = BOX.map((_, i) => BOX[i - (i % 3) + (2 - (i % 3))]);

export class LightShafts {
  /**
   *   daylight   the room's daylight uniforms (sunlight.js)
   *   neighbour  a room next door (worldLight.js): its light is always fully
   *              there, follows the light toggle of the room you are in, and
   *              is hidden by whatever stands between you and it
   */
  constructor(parent, { daylight = daylightUniforms, neighbour = false } = {}) {
    this.group = new THREE.Group();
    this.group.name = 'light-shafts';
    parent.add(this.group);
    this.daylight = daylight;
    this.neighbour = neighbour;
    this.enabled = true;
    this.fade = 1;
    this.presence = 1; // a room next door still fading in
    this.slots = [];
    this.seen = new Map(); // opening signature -> grow 0..1 (so known openings don't re-grow)
    for (let i = 0; i < MAX_OPEN; i++) {
      const u = uniforms();
      if (neighbour) Object.assign(u, { uOpCount: daylight.uOpCount, uOpInfo: daylight.uOpInfo, uOpIn: daylight.uOpIn, uFaceGhost: daylight.uFaceGhost });
      const shaft = new THREE.Mesh(new THREE.BufferGeometry(), new THREE.ShaderMaterial({
        uniforms: u, vertexShader: VERT, fragmentShader: SHAFT_FRAG,
        ...SCREEN,
        ...(neighbour ? { depthTest: true, side: THREE.FrontSide, defines: { NEIGHBOUR: '' } } : { depthTest: false, side: THREE.BackSide }),
      }));
      shaft.renderOrder = 6;
      shaft.frustumCulled = false;
      shaft.visible = false;
      this.group.add(shaft);
      this.slots.push({ shaft, u, sig: '', grow: 0, L: 0 });
    }
    this.travel = sunDirection();

    // Dust motes, visible only where the sun is (same exact test as the patches).
    const pos = new Float32Array(MOTES * 3), seed = new Float32Array(MOTES * 4);
    for (let i = 0; i < MOTES * 3; i++) pos[i] = Math.random();
    for (let i = 0; i < MOTES * 4; i++) seed[i] = Math.random();
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    g.setAttribute('aSeed', new THREE.BufferAttribute(seed, 4));
    const mu = { ...daylight, uPx: { value: 1 } };
    this.motes = new THREE.Points(g, new THREE.ShaderMaterial({
      uniforms: mu, vertexShader: MOTE_VERT, fragmentShader: MOTE_FRAG, ...SCREEN,
    }));
    this.motes.frustumCulled = false;
    this.motes.renderOrder = 7;
    this.motes.onBeforeRender = (renderer) => { mu.uPx.value = renderer.getPixelRatio(); };
    this.group.add(this.motes);
  }

  /** steady: openings new to the shafts don't re-grow (the room is morphing; light just follows). */
  update(state, aps = apertures(state), steady = false) {
    const { x0, x1, z0, z1 } = state.bounds;
    const H = state.height;
    const next = new Map();
    const reach = this.daylight.uOpInfo.value;
    if (this.neighbour) steady = true; // a room next door shows its light as it is
    this.slots.forEach((s, i) => {
      const ap = aps[i];
      s.active = !!ap;
      s.shaft.visible = s.active && this.fade > 0.01;
      if (!ap) { s.sig = ''; return; }
      const f = ap.face;
      const ax = faceAxes(f);
      const N = ax.out.clone().negate(); // inward
      const direct = !!ap.sun;
      const r = direct ? ap.sun : ap.inner;
      let D;
      if (direct) D = sunDirection(this.travel).clone(); // (the sun may have moved: setSun)
      else if (f === 4) D = new THREE.Vector3(0, -1, 0);
      else {
        const t = THREE.MathUtils.degToRad(SKY_TILT);
        D = N.clone().multiplyScalar(Math.cos(t)).add(new THREE.Vector3(0, -Math.sin(t), 0)).normalize();
      }
      const w = r[1] - r[0], h = r[3] - r[2];
      const top = f === 4 ? H : r[3];
      const L = top / Math.max(0.05, -D.y) + 0.3; // until the top edge reaches the floor
      const grow = this.seen.get(ap.sig) ?? (steady ? 1 : 0);
      next.set(ap.sig, grow);
      s.sig = ap.sig;
      s.grow = grow;
      s.L = L;
      s.direct = direct;
      s.index = i;
      const e = 1 - (1 - grow) ** 3;
      const u = s.u;
      const P = faceToWorld(state, f, r[0], r[2], 0);
      s.box = { P, A: ax.a, B: ax.b, N, D, w, h, L };
      u.uP.value.copy(P);
      u.uU.value.copy(ax.a);
      u.uV.value.copy(ax.b);
      u.uN.value.copy(N);
      u.uD.value.copy(D);
      u.uRect.value.set(w, h, L * e, direct ? 0.0047 : 0.12);
      u.uRoom.value.set(x0, x1, z0, z1);
      u.uH.value = H;
      u.uColor.value.copy(direct ? SUNLIGHT : SKYLIGHT);
      u.uDensity.value = direct ? 0.62 : 0.1;
      u.uDust.value = direct ? 1 : 0;
      u.uSteps.value = direct ? 7 : 4;
      if (i < reach.length) reach[i].y = grow < 1 ? L * e : 1e4;

      // Volume: the aperture swept along D to its full reach (clipped in the shader).
      const c = [[0, 0], [w, 0], [w, h], [0, h]].map(([a, b]) => P.clone().addScaledVector(ax.a, a).addScaledVector(ax.b, b));
      const far = c.map((p) => p.clone().addScaledVector(D, L));
      const g = s.shaft.geometry;
      g.setAttribute('position', new THREE.Float32BufferAttribute([...c, ...far].flatMap((p) => p.toArray()), 3));
      // Keep the winding outward whatever the face's handedness (BackSide = the far walls of the volume).
      const flip = ax.a.clone().cross(ax.b).dot(N) < 0;
      g.setIndex(flip ? BOX_FLIP : BOX);
    });
    this.seen = next;
  }

  tick(dt) {
    const k = dt / GROW;
    if (this.neighbour) this.fade = this.daylight.uSunAmt.value; // the room you are in sets it
    else {
      this.fade += ((this.enabled ? 1 : 0) - this.fade) * (1 - Math.exp(-dt * 6));
      if (Math.abs((this.enabled ? 1 : 0) - this.fade) < 1e-3) this.fade = this.enabled ? 1 : 0;
      this.daylight.uSunAmt.value = this.fade;
    }
    const reach = this.daylight.uOpInfo.value;
    for (const s of this.slots) {
      if (!s.sig) continue;
      // A room next door: its light's volume may reach out through an unbuilt wall to
      // where you stand. From inside it, draw its far side instead (no depth test: it is
      // checked against the room's faces in the shader).
      if (this.neighbour && this.eye && s.box) {
        const inside = insideBox(s.box, this.eye);
        const m = s.shaft.material;
        if (m.userData.inside !== inside) {
          m.userData.inside = inside;
          m.side = inside ? THREE.BackSide : THREE.FrontSide;
          m.depthTest = !inside;
        }
      }
      if (s.grow < 1) {
        s.grow = Math.min(1, s.grow + k);
        this.seen.set(s.sig, s.grow);
        // Ease-out: light "pours in" fast, then settles.
        const e = 1 - (1 - s.grow) ** 3;
        s.u.uRect.value.z = s.L * e;
        if (s.index < reach.length) reach[s.index].y = s.grow < 1 ? s.L * e : 1e4;
      }
      s.u.uFade.value = this.fade * this.presence;
      s.shaft.visible = s.active && this.fade * this.presence > 0.01;
    }
    this.motes.visible = this.fade * this.presence > 0.01;
  }
}
