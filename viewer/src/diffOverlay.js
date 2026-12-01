import * as THREE from 'three';
import { WALLS, wallFrame, openingUV, skylightsOf } from './generate/model.js';
import { matchOpenings } from './generate/tween.js';
import { LINE, LINE_GLSL, lineUniforms, bloomBlur, fatSegments, setSegments, setFatOpacity } from './ui/lines.js';

/**
 * Before / after, drawn in the room so the change is obvious at a glance:
 *
 *   - the room as it was: a dashed wireframe box (old walls, old ceiling);
 *   - floor gained (tinted) and floor lost (hatched), dimensioned on two
 *     sides (how far the wall moved, and along the wall);
 *   - ceiling raised / lowered: a vertical dimension from the old ceiling
 *     line to the new one;
 *   - new windows outlined and dimensioned on two sides (width and height);
 *     removed windows dashed;
 *   - new skylights outlined on the ceiling and dimensioned on two sides;
 *     removed ones dashed where they were.
 *
 * Dimensions are quiet: a hairline hugging the edge it measures, 45° ticks
 * at both ends, and the value (feet and inches) sitting in a break in the
 * line. No extension lines, no pills, no words: each value is one number (a
 * move or a ceiling change signed, +4'-11"; a size as it is now, 5'-11").
 * What the last step changed is drawn at full strength; everything else that
 * is dimensioned (unchanged windows, the wall a strip runs along) rests at
 * about 15% and lights up when you point at it.
 *
 * It compares whatever is on screen (search candidates, previews, the room
 * just built) against a base state. After a build it lingers a few seconds,
 * then fades, so you see what you just did.
 */

// No colour: gained = solid white (and a soft white fill), lost = dashed
// white (and a white hatch); a move's value carries its sign.
const ADD = '#ffffff';
const LOSE = '#ffffff';
const INK = '#ffffff';
const LINGER = 4.5; // s after a build
const CHANGED = 0.9, REST = 0.16; // dimension strength: just changed / everything else (pointed at: 1)
const WALL_KEYS = ['a0', 'a1', 'v0', 'v1'], SKY_KEYS = ['x0', 'x1', 'z0', 'z1'];
const EPS = 0.02;

/** A \ B for axis-aligned floor rectangles {x0, x1, z0, z1}. */
function minus(A, B) {
  const out = [];
  const ok = (r) => r.x1 - r.x0 > EPS && r.z1 - r.z0 > EPS;
  const push = (r) => ok(r) && out.push(r);
  push({ x0: A.x0, x1: Math.min(A.x1, B.x0), z0: A.z0, z1: A.z1 });
  push({ x0: Math.max(A.x0, B.x1), x1: A.x1, z0: A.z0, z1: A.z1 });
  const mx0 = Math.max(A.x0, B.x0), mx1 = Math.min(A.x1, B.x1);
  if (mx1 - mx0 > EPS) {
    push({ x0: mx0, x1: mx1, z0: A.z0, z1: Math.min(A.z1, B.z0) });
    push({ x0: mx0, x1: mx1, z0: Math.max(A.z0, B.z1), z1: A.z1 });
  }
  return out;
}

// ------------------------------------------------------------ imperial
const M_PER_IN = 0.0254;
/** 3.6 -> 11'-10"; 0.2 -> 8" (to the nearest inch). */
export function feetInches(m) {
  const total = Math.round(Math.abs(m) / M_PER_IN);
  const ft = Math.floor(total / 12), inch = total % 12;
  return ft ? `${ft}'-${inch}"` : `${inch}"`;
}
/** Signed, for changes: +6'-11", −2'-0". */
export const signedFtIn = (m) => `${m > 0 ? '+' : m < 0 ? '−' : ''}${feetInches(m)}`;

/** A dimension value's texture (cached per text); tone 'dim' is the only one. */
const textures = new Map();
export function labelTexture(text, tone = 'dim') {
  const key = `${tone}|${text}`;
  if (!textures.has(key)) textures.set(key, dimTexture(text));
  return textures.get(key);
}

