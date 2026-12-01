import * as THREE from 'three';
import { WALLS, wallFrame, openingUV, skylightsOf } from './generate/model.js';
import { LINE, LINE_GLSL, lineUniforms, bloomBlur, diffuseBlur, fatSegments, setSegments, setFatOpacity } from './ui/lines.js';

/**
 * Before / after, drawn in the room so the change is obvious at a glance:
 *
 *   - the room as it was: a dashed wireframe box (old walls, old ceiling);
 *   - floor gained (tinted) and floor lost (hatched), dimensioned on two
 *     sides (how far the wall moved, and along the wall) plus the area;
 *   - ceiling raised / lowered: a vertical dimension from the old ceiling
 *     line to the new one;
 *   - new windows outlined and dimensioned on two sides (width and height);
 *     removed windows dashed;
 *   - new skylights outlined on the ceiling and dimensioned on two sides;
 *     removed ones dashed where they were.
 *
 * Dimensions are drawn the way architects draw them: extension lines off the
 * shape, a dimension line offset from it, 45° ticks at both ends, and the
 * value (feet and inches) on the line.
 *
 * It compares whatever is on screen (search candidates, previews, the room
 * just built) against a base state. After a build it lingers a few seconds,
 * then fades, so you see what you just did.
 */

// No colour: gained = solid white (and a soft white fill), lost = dashed
// white (and a white hatch). The labels say "+" / "−" and carry the same
// solid / dashed line sample.
const ADD = '#ffffff';
const LOSE = '#ffffff';
const INK = '#ffffff';
const LINGER = 4.5; // s after a build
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
/** Square feet, signed, whole numbers: +163 ft². */
const signedSqFt = (m2) => `${m2 > 0 ? '+' : m2 < 0 ? '−' : ''}${Math.round(Math.abs(m2) * 10.7639)} ft²`;

/**
 * Small, precise label: pure white type in a pure white hairline pill (no
 * fill), luminous through a faint white bloom and a very wide, very faint
 * unoffset dark diffusion; a solid (gained) or dashed (lost) line sample.
 */
const textures = new Map();
export function labelTexture(text, tone) {
  const key = `${tone}|${text}`;
  if (textures.has(key)) return textures.get(key);
  const dim = tone === 'dim'; // a dimension value: no line sample, compact
  const dpr = 2, m = 12 * dpr, h = (dim ? 22 : 26) * dpr + 2 * m, padX = (dim ? 7 : 10) * dpr, mark = dim ? -7 * dpr : 12 * dpr;
  const c = document.createElement('canvas');
  const g = c.getContext('2d');
  const font = `500 ${12.5 * dpr}px "Helvetica Neue", Helvetica, Arimo, Arial, sans-serif`;
  g.font = font;
  const w = Math.ceil(g.measureText(text).width + padX * 2 + mark + 7 * dpr + 2 * m);
  c.width = w;
  c.height = h;
  // A whisper of dark inside the pill, so it holds over a bright ceiling.
  g.beginPath();
  g.roundRect(m, m, w - 2 * m, h - 2 * m, (h - 2 * m) / 2);
  g.fillStyle = 'rgba(14,14,18,0.14)';
  g.fill();
  // dpr = canvas px per CSS px: the sprite is drawn at h / dpr CSS px tall.
  const lw = LINE.regular * dpr; // the pill and its line sample: regular
  const draw = () => {
    g.beginPath();
    g.roundRect(m + lw / 2, m + lw / 2, w - 2 * m - lw, h - 2 * m - lw, (h - 2 * m - lw) / 2);
    g.lineWidth = lw;
    g.strokeStyle = '#fff';
    g.stroke();
    if (!dim) {
      g.beginPath();
      g.setLineDash(tone === 'lose' ? [3 * dpr, 2.5 * dpr] : []);
      g.moveTo(m + padX, h / 2);
      g.lineTo(m + padX + mark, h / 2);
      g.lineWidth = lw;
      g.strokeStyle = '#fff';
      g.stroke();
      g.setLineDash([]);
    }
    g.font = font;
    g.fillStyle = '#fff';
    g.textBaseline = 'middle';
    g.fillText(text, m + padX + mark + 7 * dpr, h / 2 + dpr);
  };
  g.save();
  g.shadowOffsetX = g.shadowOffsetY = 0;
  // Glow scaled to the stroke (ui/lines.js).
  g.shadowColor = 'rgba(0,0,0,0.16)';
  g.shadowBlur = diffuseBlur(LINE.regular, dpr);
  draw();
  g.shadowColor = 'rgba(255,255,255,0.4)';
  g.shadowBlur = bloomBlur(LINE.regular, dpr);
  draw();
  g.restore();
  draw();
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.minFilter = THREE.LinearFilter;
  tex.generateMipmaps = false;
  const out = { tex, aspect: w / h, px: h / dpr };
  textures.set(key, out);
  return out;
}

