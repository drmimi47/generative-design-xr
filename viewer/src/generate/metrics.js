import { WORK_PLANE, dims, openingRects, skylightRects, rectKey } from './model.js';
import { isPassable } from './world.js';
import { materialOf, WALL_SURFACES } from './materials.js';

/**
 * How a room *feels*, as two standard, explainable measures.
 *
 * LIGHT: average daylight factor (DF, %) on the work plane: the share of
 * outdoor (overcast-sky) light that reaches a desk. It has two parts:
 *   sky component    = tau * view factor of the sky seen through every opening,
 *                      exact for a uniform sky (Lambert's contour integral for
 *                      wall openings, the closed-form parallel-rectangle
 *                      factor for skylights);
 *   reflected part   = BRE split-flux estimate of light bounced off surfaces
 *                      (a skylight's light lands on the floor first).
 * Bands used by daylighting guides: under 1 % reads dim, 2 % is adequately
 * daylit, 5 % and above is very bright.
 *
 * SPACE: room volume (m^3), shown with floor area and ceiling height.
 *
 * The floor shader in surfaceMaterial.js evaluates the same view factor per
 * pixel, so what you see on the floor is exactly what gets scored.
 */

export const TAU = 0.7;      // glass light transmittance
const R_AVG = 0.5;           // average room reflectance
const R_FW = 0.3;            // floor + lower walls
const R_CW = 0.7;            // ceiling + upper walls
const C_SKY = 39;            // BRE coefficient, unobstructed outlook
// A skylight sees the whole sky: its flux is the full horizontal sky
// illuminance (100 % in DF terms), and all of it reaches the floor and lower
// walls first (no ground-reflected share on the upper surfaces).
const C_ROOF = 100;
const GRID = [7, 6];         // sample points across x, z
const INSET = 0.5;           // m, keep samples off the walls

const TWO_PI = Math.PI * 2;

/** One edge of Lambert's contour integral (receiver normal = +Y). */
function edgeTerm(ax, ay, az, bx, by, bz) {
  const cx = ay * bz - az * by;
  const cy = az * bx - ax * bz;
  const cz = ax * by - ay * bx;
  const cn = Math.sqrt(cx * cx + cy * cy + cz * cz);
  if (cn < 1e-9) return 0;
  return (cy / cn) * Math.atan2(cn, ax * bx + ay * by + az * bz);
}

/**
 * View factor from an upward-facing point (px, py, pz) to a vertical opening.
 * Only the part above the point's plane can be seen, so the opening is clipped
 * to y >= py first.
 */
export function viewFactor(px, py, pz, r) {
  const lo = Math.max(r.v0, py), hi = r.v1;
  if (hi <= lo) return 0;
  const x0 = r.x - px, z0 = r.z - pz;
  const x1 = x0 + r.ux * r.w, z1 = z0 + r.uz * r.w;
  const yl = lo - py, yh = hi - py;
  const s =
    edgeTerm(x0, yl, z0, x1, yl, z1) +
    edgeTerm(x1, yl, z1, x1, yh, z1) +
    edgeTerm(x1, yh, z1, x0, yh, z0) +
    edgeTerm(x0, yh, z0, x0, yl, z0);
  return Math.abs(s) / TWO_PI;
}

/**
 * View factor from an upward-facing point (px, py, pz) to a horizontal
 * rectangle above it (a skylight: { x0, x1, z0, z1, y }), parallel to the
 * receiver. Closed form for a corner-anchored a x b rectangle at height c:
 *   F = 1/(2 pi) [ A/sqrt(1+A^2) atan(B/sqrt(1+A^2)) + B/sqrt(1+B^2) atan(A/sqrt(1+B^2)) ],
 *   A = a / c, B = b / c,
 * odd in a and b, so any rectangle is the signed sum of its four corner
 * sub-rectangles. The floor shader evaluates the same function.
 */
function cornerF(a, b, c) {
  const A = a / c, B = b / c;
  const sa = Math.sqrt(1 + A * A), sb = Math.sqrt(1 + B * B);
  return ((A / sa) * Math.atan(B / sa) + (B / sb) * Math.atan(A / sb)) / TWO_PI;
}
export function viewFactorH(px, py, pz, s) {
  const c = s.y - py;
  if (c <= 1e-6) return 0;
  const x0 = s.x0 - px, x1 = s.x1 - px, z0 = s.z0 - pz, z1 = s.z1 - pz;
  return cornerF(x1, z1, c) - cornerF(x0, z1, c) - cornerF(x1, z0, c) + cornerF(x0, z0, c);
}