/**
 * A dimension value: bare white type (no pill), held off bright surfaces by a
 * soft unoffset dark diffusion and lifted by a faint white bloom.
 * wPx / hPx: the size of the type itself in CSS px (for the break in the line).
 */
function dimTexture(text) {
  const dpr = 2, m = 10 * dpr, fs = 12 * dpr;
  const c = document.createElement('canvas');
  const g = c.getContext('2d');
  const font = `500 ${fs}px "Helvetica Neue", Helvetica, Arimo, Arial, sans-serif`;
  g.font = font;
  const tw = g.measureText(text).width;
  const w = Math.ceil(tw + 2 * m), h = Math.ceil(fs * 1.3 + 2 * m);
  c.width = w;
  c.height = h;
  const draw = () => {
    g.font = font;
    g.fillStyle = '#fff';
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.fillText(text, w / 2, h / 2 + dpr);
  };
  g.save();
  g.shadowOffsetX = g.shadowOffsetY = 0;
  g.shadowColor = 'rgba(0,0,0,0.42)';
  g.shadowBlur = 6 * dpr;
  draw();
  g.shadowColor = 'rgba(255,255,255,0.3)';
  g.shadowBlur = bloomBlur(LINE.hair, dpr);
  draw();
  g.restore();
  draw();
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.minFilter = THREE.LinearFilter;
  tex.generateMipmaps = false;
  return { tex, aspect: w / h, px: h / dpr, wPx: tw / dpr, hPx: fs / dpr };
}

/**
 * A dimension from P0 to P1 (THREE.Vector3), drawn `off` metres away along
 * the unit vector n (in the plane of the shape): the dimension line, broken
 * for `gap` metres either side of its middle when it is long enough, and 45°
 * ticks at both ends. Always 4 segments (flat positions for setSegments), so
 * a line can switch between broken and whole without reallocating. `mid` is
 * the middle of the line; `broken` says whether the value fits in the break.
 * null when the span is too short to dimension.
 */
export function dimensionSegments(P0, P1, n, off, gap = 0) {
  const d = P1.clone().sub(P0);
  if (d.length() < 0.05) return null;
  d.normalize();
  off = Math.max(0, off);
  const Q0 = P0.clone().addScaledVector(n, off), Q1 = P1.clone().addScaledVector(n, off);
  const mid = Q0.clone().add(Q1).multiplyScalar(0.5);
  const pts = [];
  const seg = (a, b) => pts.push(a.x, a.y, a.z, b.x, b.y, b.z);
  const TICK = 0.035, RUN = 0.03;
  const broken = gap > 0 && Q0.distanceTo(Q1) - 2 * gap > 0.12; // at least 6 cm of line either side
  const g = broken ? gap : 0;
  seg(Q0.clone().addScaledVector(d, -RUN), mid.clone().addScaledVector(d, -g));
  seg(mid.clone().addScaledVector(d, g), Q1.clone().addScaledVector(d, RUN));
  const t = d.clone().add(n).normalize().multiplyScalar(TICK);
  for (const Q of [Q0, Q1]) seg(Q.clone().sub(t), Q.clone().add(t));
  return { pts, mid, broken };
}

/**
 * Free wall either side of opening o (in wall frame f, among the wall's
 * openings ops): to the nearest neighbour or the wall's end. A side
 * dimension goes on the roomier side, so its value never lands on a neighbour.
 */
export function sideRoom(f, ops, o) {
  const [u0, , u1] = openingUV(f, o);
  let left = u0, right = f.length - u1;
  for (const q of ops) {
    if (q === o) continue;
    const [q0, , q1] = openingUV(f, q);
    if (q0 >= u1 - 1e-6) right = Math.min(right, q0 - u1);
    else if (q1 <= u0 + 1e-6) left = Math.min(left, u0 - q1);
  }
  return { left, right };
}

/** An opening's side: its size now (one number), and whether it changed. */
const sized = (now, was, isNew) => ({ changed: isNew || Math.abs(now - was) > EPS, text: feetInches(now) });