/**
 * An architectural dimension from P0 to P1 (THREE.Vector3), drawn `off`
 * metres away along the unit vector n (in the plane of the shape): extension
 * lines (small gap at the shape, a little overshoot), the dimension line and
 * 45° ticks, as flat segment positions for setSegments, plus `mid`, where the
 * value goes. null when the span is too short to dimension. Shared with the
 * live dimension of an edge being dragged (edgeEdit.js).
 */
export function dimensionSegments(P0, P1, n, off) {
  const d = P1.clone().sub(P0);
  if (d.length() < 0.05) return null;
  d.normalize();
  off = Math.max(0, off);
  const Q0 = P0.clone().addScaledVector(n, off), Q1 = P1.clone().addScaledVector(n, off);
  const pts = [];
  const seg = (a, b) => pts.push(a.x, a.y, a.z, b.x, b.y, b.z);
  const GAP = 0.04, OVER = 0.06, TICK = 0.055, RUN = 0.05;
  if (off > GAP + 0.01) {
    seg(P0.clone().addScaledVector(n, GAP), Q0.clone().addScaledVector(n, OVER));
    seg(P1.clone().addScaledVector(n, GAP), Q1.clone().addScaledVector(n, OVER));
  }
  seg(Q0.clone().addScaledVector(d, -RUN), Q1.clone().addScaledVector(d, RUN));
  const t = d.clone().add(n).normalize().multiplyScalar(TICK);
  for (const Q of [Q0, Q1]) seg(Q.clone().sub(t), Q.clone().add(t));
  return { pts, mid: Q0.clone().add(Q1).multiplyScalar(0.5) };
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
    this.enabled = true;
    this.base = null;
    this.linger = 0; // > 0: counting down after a build
    this.alpha = 0;
    this.target = 0;
    this.time = 0;
    this.parts = [];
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
    if (!this.base || !this.enabled) {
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
    this.alpha += (this.target * (this.enabled ? 1 : 0) - this.alpha) * (1 - Math.exp(-dt * 6));
    for (const p of this.parts) p.setAlpha?.(this.alpha, time);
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
    const label = (text, at, tone = 'add', centred = false) => {
      const { tex, aspect, px: texPx } = labelTexture(text, tone);
      const mat = new THREE.SpriteMaterial({ map: tex, sizeAttenuation: false, depthTest: false, depthWrite: false, transparent: true });
      const s = new THREE.Sprite(mat);
      s.center.set(0.5, centred ? 0.5 : 0);
      s.position.copy(at);
      s.renderOrder = 30;
      s.onBeforeRender = (renderer, scene, cam) => {
        const px = renderer.domElement.clientHeight || window.innerHeight;
        const h = (texPx * 2 * Math.tan(THREE.MathUtils.degToRad(cam.fov) / 2)) / px;
        s.scale.set(h * aspect, h, 1);
        s.updateMatrixWorld();
      };
      this.group.add(s);
      this.parts.push({ obj: s, setAlpha: (a) => { mat.opacity = a; } });
    };

    /**
     * An architectural dimension from P0 to P1 (THREE.Vector3), drawn `off`
     * metres away along the unit vector n (in the plane of the shape):
     * extension lines (small gap at the shape, a little overshoot), the
     * dimension line, 45° ticks, and the value centred on the line.
     */
    const dimension = (P0, P1, n, off, text, faint = false) => {
      const dim = dimensionSegments(P0, P1, n, off);
      if (!dim) return;
      ink(dim.pts, INK, faint ? 0.7 : 0.95, false);
      label(text, dim.mid, 'dim', true);
    };
    const V3 = (x, y, z) => new THREE.Vector3(x, y, z);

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
    // never sit outside the walls; the area goes with the move.
    const strip = (r, sign) => {
      const y = 0.012, w = r.x1 - r.x0, d = r.z1 - r.z0;
      const cx = (r.x0 + r.x1) / 2, cz = (r.z0 + r.z1) / 2;
      const sx = Math.sign((B.bounds.x0 + B.bounds.x1) / 2 - cx) || 1;
      const sz = Math.sign((B.bounds.z0 + B.bounds.z1) / 2 - cz) || 1;
      const ex = sx > 0 ? r.x0 : r.x1, ez = sz > 0 ? r.z0 : r.z1;
      const area = signedSqFt(sign * w * d); // rides on the move's dimension, so labels never stack
      const across = V3(ex, y, r.z0), acrossEnd = V3(ex, y, r.z1);
      const along = V3(r.x0, y, ez), alongEnd = V3(r.x1, y, ez);
      if (w >= d) {
        // Thin in z: the wall moved along z.
        dimension(across, acrossEnd, V3(sx, 0, 0), 0.35, `${signedFtIn(sign * d)} · ${area}`, sign < 0);
        dimension(along, alongEnd, V3(0, 0, sz), Math.min(0.3, d * 0.5), feetInches(w), sign < 0);
      } else {
        dimension(along, alongEnd, V3(0, 0, sz), 0.35, `${signedFtIn(sign * w)} · ${area}`, sign < 0);
        dimension(across, acrossEnd, V3(sx, 0, 0), Math.min(0.3, w * 0.5), feetInches(d), sign < 0);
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
      dimension(V3(mx, A.height, b.z0 + 0.02), V3(mx, B.height, b.z0 + 0.02), V3(1, 0, 0), 0, `Ceiling ${signedFtIn(dh)}`);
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
      for (const o of newOps) {
        if (oldOps.some((p) => same(o, p))) continue;
        const r = rect(fb, o, 0.012);
        ink(r.pts, ADD, 0.95, false);
        // Width below the sill (above the head for a low sill or a doorway),
        // height on whichever side has more wall.
        const OFF = 0.25, up = V3(0, 1, 0);
        const below = r.v0 >= OFF + 0.1;
        const wy = below ? r.v0 : r.v1;
        dimension(r.at(r.u0, wy), r.at(r.u1, wy), up.clone().multiplyScalar(below ? -1 : 1),
          Math.min(OFF, below ? r.v0 - 0.05 : B.height - r.v1 - 0.05), feetInches(r.w));
        const right = r.len - r.u1 >= r.u0;
        const hu = right ? r.u1 : r.u0;
        dimension(r.at(hu, r.v0), r.at(hu, r.v1), r.U.clone().multiplyScalar(right ? 1 : -1),
          Math.min(OFF, (right ? r.len - r.u1 : r.u0) - 0.05), feetInches(r.h));
      }
      for (const p of oldOps) {
        if (newOps.some((o) => same(o, p))) continue;
        const r = rect(fa, p, 0.012);
        ink(r.pts, LOSE, 0.7, true);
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
    for (const o of newSky) {
      if (oldSky.some((p) => sameSky(o, p))) continue;
      const y = B.height - 0.012;
      ink(skyRect(o, y), ADD, 0.95, false);
      // Two sides on the ceiling plane, each towards the room's roomier side.
      const bb = B.bounds;
      const sz = o.z0 - bb.z0 > bb.z1 - o.z1 ? -1 : 1, sx = o.x0 - bb.x0 > bb.x1 - o.x1 ? -1 : 1;
      const ez = sz < 0 ? o.z0 : o.z1, ex = sx < 0 ? o.x0 : o.x1;
      dimension(V3(o.x0, y, ez), V3(o.x1, y, ez), V3(0, 0, sz), 0.25, feetInches(o.x1 - o.x0));
      dimension(V3(ex, y, o.z0), V3(ex, y, o.z1), V3(sx, 0, 0), 0.25, feetInches(o.z1 - o.z0));
    }
    for (const p of oldSky) {
      if (newSky.some((o) => sameSky(o, p))) continue;
      ink(skyRect(p, A.height - 0.012), LOSE, 0.7, true);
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
  }
}

function sig(s) {
  const b = s.bounds;
  let k = `${b.x0.toFixed(2)},${b.x1.toFixed(2)},${b.z0.toFixed(2)},${b.z1.toFixed(2)},${s.height.toFixed(2)}`;
  for (const id of WALLS) for (const o of s.walls[id].openings) k += `|${id}${o.a0.toFixed(2)},${o.a1.toFixed(2)},${o.v0.toFixed(2)},${o.v1.toFixed(2)}`;
  for (const o of skylightsOf(s)) k += `|sky${o.x0.toFixed(2)},${o.x1.toFixed(2)},${o.z0.toFixed(2)},${o.z1.toFixed(2)}`;
  return k;
}