/**
 * The room's reflectances for the split-flux formula, from its materials
 * (generate/materials.js), area-weighted:
 *   avg  every surface
 *   fw   the floor and the walls' lower halves (light from the sky, going down)
 *   cw   the ceiling and the walls' upper halves (light from the ground, going up)
 * A surface with no material counts with the original neutral values
 * (R_AVG, R_FW, R_CW), so a room with no materials gets exactly those.
 */
export function reflectances(state) {
  if (!state.materials) return { avg: R_AVG, fw: R_FW, cw: R_CW };
  const { width: W, depth: D, height: H } = dims(state);
  const rho = (s) => materialOf(state, s)?.rho;
  let avg = 0, fw = 0, fwA = 0, cw = 0, cwA = 0;
  const add = (r, a, zone) => {
    avg += (r ?? R_AVG) * a;
    if (zone === 'fw') { fw += (r ?? R_FW) * a; fwA += a; } else { cw += (r ?? R_CW) * a; cwA += a; }
  };
  add(rho('floor'), W * D, 'fw');
  add(rho('ceiling'), W * D, 'cw');
  for (const id of WALL_SURFACES) {
    const half = (id === 'north' || id === 'south' ? W : D) * (H / 2);
    add(rho(id), half, 'fw');
    add(rho(id), half, 'cw');
  }
  return { avg: avg / (fwA + cwA), fw: fw / fwA, cw: cw / cwA };
}

/**
 * Inter-reflected component (% DF), BRE split-flux formula. Uniform in the room.
 * `glazed` = wall-opening area, `roof` = skylight area (m^2).
 */
export function reflected(state, glazed, roof = 0) {
  const { width: W, depth: D, height: H } = dims(state);
  const A = 2 * (W * D + W * H + D * H);
  const R = reflectances(state);
  return (0.85 / (A * (1 - R.avg))) * (glazed * (C_SKY * R.fw + 5 * R.cw) + roof * C_ROOF * R.fw);
}

/**
 * The share of sky an opening lets in, 0..1: 1 for a clear opening, less
 * with a system in it (openings/openness.js measures each one from its
 * geometry; the openings layer writes them to state.screens by key). While
 * the systems are on, a new opening (one the search is trying out) is taken
 * to get one too, at the room's average ('*'): it will, once it is built.
 * Doorways and walk-through openings never carry a system.
 */
export function transmittance(state, r) {
  const s = state.screens;
  if (!s || r.type === 'doorway' || (r.o && isPassable(r.o))) return 1;
  return s[rectKey(r)] ?? s['*'] ?? 1;
}

/** Daylight factor statistics on the work plane. */
export function daylight(state, { values = false } = {}) {
  const rects = openingRects(state);
  const skies = skylightRects(state);
  for (const r of rects) r.t = transmittance(state, r);
  for (const k of skies) k.t = transmittance(state, k);
  const { x0, x1, z0, z1 } = state.bounds;
  // Glazed areas count at what gets through (a screened opening reflects less light in, too).
  let glazed = 0, roof = 0;
  for (const r of rects) glazed += r.t * r.w * (r.v1 - r.v0);
  for (const s of skies) roof += s.t * s.w * s.d;
  const irc = rects.length || skies.length ? reflected(state, glazed, roof) : 0;

  const [nx, nz] = GRID;
  const ix = Math.min(INSET, (x1 - x0) / 4), iz = Math.min(INSET, (z1 - z0) / 4);
  let sum = 0, min = Infinity, max = 0;
  const vals = values ? [] : null;
  for (let j = 0; j < nz; j++) {
    const pz = z0 + iz + ((z1 - z0 - 2 * iz) * (j + 0.5)) / nz;
    for (let i = 0; i < nx; i++) {
      const px = x0 + ix + ((x1 - x0 - 2 * ix) * (i + 0.5)) / nx;
      let f = 0;
      for (const r of rects) f += r.t * viewFactor(px, WORK_PLANE, pz, r);
      for (const k of skies) f += k.t * viewFactorH(px, WORK_PLANE, pz, k);
      const df = 100 * TAU * f + irc;
      sum += df;
      if (df < min) min = df;
      if (df > max) max = df;
      vals?.push(df);
    }
  }
  const n = nx * nz;
  const avg = sum / n;
  return { avg, min, max, uniformity: avg > 1e-6 ? min / avg : 0, irc, glazed, roof, values: vals };
}

export function space(state) {
  const { width, depth, height } = dims(state);
  const area = width * depth;
  return { width, depth, height, area, volume: area * height };
}

export function band(df) {
  if (df < 1) return 'Dim';
  if (df < 2) return 'Soft';
  if (df < 5) return 'Bright';
  return 'Very bright';
}