const _a = new THREE.Vector3(), _b = new THREE.Vector3();
/** On-screen vector (CSS px) from A to B, and its length. */
function screenVec(A, B, cam, W, H) {
  _a.copy(A).project(cam);
  _b.copy(B).project(cam);
  const x = ((_b.x - _a.x) * W) / 2, y = ((_b.y - _a.y) * H) / 2;
  return [x, y, Math.hypot(x, y)];
}
/** How far from its centre a w x h box reaches along the unit direction (ux, uy). */
const reach = (ux, uy, w, h) => Math.min(Math.abs(ux) > 1e-6 ? w / 2 / Math.abs(ux) : Infinity, Math.abs(uy) > 1e-6 ? h / 2 / Math.abs(uy) : Infinity);

/**
 * A dimension laid out for the current view: the line breaks exactly around
 * its (screen-aligned, horizontal) value. A line that runs up the screen, or
 * one too short for the break, stays whole and its value sits just beside it,
 * away from the shape (a value centred on a vertical line would overlap the
 * shape it measures).
 * tex: from labelTexture(text, 'dim'). W, H: the canvas in CSS px.
 * Returns { pts, at } (at: where the value's centre goes), or null.
 * Shared with the live dimension of an edge being dragged (edgeEdit.js).
 */
export function layoutDimension(P0, P1, n, off, tex, cam, W, H) {
  const Q0 = P0.clone().addScaledVector(n, Math.max(0, off)), Q1 = P1.clone().addScaledVector(n, Math.max(0, off));
  const [sx, sy, spx] = screenVec(Q0, Q1, cam, W, H);
  let gap = 0;
  if (spx > 1 && Number.isFinite(spx) && Math.abs(sy) < Math.abs(sx) * 1.2) gap = ((reach(sx / spx, sy / spx, tex.wPx, tex.hPx) + 5) * Q0.distanceTo(Q1)) / spx;
  const dim = dimensionSegments(P0, P1, n, off, gap);
  if (!dim) return null;
  let at = dim.mid;
  if (!dim.broken) {
    const [nx, ny, npx] = screenVec(dim.mid, _b.copy(dim.mid).addScaledVector(n, 0.1), cam, W, H);
    if (npx > 0.5 && Number.isFinite(npx)) at = dim.mid.clone().addScaledVector(n, (0.1 * (reach(nx / npx, ny / npx, tex.wPx, tex.hPx) + 4)) / npx);
  }
  return { pts: dim.pts, at };
}

const AREA_VERT = /* glsl */ `
  varying vec3 vW;
  void main() { vec4 w = modelMatrix * vec4(position, 1.0); vW = w.xyz; gl_Position = projectionMatrix * viewMatrix * w; }
`;
const AREA_FRAG = /* glsl */ `
  uniform vec3 uColor; uniform float uAlpha; uniform float uHatch; uniform float uTime;
  uniform float uLinePR;
  varying vec3 vW;
  ${LINE_GLSL}
  void main() {
    float a = 0.16;
    if (uHatch > 0.5) {
      // hairline hatch at its true screen width
      float d = (vW.x + vW.z) / 0.18;
      float l = abs(fract(d) - 0.5) / max(length(vec2(dFdx(d), dFdy(d))), 1e-6);
      a = 0.05 + 0.32 * lineCore(l, LINE_HAIR);
    } else {
      // A slow shimmer so the new floor reads as "just added".
      a += 0.05 * sin(uTime * 2.4 - (vW.x + vW.z) * 1.3);
    }
    gl_FragColor = vec4(uColor, a * uAlpha);
  }
`;

export class DiffOverlay {
  constructor(parent) {
    this.group = new THREE.Group();
    this.group.name = 'diff';
    parent.add(this.group);
    this.base = null;
    this.linger = 0; // > 0: counting down after a build
    this.alpha = 0;
    this.target = 0;
    this.time = 0;
    this.parts = [];
    this.dims = [];     // the dimensions, laid out again each frame for the view
    this.pointer = null; // where the pointer meets the room (main.js); lights up nearby dimensions
    this.cam = null;    // the camera and canvas size, from the last render
    this.view = [1, 1];
    this.key = '';
  }

