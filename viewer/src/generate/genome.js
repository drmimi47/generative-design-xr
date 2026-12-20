import { LIMITS, WALLS, wallFrame, openingUV, openingFromUV, cloneState, moveWall, skylightsOf, envRange } from './model.js';
import { MATERIALS, MATERIAL_IDS, CLIMATE_DEFAULT, withMaterial } from './materials.js';

/**
 * Genome for one request: "make the room feel like X, working on wall W".
 * Every gene is normalised to [0, 1]; decode() turns it into a buildable
 * phenotype and repairs it (Lamarckian: fixes are written back into the genes).
 *
 *   g[0]            wall offset d   (stretch out > 0, pull in < 0)
 *   g[1]            ceiling height  (fixed once another wall's step built it)
 *   g[2]            the wall's finish: as built, or one of the materials
 *                   (materials.js), ordered by reflectance so neighbouring
 *                   genes are similar finishes. A light lever: a lighter
 *                   finish bounces more daylight into the room (metrics.js
 *                   reflectances), so "Brighter" can answer with paint as well
 *                   as with glass. Held as built for a pure space pick.
 *   per window k:   active, position along the wall, width, sill, head
 */

export const MAX_WIN = 3;
const PER = 5;
export const HEAD = 3; // scalar genes before the window blocks
export const GENES = HEAD + MAX_WIN * PER;
// The finish gene: below KEEP the wall stays as built; above it, the other
// materials share the rest evenly (so "as built" is the likeliest start).
const KEEP = 0.4;
const NEUTRAL_RHO = 0.5; // a wall with no material (metrics.js R_AVG)
const RHO_STEP = 0.15; // the least change of reflectance worth a new finish

/** The finish a gene value picks (a material id), or null for "as built". */
function finishOf(spec, x) {
  if (!spec.finishFree || x < KEEP || !spec.finishes.length) return null;
  const n = spec.finishes.length;
  return spec.finishes[Math.min(n - 1, Math.floor(((x - KEEP) / (1 - KEEP)) * n))];
}
/** A wall's reflectance with finish `mat` (null = as built). */
export function finishRho(spec, mat) {
  const id = mat ?? spec.mat0;
  return id && MATERIALS[id] ? MATERIALS[id].rho : NEUTRAL_RHO;
}
const W_MIN = 0.6;
const W_MAX = 4.0;
const SILL_MAX = 1.5;

/**
 * Buildable rules (on by default): results snap to sizes a builder would
 * quote instead of arbitrary centimetres.
 *   - walls move and ceilings sit on a 15 cm grid, and tiny ceiling changes
 *     (< 10 cm) are dropped, so a ceiling never shifts by a meaningless 5 cm;
 *   - windows come from a standard catalogue of widths, sit on a 15 cm module
 *     along the wall, at standard sills (floor, 45, 90, 150 cm) and heads
 *     (2.1 m upward in 30 cm steps);
 *   - at least 60 cm of solid wall (a pier) between two windows.
 */
export const BUILD = {
  module: 0.15,
  ceilingGrid: 0.15,
  minCeilingChange: 0.1,
  widths: [0.6, 0.9, 1.2, 1.5, 1.8, 2.1, 2.4, 3.0, 3.6],
  sills: [0, 0.45, 0.9, 1.5],
  heads: [2.1, 2.4, 2.7, 3.0, 3.3, 3.6, 3.9],
  pier: 0.6,
};
export const nearest = (list, x) => list.reduce((b, v) => (Math.abs(v - x) < Math.abs(b - x) ? v : b), list[0]);
/** x on a grid of step q, kept inside [lo, hi] (falls back to x if no grid point fits). */
export function snapIn(x, q, lo, hi, offset = 0) {
  let r = offset + Math.round((x - offset) / q) * q;
  if (r < lo - 1e-9) r += q;
  if (r > hi + 1e-9) r -= q;
  return r >= lo - 1e-9 && r <= hi + 1e-9 ? r : Math.min(hi, Math.max(lo, x));
}

const lerp = (a, b, t) => a + (b - a) * t;
const clamp01 = (x) => (x < 0 ? 0 : x > 1 ? 1 : x);
const norm = (x, a, b) => (b - a > 1e-9 ? clamp01((x - a) / (b - a)) : 0.5);

