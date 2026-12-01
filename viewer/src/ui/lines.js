import * as THREE from 'three';
import { LineSegments2 } from 'three/examples/jsm/lines/LineSegments2.js';
import { LineSegmentsGeometry } from 'three/examples/jsm/lines/LineSegmentsGeometry.js';
import { LineMaterial } from 'three/examples/jsm/lines/LineMaterial.js';

/**
 * The one line system of the white outline UI. Every white stroke, whatever
 * draws it (CSS, a canvas texture, a shader, a fat line), takes its width from
 * here, in CSS px on screen:
 *
 *   hair      ~1 px    secondary: guides, dividers, the measurement grid,
 *                      hatches, petals, dimension lines, the diff wireframe
 *   regular   ~1.5 px  primary outlines: panels, chips, the dial's rim and
 *                      hollow ring, the reticle, the facing arrow, option
 *                      contours, the ghost lobe, the Sketch rectangle
 *   emphasis  ~2 px    active / previewed / hover states, the amount and
 *                      progress arcs
 *
 * The glow scales with the stroke (never a fixed size that fattens a thin
 * line): a faint white bloom about one stroke wide and a very wide, very faint
 * unoffset dark diffusion, both given as a Gaussian sigma in stroke widths.
 *
 * Mirrored as CSS custom properties (--line-hair / --line-regular /
 * --line-emphasis in style.css), which this module snaps to whole device
 * pixels (browsers floor border widths to device px, so 1.25 px became 0.74 px
 * at 135 % scaling).
 */
export const LINE = { hair: 1, regular: 1.5, emphasis: 2 };
export const GLOW = { bloom: 0.7, diffuse: 4 }; // sigma, in stroke widths

/** Canvas `shadowBlur` (= CSS box-shadow blur, 2 sigma) for a stroke of `css` px, in canvas px. */
export const bloomBlur = (css, pxPerCss = 1) => 2 * GLOW.bloom * css * pxPerCss;
export const diffuseBlur = (css, pxPerCss = 1) => 2 * GLOW.diffuse * css * pxPerCss;

/**
 * WebGL drawing-buffer px per CSS px. The renderer's pixel ratio adapts
 * (main.js: 0.6 .. 1.25, the "1.25x" in the fps chip), so shaders that measure
 * in buffer px (fwidth / dFdx) scale their widths by this every frame.
 */
export const lineUniforms = { uLinePR: { value: 1 } };
let stageCanvas = null;
export function syncLines() {
  stageCanvas ??= document.querySelector('#stage canvas');
  const c = stageCanvas;
  const pr = c && c.clientWidth ? c.width / c.clientWidth : Math.min(window.devicePixelRatio || 1, 1.25);
  lineUniforms.uLinePR.value = pr;
  return pr;
}

/**
 * GLSL: the same system for fragment shaders (needs `uniform float uLinePR`).
 * Distances are in drawing-buffer px from the stroke's centre line, widths in
 * CSS px. lineCore integrates to exactly the stroke width, with a 1 px ramp.
 */
export const LINE_GLSL = /* glsl */ `
  const float LINE_HAIR = ${LINE.hair.toFixed(3)};
  const float LINE_REGULAR = ${LINE.regular.toFixed(3)};
  const float LINE_EMPHASIS = ${LINE.emphasis.toFixed(3)};
  const float GLOW_BLOOM = ${GLOW.bloom.toFixed(3)};
  const float GLOW_DIFFUSE = ${GLOW.diffuse.toFixed(3)};
  // Screen distance (buffer px) to the zero line of f: |f| / |grad f|, the
  // true gradient length (fwidth's |dx| + |dy| makes diagonals ~1.4x heavier).
  float lineDist(float f) { return abs(f) / max(length(vec2(dFdx(f), dFdy(f))), 1e-7); }
  float lineCore(float d, float w) { return clamp(0.5 * w * uLinePR + 0.5 - d, 0.0, 1.0); }
  float lineBloom(float d, float w) {
    float s = GLOW_BLOOM * w * uLinePR;
    float x = max(d - 0.5 * w * uLinePR, 0.0) / s;
    return exp(-0.5 * x * x);
  }
  float lineDiffuse(float d, float w) {
    float x = d / (GLOW_DIFFUSE * w * uLinePR);
    return exp(-0.5 * x * x);
  }
`;

// ------------------------------------------------------------ CSS mirror
// Snap to whole device px (+ a hair, so the browser's floor keeps it).
function applyCss() {
  const dpr = window.devicePixelRatio || 1;
  const root = document.documentElement.style;
  for (const [k, v] of Object.entries(LINE)) {
    const dev = Math.max(1, Math.round(v * dpr));
    root.setProperty(`--line-${k}`, `${((dev + 0.02) / dpr).toFixed(4)}px`);
  }
}
if (typeof window !== 'undefined') {
  applyCss();
  window.addEventListener('resize', applyCss); // zooming changes devicePixelRatio
}

// ------------------------------------------------------------ fat lines
/**
 * Screen-width white line segments (LineMaterial widths are CSS px). `n`
 * segments, updated in place with setSegments (no per-frame allocation).
 * With `bloom`, a soft wider pass under the core, scaled to the stroke.
 */
export function fatSegments(n, css, { opacity = 1, dashed = false, dashSize = 0.1, gapSize = 0.06, depthTest = true, bloom = true, renderOrder = 0 } = {}) {
  const geo = new LineSegmentsGeometry();
  geo.setPositions(new Float32Array(Math.max(1, n) * 6));
  const mat = (w, o) => new LineMaterial({
    color: 0xffffff, linewidth: w, transparent: true, opacity: o, dashed, dashSize, gapSize,
    depthTest, depthWrite: false, toneMapped: false,
  });
  const group = new THREE.Group();
  const parts = [];
  if (bloom) {
    // one bloom sigma either side of the core, faint
    const halo = new LineSegments2(geo, mat(css * (1 + 2 * GLOW.bloom), 0.2));
    parts.push({ line: halo, opacity: 0.2 });
  }
  const core = new LineSegments2(geo, mat(css, 1));
  parts.push({ line: core, opacity: 1 });
  for (const p of parts) {
    p.line.frustumCulled = false;
    p.line.renderOrder = renderOrder;
    group.add(p.line);
  }
  group.userData.fat = { geo, parts, base: opacity };
  setFatOpacity(group, opacity);
  return group;
}

/** Positions: a flat [x0, y0, z0, x1, y1, z1, ...] array, one pair per segment. */
export function setSegments(group, pts) {
  const { geo, parts } = group.userData.fat;
  const data = geo.attributes.instanceStart.data;
  if (pts.length !== data.array.length) {
    geo.setPositions(pts);
  } else {
    data.array.set(pts);
    data.needsUpdate = true;
  }
  if (parts[0].line.material.dashed) parts[0].line.computeLineDistances(); // shared geometry
}

export function setFatOpacity(group, k) {
  for (const p of group.userData.fat.parts) p.line.material.opacity = p.opacity * k;
}

/** Segments of a polyline loop (a rectangle, a circle) in a plane, for setSegments. */
export function loopSegments(points) {
  const out = [];
  for (let i = 0; i < points.length; i++) {
    const a = points[i], b = points[(i + 1) % points.length];
    out.push(a[0], a[1], a[2] ?? 0, b[0], b[1], b[2] ?? 0);
  }
  return out;
}
export function circleSegments(r, n = 48) {
  const pts = [];
  for (let i = 0; i < n; i++) {
    const t = (i / n) * Math.PI * 2;
    pts.push([Math.cos(t) * r, Math.sin(t) * r, 0]);
  }
  return loopSegments(pts);
}