  /** Start comparing against this state (the room before the search). */
  setBase(state) {
    this.base = state;
    this.linger = 0;
    this.target = 1;
  }

  /** The search is over: keep showing the last change for a moment, then fade. */
  release() {
    if (!this.base) return;
    this.linger = LINGER;
  }

  clear() {
    this.base = null;
    this.target = 0;
    this.#dispose();
    this.key = '';
  }

  update(state) {
    if (!this.base) {
      if (this.parts.length) this.#dispose();
      return;
    }
    const key = sig(state);
    if (key === this.key) return;
    this.key = key;
    this.#dispose();
    this.#build(this.base, state);
  }

  tick(dt, time) {
    this.time = time;
    if (this.linger > 0) {
      this.linger -= dt;
      if (this.linger <= 1) this.target = 0;
      if (this.linger <= 0) this.clear();
    }
    this.alpha += (this.target - this.alpha) * (1 - Math.exp(-dt * 6));
    for (const p of this.parts) p.setAlpha?.(this.alpha, time);
    // Dimensions: just changed = strong, the rest = resting, pointed at = full.
    const k = 1 - Math.exp(-dt * 8);
    for (const r of this.dims) {
      const on = this.pointer && r.zone.containsPoint(this.pointer);
      r.a += ((on ? 1 : r.changed ? CHANGED : REST) - r.a) * k;
      const o = r.a * this.alpha;
      setFatOpacity(r.line, o);
      r.sprite.material.opacity = o;
      if (o > 0.005) this.#layout(r);
    }
  }