/** Everything fixed for one request, derived from the current design state. */
export function makeSpec(state, wallId, { buildable = true, climate = CLIMATE_DEFAULT } = {}) {
  const f = wallFrame(state, wallId);
  const { x0, x1, z0, z1 } = state.bounds;
  const L0 = f.bound[0] === 'z' ? z1 - z0 : x1 - x0; // the room dimension this wall controls

  let dMin = Math.max(LIMITS.dimMin - L0, -LIMITS.stepMax);
  let dMax = Math.min(LIMITS.dimMax - L0, LIMITS.stepMax);
  // Pulling the wall in must not cut through openings on the two walls it meets.
  const b = state.bounds[f.bound];
  for (const id of f.across) {
    for (const o of state.walls[id].openings) {
      dMin = Math.max(dMin, f.out < 0 ? b + LIMITS.corner - o.a0 : o.a1 + LIMITS.corner - b);
    }
  }
  // ... nor through a skylight (they stay put while walls search).
  const k = f.bound[0]; // 'x' | 'z'
  for (const o of skylightsOf(state)) {
    dMin = Math.max(dMin, f.out < 0 ? b + LIMITS.corner - o[`${k}0`] : o[`${k}1`] + LIMITS.corner - b);
  }
  dMin = Math.min(dMin, 0); // staying put is always allowed
  // In a walkable world: never into a neighbouring room, and a shared wall stays put.
  ({ dMin, dMax } = envRange(state, wallId, dMin, dMax));

  // The ceiling may not drop below any opening that stays.
  let maxHead = 0;
  for (const id of WALLS) {
    for (const o of state.walls[id].openings) {
      if (id === wallId && o.type === 'window') continue; // these get regenerated
      maxHead = Math.max(maxHead, o.v1);
    }
  }
  const hMin = Math.min(state.height, Math.max(LIMITS.hMin, maxHead + LIMITS.headGap));

  const fixed = state.walls[wallId].openings
    .filter((o) => o.type !== 'window')
    .map((o) => {
      const [u0, v0, u1, v1] = openingUV(f, o);
      return { u0, v0, u1, v1, type: o.type };
    });

  return {
    target: 'wall', wallId, frame: f, len: f.length, L0,
    dMin, dMax: Math.max(dMax, dMin),
    hMin, hMax: LIMITS.hMax, h0: state.height,
    // A built ceiling stays put, except when reopening the wall that set it.
    heightFree: !state.ceilingLocked || state.ceilingBy === wallId,
    fixed, state, buildable,
    // The finish (g[2]): what the wall is made of now, and what it could be.
    mat0: state.materials?.[wallId] ?? null,
    // Only a finish that is a visible step lighter or darker (RHO_STEP) is
    // offered: a near-identical one adds a change for no difference in light.
    finishes: MATERIAL_IDS
      .filter((id) => Math.abs(MATERIALS[id].rho - (MATERIALS[state.materials?.[wallId]]?.rho ?? NEUTRAL_RHO)) >= RHO_STEP - 1e-9)
      .sort((a, b) => MATERIALS[a].rho - MATERIALS[b].rho),
    finishFree: true, // search.restrict holds it for a pure space pick
    climate, // the site's climate: an ill-suited finish costs more (search.score)
  };
}

/** Nearest valid start for a window of width w (or null if it cannot fit). */
function fit(u0, w, placed, lo, hi, gap) {
  const ok = (x) =>
    x >= lo - 1e-9 && x + w <= hi + 1e-9 &&
    placed.every((p) => x + w + gap <= p.u0 + 1e-9 || x >= p.u1 + gap - 1e-9);
  if (ok(u0)) return u0;
  let best = null, bd = Infinity;
  const tryAt = (x) => {
    if (ok(x) && Math.abs(x - u0) < bd) { best = x; bd = Math.abs(x - u0); }
  };
  for (const p of placed) { tryAt(p.u1 + gap); tryAt(p.u0 - gap - w); }
  tryAt(lo);
  tryAt(hi - w);
  return best;
}

/** Genes -> buildable phenotype { d, h, mat, windows: [{u0, u1, v0, v1}] }. Repairs g in place. mat: a new finish, or null. */
export function decode(spec, g) {
  const { corner, headGap, minWin } = LIMITS;
  const B = spec.buildable;
  const gap = B ? BUILD.pier : LIMITS.gap;
  let d = lerp(spec.dMin, spec.dMax, g[0]);
  let h = spec.heightFree ? lerp(spec.hMin, spec.hMax, g[1]) : spec.h0;
  if (B) {
    d = Math.abs(d) < BUILD.module / 2 ? 0 : snapIn(d, BUILD.module, spec.dMin, spec.dMax);
    if (spec.heightFree) h = Math.abs(h - spec.h0) < BUILD.minCeilingChange ? spec.h0 : snapIn(h, BUILD.ceilingGrid, spec.hMin, spec.hMax);
  }
  const usable = spec.len - 2 * corner;
  const wMax = Math.min(W_MAX, usable);
  const maxHead = h - headGap;
  const widths = BUILD.widths.filter((w) => w <= wMax + 1e-9);

  const cands = [];
  for (let k = 0; k < MAX_WIN; k++) {
    const o = HEAD + k * PER;
    if (g[o] < 0.5 || wMax < W_MIN || (B && !widths.length)) continue;
    let w = W_MIN + g[o + 2] * (wMax - W_MIN);
    if (B) w = nearest(widths, w);
    let u0 = corner + g[o + 1] * (usable - w);
    if (B) u0 = snapIn(u0, BUILD.module, corner, spec.len - corner - w);
    let sill = g[o + 3] * SILL_MAX;
    if (B) sill = nearest(BUILD.sills.filter((s) => s <= maxHead - minWin + 1e-9).concat([0]), sill);
    if (sill > maxHead - minWin) sill = Math.max(0, maxHead - minWin);
    let head = sill + minWin + g[o + 4] * Math.max(0, maxHead - sill - minWin);
    if (B) {
      const heads = BUILD.heads.filter((x) => x >= sill + minWin - 1e-9 && x <= maxHead + 1e-9);
      if (heads.length) head = nearest(heads, head);
    }
    cands.push({ k, u0, w, v0: sill, v1: head });
  }

  // Place the largest windows first; others slide aside or switch off.
  cands.sort((a, b) => b.w * (b.v1 - b.v0) - a.w * (a.v1 - a.v0));
  const placed = spec.fixed.map((o) => ({ u0: o.u0, u1: o.u1 }));
  const windows = [];
  for (const c of cands) {
    const o = HEAD + c.k * PER;
    const x = fit(c.u0, c.w, placed, corner, spec.len - corner, gap);
    if (x === null) { g[o] = 0.25; continue; }
    g[o + 1] = usable > c.w ? clamp01((x - corner) / (usable - c.w)) : 0;
    const win = { u0: x, u1: x + c.w, v0: c.v0, v1: c.v1 };
    placed.push(win);
    windows.push(win);
  }
  windows.sort((a, b) => a.u0 - b.u0);
  return { d, h, mat: finishOf(spec, g[2]), windows };
}

