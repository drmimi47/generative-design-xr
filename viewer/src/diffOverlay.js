import * as THREE from 'three';
import { WALLS, wallFrame, openingUV, skylightsOf } from './generate/model.js';
import { LINE, LINE_GLSL, lineUniforms, bloomBlur, diffuseBlur, fatSegments, setSegments, setFatOpacity } from './ui/lines.js';

/**
 * Before / after, drawn in the room so the change is obvious at a glance:
 *
 *   - the room as it was: a dashed wireframe box (old walls, old ceiling);
 *   - floor gained (tinted) and floor lost (hatched), with "+1.6 m · +9.6 m²";
 *   - ceiling raised / lowered: "Ceiling +0.3 m" at the old ceiling line;
 *   - new windows outlined, with their size; removed windows dashed;
 *   - new skylights outlined on the ceiling, with their size; removed ones
 *     dashed where they were.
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
const LABEL_PX = 50; // label texture height on screen (the pill is 26 px, plus its bloom margin)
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

const fmt = (x) => `${x > 0 ? '+' : x < 0 ? '−' : ''}${Math.abs(x).toFixed(1)}`;

/**
 * Small, precise label: pure white type in a pure white hairline pill (no
 * fill), luminous through a faint white bloom and a very wide, very faint
 * unoffset dark diffusion; a solid (gained) or dashed (lost) line sample.
 */
const textures = new Map();
function labelTexture(text, tone) {
  const key = `${tone}|${text}`;
  if (textures.has(key)) return textures.get(key);
  const dpr = 2, m = 12 * dpr, h = 26 * dpr + 2 * m, padX = 10 * dpr, mark = 12 * dpr;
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
  // dpr = canvas px per CSS px: the sprite is drawn at LABEL_PX CSS px tall.
  const lw = LINE.regular * dpr; // the pill and its line sample: regular
  const draw = () => {
    g.beginPath();
    g.roundRect(m + lw / 2, m + lw / 2, w - 2 * m - lw, h - 2 * m - lw, (h - 2 * m - lw) / 2);
    g.lineWidth = lw;
    g.strokeStyle = '#fff';
    g.stroke();
    g.beginPath();
    g.setLineDash(tone === 'lose' ? [3 * dpr, 2.5 * dpr] : []);
    g.moveTo(m + padX, h / 2);
    g.lineTo(m + padX + mark, h / 2);
    g.lineWidth = lw;
    g.strokeStyle = '#fff';
    g.stroke();
    g.setLineDash([]);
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
  const out = { tex, aspect: w / h };
  textures.set(key, out);
  return out;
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
    const label = (text, at, tone = 'add') => {
      const { tex, aspect } = labelTexture(text, tone);
      const mat = new THREE.SpriteMaterial({ map: tex, sizeAttenuation: false, depthTest: false, depthWrite: false, transparent: true });
      const s = new THREE.Sprite(mat);
      s.center.set(0.5, 0);
      s.position.copy(at);
      s.renderOrder = 30;
      s.onBeforeRender = (renderer, scene, cam) => {
        const px = renderer.domElement.clientHeight || window.innerHeight;
        const h = (LABEL_PX * 2 * Math.tan(THREE.MathUtils.degToRad(cam.fov) / 2)) / px;
        s.scale.set(h * aspect, h, 1);
        s.updateMatrixWorld();
      };
      this.group.add(s);
      this.parts.push({ obj: s, setAlpha: (a) => { mat.opacity = a; } });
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
    for (const r of gained) {
      area(r, ADD, false);
      const w = r.x1 - r.x0, d = r.z1 - r.z0;
      const along = Math.min(w, d); // the strip's thickness = how far the wall moved
      label(`${fmt(along)} m · ${fmt(w * d)} m²`, new THREE.Vector3((r.x0 + r.x1) / 2, 0.05, (r.z0 + r.z1) / 2));
      // Dimension line across the strip, at its middle.
      const cx = (r.x0 + r.x1) / 2, cz = (r.z0 + r.z1) / 2;
      const y = 0.01;
      if (w <= d) ink([r.x0, y, cz, r.x1, y, cz, r.x0, y, cz - 0.12, r.x0, y, cz + 0.12, r.x1, y, cz - 0.12, r.x1, y, cz + 0.12], ADD, 0.9, false);
      else ink([cx, y, r.z0, cx, y, r.z1, cx - 0.12, y, r.z0, cx + 0.12, y, r.z0, cx - 0.12, y, r.z1, cx + 0.12, y, r.z1], ADD, 0.9, false);
    }
    for (const r of lost) {
      area(r, LOSE, true);
      const w = r.x1 - r.x0, d = r.z1 - r.z0;
      label(`${fmt(-Math.min(w, d))} m · ${fmt(-w * d)} m²`, new THREE.Vector3((r.x0 + r.x1) / 2, 0.05, (r.z0 + r.z1) / 2), 'lose');
    }

    // 3. Ceiling.
    const dh = B.height - A.height;
    if (Math.abs(dh) > EPS) {
      const b = B.bounds;
      const mx = Math.max(b.x0, Math.min(b.x1, (x0 + x1) / 2));
      label(`Ceiling ${dh > 0 ? '+' : '−'}${+Math.abs(dh).toFixed(2)} m`, new THREE.Vector3(mx, Math.max(A.height, B.height) + 0.05, b.z0 + 0.05), dh > 0 ? 'add' : 'lose');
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
          top: O.clone().addScaledVector(U, (u0 + u1) / 2).setY(v1 + 0.06),
          w: u1 - u0, h: v1 - v0,
        };
      };
      for (const o of newOps) {
        if (oldOps.some((p) => same(o, p))) continue;
        const r = rect(fb, o, 0.012);
        ink(r.pts, ADD, 0.95, false);
        label(`${r.w.toFixed(1)} × ${r.h.toFixed(1)} m`, r.top);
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
      const a = o.x1 - o.x0, b = o.z1 - o.z0;
      label(`Skylight ${Math.min(a, b).toFixed(1)} × ${Math.max(a, b).toFixed(1)} m`,
        new THREE.Vector3((o.x0 + o.x1) / 2, B.height - 0.3, (o.z0 + o.z1) / 2));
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