  #layout(r) {
    if (!this.cam) return;
    const L = layoutDimension(r.P0, r.P1, r.n, r.off, r.tex, this.cam, this.view[0], this.view[1]);
    if (!L) return;
    setSegments(r.line, L.pts);
    r.sprite.position.copy(L.at);
  }

  // ------------------------------------------------------------ building
  #build(A, B) {
    // Hairlines at a true 1 CSS px (fat lines: a WebGL line is 1 buffer px,
    // which drifts with the adaptive resolution), no bloom: secondary marks.
    const ink = (pts, color, opacity, dashed) => {
      const l = fatSegments(pts.length / 6, LINE.hair, { opacity: 0, dashed, dashSize: 0.14, gapSize: 0.09, depthTest: false, bloom: false, renderOrder: 7 });
      setSegments(l, pts);
      this.group.add(l);
      this.parts.push({ obj: l, setAlpha: (a) => setFatOpacity(l, opacity * a) });
    };
    const area = (r, color, hatch) => {
      const mat = new THREE.ShaderMaterial({
        uniforms: { uColor: { value: new THREE.Color().setStyle(color, THREE.LinearSRGBColorSpace) }, uAlpha: { value: 0 }, uHatch: { value: hatch ? 1 : 0 }, uTime: { value: 0 }, uLinePR: lineUniforms.uLinePR },
        vertexShader: AREA_VERT, fragmentShader: AREA_FRAG, transparent: true, depthWrite: false,
        polygonOffset: true, polygonOffsetFactor: -3, polygonOffsetUnits: -3,
      });
      const m = new THREE.Mesh(new THREE.PlaneGeometry(r.x1 - r.x0, r.z1 - r.z0).rotateX(-Math.PI / 2), mat);
      m.position.set((r.x0 + r.x1) / 2, 0.003, (r.z0 + r.z1) / 2);
      m.renderOrder = 3;
      this.group.add(m);
      this.parts.push({ obj: m, setAlpha: (a, t) => { mat.uniforms.uAlpha.value = a; mat.uniforms.uTime.value = t; } });
    };
    /**
     * A dimension from P0 to P1 (THREE.Vector3), `off` metres out along the
     * unit vector n: see layoutDimension. `changed`: drawn strong (else it
     * rests faint); `zone`: a Box3 where pointing lights it up (default:
     * around the dimension itself).
     */
    const dimension = (P0, P1, n, off, text, { changed = true, zone = null } = {}) => {
      if (!dimensionSegments(P0, P1, n, off)) return;
      const tex = labelTexture(text, 'dim');
      const line = fatSegments(4, LINE.hair, { opacity: 0, depthTest: false, bloom: false, renderOrder: 7 });
      const mat = new THREE.SpriteMaterial({ map: tex.tex, sizeAttenuation: false, depthTest: false, depthWrite: false, transparent: true, opacity: 0 });
      const sprite = new THREE.Sprite(mat);
      sprite.center.set(0.5, 0.5);
      sprite.renderOrder = 30;
      sprite.onBeforeRender = (renderer, scene, cam) => {
        const el = renderer.domElement, px = el.clientHeight || window.innerHeight;
        this.cam = cam;
        this.view = [el.clientWidth || window.innerWidth, px];
        const h = (tex.px * 2 * Math.tan(THREE.MathUtils.degToRad(cam.fov) / 2)) / px;
        sprite.scale.set(h * tex.aspect, h, 1);
        sprite.updateMatrixWorld();
      };
      const r = {
        P0, P1, n, off, tex, line, sprite, changed, a: 0,
        zone: zone ?? new THREE.Box3().setFromPoints([P0, P1, P0.clone().addScaledVector(n, off)]).expandByScalar(0.35),
      };
      setSegments(line, dimensionSegments(P0, P1, n, off).pts);
      sprite.position.copy(P0).add(P1).multiplyScalar(0.5);
      this.#layout(r);
      this.group.add(line, sprite);
      this.parts.push({ obj: line }, { obj: sprite });
      this.dims.push(r);
    };
    const V3 = (x, y, z) => new THREE.Vector3(x, y, z);
    const zoneOf = (pts, pad = 0.3) => {
      const b = new THREE.Box3();
      for (let i = 0; i < pts.length; i += 3) b.expandByPoint(_a.set(pts[i], pts[i + 1], pts[i + 2]));
      return b.expandByScalar(pad);
    };

    // 1. The room as it was: a dashed box.
    const { x0, x1, z0, z1 } = A.bounds;
    const H = A.height;
    const box = [];
    const C = [[x0, z0], [x1, z0], [x1, z1], [x0, z1]];
    for (let i = 0; i < 4; i++) {
      const [ax, az] = C[i], [bx, bz] = C[(i + 1) % 4];
      box.push(ax, 0.006, az, bx, 0.006, bz, ax, H, az, bx, H, bz, ax, 0, az, ax, H, az);
    }
    const moved = ['x0', 'x1', 'z0', 'z1'].some((k) => Math.abs(A.bounds[k] - B.bounds[k]) > EPS) || Math.abs(A.height - B.height) > EPS;
    if (moved) ink(box, INK, 0.6, true);

    // 2. Floor gained / lost, labelled once per change.
    const gained = minus(B.bounds, A.bounds), lost = minus(A.bounds, B.bounds);
    // Two sides of each strip: across it (how far the wall moved, signed) and
    // along it (the wall's length), both drawn towards the room centre so they
    // never sit outside the walls.
    const strip = (r, sign) => {
      const y = 0.012, w = r.x1 - r.x0, d = r.z1 - r.z0;
      const cx = (r.x0 + r.x1) / 2, cz = (r.z0 + r.z1) / 2;
      const sx = Math.sign((B.bounds.x0 + B.bounds.x1) / 2 - cx) || 1;
      const sz = Math.sign((B.bounds.z0 + B.bounds.z1) / 2 - cz) || 1;
      const ex = sx > 0 ? r.x0 : r.x1, ez = sz > 0 ? r.z0 : r.z1;
      const across = V3(ex, y, r.z0), acrossEnd = V3(ex, y, r.z1);
      const along = V3(r.x0, y, ez), alongEnd = V3(r.x1, y, ez);
      // The move is the change; the length along the wall rests.
      const zone = new THREE.Box3(V3(r.x0, 0, r.z0), V3(r.x1, 0.3, r.z1)).expandByScalar(0.3);
      if (w >= d) {
        // Thin in z: the wall moved along z.
        dimension(across, acrossEnd, V3(sx, 0, 0), 0.12, signedFtIn(sign * d), { zone });
        dimension(along, alongEnd, V3(0, 0, sz), Math.min(0.12, d * 0.5), feetInches(w), { changed: false, zone });
      } else {
        dimension(along, alongEnd, V3(0, 0, sz), 0.12, signedFtIn(sign * w), { zone });
        dimension(across, acrossEnd, V3(sx, 0, 0), Math.min(0.12, w * 0.5), feetInches(d), { changed: false, zone });
      }
    };
    for (const r of gained) { area(r, ADD, false); strip(r, 1); }
    for (const r of lost) { area(r, LOSE, true); strip(r, -1); }

    // 3. Ceiling.
    const dh = B.height - A.height;
    if (Math.abs(dh) > EPS) {
      const b = B.bounds;
      // A vertical dimension from the old ceiling line to the new one, on the far wall.
      const mx = Math.max(b.x0 + 0.5, Math.min(b.x1 - 0.5, (x0 + x1) / 2));
      dimension(V3(mx, A.height, b.z0 + 0.02), V3(mx, B.height, b.z0 + 0.02), V3(1, 0, 0), 0, signedFtIn(dh));
      // Old ceiling line on all four current walls.
      ink([b.x0, H, b.z0, b.x1, H, b.z0, b.x1, H, b.z0, b.x1, H, b.z1, b.x1, H, b.z1, b.x0, H, b.z1, b.x0, H, b.z1, b.x0, H, b.z0], dh > 0 ? ADD : LOSE, 0.8, true);
    }

    // 4. Windows: new ones outlined with their size, removed ones dashed.
    for (const id of WALLS) {
      const fa = wallFrame(A, id), fb = wallFrame(B, id);
      const same = (o, p) => o.type === p.type && Math.abs(o.a0 - p.a0) < EPS && Math.abs(o.a1 - p.a1) < EPS && Math.abs(o.v0 - p.v0) < EPS && Math.abs(o.v1 - p.v1) < EPS;
      const oldOps = A.walls[id].openings, newOps = B.walls[id].openings;
      const rect = (f, o, inset) => {
        const [u0, v0, u1, v1] = openingUV(f, o);
        const O = new THREE.Vector3(...f.origin).addScaledVector(new THREE.Vector3(...f.normal), inset);
        const U = new THREE.Vector3(...f.u);
        const P = (u, v) => O.clone().addScaledVector(U, u).setY(v).toArray();
        return {
          pts: [...P(u0, v0), ...P(u1, v0), ...P(u1, v0), ...P(u1, v1), ...P(u1, v1), ...P(u0, v1), ...P(u0, v1), ...P(u0, v0)],
          at: (u, v) => O.clone().addScaledVector(U, u).setY(v),
          U, u0, v0, u1, v1, len: f.length,
          w: u1 - u0, h: v1 - v0,
        };
      };
      const tiny = (o) => o.a1 - o.a0 < 0.01 || o.v1 - o.v0 < 0.01; // matchOpenings' stand-in for "none"
      for (const [p, o] of matchOpenings(oldOps, newOps, WALL_KEYS)) {
        if (tiny(o)) { ink(rect(fa, p, 0.012).pts, LOSE, 0.7, true); continue; } // removed
        const isNew = tiny(p), unchanged = !isNew && same(o, p);
        const r = rect(fb, o, 0.012);
        if (!unchanged) ink(r.pts, ADD, 0.95, false);
        // Width below the sill (above the head for a low sill or a doorway),
        // height on whichever side has more wall; a side is "changed" when
        // its size changed (or the opening is new); the value is its size now.
        const W = sized(o.a1 - o.a0, p.a1 - p.a0, isNew), Hh = sized(o.v1 - o.v0, p.v1 - p.v0, isNew);
        const zone = zoneOf(r.pts);
        const OFF = 0.1, up = V3(0, 1, 0);
        const below = r.v0 >= OFF + 0.1;
        const wy = below ? r.v0 : r.v1;
        dimension(r.at(r.u0, wy), r.at(r.u1, wy), up.clone().multiplyScalar(below ? -1 : 1),
          Math.min(OFF, below ? r.v0 - 0.05 : B.height - r.v1 - 0.05), W.text, { changed: W.changed, zone });
        const room = sideRoom(fb, newOps, o), right = room.right >= room.left;
        const hu = right ? r.u1 : r.u0;
        dimension(r.at(hu, r.v0), r.at(hu, r.v1), r.U.clone().multiplyScalar(right ? 1 : -1),
          Math.min(OFF, (right ? room.right : room.left) - 0.05), Hh.text, { changed: Hh.changed, zone });
      }
    }

    // 5. Skylights: new ones outlined just under the ceiling with their size,
    //    removed ones dashed where they were (on the old ceiling).
    const sameSky = (o, p) => ['x0', 'x1', 'z0', 'z1'].every((k) => Math.abs(o[k] - p[k]) < EPS);
    const oldSky = skylightsOf(A), newSky = skylightsOf(B);
    const skyRect = (o, y) => [
      o.x0, y, o.z0, o.x1, y, o.z0, o.x1, y, o.z0, o.x1, y, o.z1,
      o.x1, y, o.z1, o.x0, y, o.z1, o.x0, y, o.z1, o.x0, y, o.z0,
    ];
    const tinySky = (o) => o.x1 - o.x0 < 0.01 || o.z1 - o.z0 < 0.01;
    for (const [p, o] of matchOpenings(oldSky, newSky, SKY_KEYS)) {
      if (tinySky(o)) { ink(skyRect(p, A.height - 0.012), LOSE, 0.7, true); continue; } // removed
      const isNew = tinySky(p), unchanged = !isNew && sameSky(o, p) && Math.abs(A.height - B.height) < EPS;
      const y = B.height - 0.012;
      const pts = skyRect(o, y);
      if (!unchanged) ink(pts, ADD, 0.95, false);
      const X = sized(o.x1 - o.x0, p.x1 - p.x0, isNew), Z = sized(o.z1 - o.z0, p.z1 - p.z0, isNew);
      const zone = zoneOf(pts);
      // Two sides on the ceiling plane, each towards the room's roomier side.
      const bb = B.bounds;
      const sz = o.z0 - bb.z0 > bb.z1 - o.z1 ? -1 : 1, sx = o.x0 - bb.x0 > bb.x1 - o.x1 ? -1 : 1;
      const ez = sz < 0 ? o.z0 : o.z1, ex = sx < 0 ? o.x0 : o.x1;
      dimension(V3(o.x0, y, ez), V3(o.x1, y, ez), V3(0, 0, sz), 0.1, X.text, { changed: X.changed, zone });
      dimension(V3(ex, y, o.z0), V3(ex, y, o.z1), V3(sx, 0, 0), 0.1, Z.text, { changed: Z.changed, zone });
    }
  }

  #dispose() {
    for (const p of this.parts) {
      this.group.remove(p.obj);
      p.obj.traverse((o) => {
        if (!o.isSprite) o.geometry?.dispose(); // sprites share one geometry
        o.material?.dispose();
      });
    }
    this.parts = [];
    this.dims = [];
  }
}

function sig(s) {
  const b = s.bounds;
  let k = `${b.x0.toFixed(2)},${b.x1.toFixed(2)},${b.z0.toFixed(2)},${b.z1.toFixed(2)},${s.height.toFixed(2)}`;
  for (const id of WALLS) for (const o of s.walls[id].openings) k += `|${id}${o.a0.toFixed(2)},${o.a1.toFixed(2)},${o.v0.toFixed(2)},${o.v1.toFixed(2)}`;
  for (const o of skylightsOf(s)) k += `|sky${o.x0.toFixed(2)},${o.x1.toFixed(2)},${o.z0.toFixed(2)},${o.z1.toFixed(2)}`;
  return k;
}