/** The current design as a genome (so the search can start from "as is"). */
export function encode(spec) {
  const { corner, headGap, minWin } = LIMITS;
  const g = new Float64Array(GENES);
  g[0] = norm(0, spec.dMin, spec.dMax);
  g[1] = spec.heightFree ? norm(spec.h0, spec.hMin, spec.hMax) : 0.5;
  g[2] = KEEP / 2; // as built
  const usable = spec.len - 2 * corner;
  const wMax = Math.min(W_MAX, usable);
  const wins = spec.state.walls[spec.wallId].openings
    .filter((o) => o.type === 'window')
    .map((o) => openingUV(spec.frame, o))
    .sort((a, b) => a[0] - b[0])
    .slice(0, MAX_WIN);
  for (let k = 0; k < MAX_WIN; k++) {
    const o = HEAD + k * PER;
    if (k >= wins.length) {
      g[o] = 0.25;
      g[o + 1] = g[o + 2] = g[o + 3] = g[o + 4] = 0.5;
      continue;
    }
    const [u0, v0, u1, v1] = wins[k];
    const w = u1 - u0;
    g[o] = 0.75;
    g[o + 1] = norm(u0 - corner, 0, usable - w);
    g[o + 2] = norm(w, W_MIN, wMax);
    g[o + 3] = norm(v0, 0, SILL_MAX);
    g[o + 4] = norm(v1 - v0 - minWin, 0, spec.h0 - headGap - v0 - minWin);
  }
  return g;
}

/** Phenotype -> a full design state (the base state is never mutated). */
export function apply(spec, ph) {
  const s = cloneState(spec.state);
  moveWall(s, spec.wallId, ph.d);
  s.height = ph.h;
  // Moving W never changes W's own u frame (only the two walls it meets).
  const wall = s.walls[spec.wallId];
  wall.openings = [
    ...wall.openings.filter((o) => o.type !== 'window'),
    ...ph.windows.map((w) => openingFromUV(spec.frame, w.u0, w.v0, w.u1, w.v1, 'window')),
  ];
  if (ph.mat) s.materials = withMaterial(s.materials, [spec.wallId], ph.mat);
  return s;
}

/** A small vector describing the design idea, used to keep the top 3 different. */
export function descriptor(spec, ph) {
  const n = ph.windows.length;
  let area = 0, sill = 0, mid = 0;
  for (const w of ph.windows) {
    area += (w.u1 - w.u0) * (w.v1 - w.v0);
    sill += w.v0;
    mid += (w.u0 + w.u1) / 2;
  }
  return [
    norm(ph.d, spec.dMin, spec.dMax),
    spec.heightFree ? norm(ph.h, spec.hMin, spec.hMax) : 0,
    Math.min(1, area / (spec.len * ph.h) / 0.6),
    n / MAX_WIN,
    n ? sill / n / SILL_MAX : 0,
    n ? mid / n / spec.len : 0.5,
    // How light the wall's finish is, at half weight: a new finish alone is
    // a smaller idea than new windows, so it must not be the cheap way for
    // "New take" (rewarded for being different) to look different.
    0.5 * finishRho(spec, ph.mat),
  ];
}

export function glazingRatio(spec, ph) {
  let area = 0;
  for (const w of ph.windows) area += (w.u1 - w.u0) * (w.v1 - w.v0);
  return area / (spec.len * ph.h);
}
