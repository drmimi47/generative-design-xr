import { LIMITS, WALLS, MAX_SKY, cloneState, skylightsOf } from './model.js';
import { BUILD, snapIn, nearest } from './genome.js';

/**
 * Genome for a ceiling request: "make the room feel like X, working on the
 * ceiling". Same rules as the wall genome (genome.js): every gene is in
 * [0, 1], decode() turns it into a buildable ceiling and writes its repairs
 * back into the genes (Lamarckian), encode() starts the search as built.
 *
 *   g[0]              ceiling height, between the window heads + headGap and LIMITS.hMax
 *   per skylight k:   active, x position, z position, width (x), depth (z)
 *
 * Levers, on the feel pad: Brighter adds or enlarges skylights, Dimmer
 * shrinks or removes them, Roomier raises the ceiling, Cozier lowers it (never
 * below a window head + LIMITS.headGap). The walls and their windows stay.
 */

const PER = 5;
export const CEIL_GENES = 1 + MAX_SKY * PER;

/**
 * Skylight rules: at least LIMITS.corner (0.3 m) from every wall, sides
 * 0.6 .. 3.0 m, at least 0.6 m of ceiling between two skylights. With the
 * buildable rules on, sides come from a standard list and edges sit on the
 * 15 cm module measured from the west / north walls.
 */
export const SKY = { min: 0.6, max: 3.0, gap: 0.6, sizes: [0.6, 0.9, 1.2, 1.5, 1.8, 2.4, 3.0] };

const lerp = (a, b, t) => a + (b - a) * t;
const clamp01 = (x) => (x < 0 ? 0 : x > 1 ? 1 : x);
const norm = (x, a, b) => (b - a > 1e-9 ? clamp01((x - a) / (b - a)) : 0.5);

/** Everything fixed for one ceiling request, derived from the current design state. */
export function makeCeilingSpec(state, { buildable = true } = {}) {
  // The ceiling may not drop below any wall opening (they all stay).
  let maxHead = 0;
  for (const id of WALLS) for (const o of state.walls[id].openings) maxHead = Math.max(maxHead, o.v1);
  const hMin = Math.min(state.height, Math.max(LIMITS.hMin, maxHead + LIMITS.headGap));
  const b = { ...state.bounds };
  const m = LIMITS.corner;
  const area = { x0: b.x0 + m, x1: b.x1 - m, z0: b.z0 + m, z1: b.z1 - m }; // where skylights may go
  return {
    target: 'ceiling', wallId: 'ceiling',
    bounds: b, area,
    floor: (b.x1 - b.x0) * (b.z1 - b.z0),
    hMin, hMax: LIMITS.hMax, h0: state.height, maxHead,
    heightFree: true, // the ceiling's own lever, even if a wall's step set it
    d: 0, L0: 1, fixed: [],
    base: skylightsOf(state).map((o) => ({ x0: o.x0, x1: o.x1, z0: o.z0, z1: o.z1 })),
    state, buildable,
  };
}

const sizesUpTo = (max) => SKY.sizes.filter((s) => s <= max + 1e-9);

/** Two skylights keep SKY.gap of ceiling between them (in x or in z). */
const apart = (a, b) =>
  a.x1 + SKY.gap <= b.x0 + 1e-9 || b.x1 + SKY.gap <= a.x0 + 1e-9 ||
  a.z1 + SKY.gap <= b.z0 + 1e-9 || b.z1 + SKY.gap <= a.z0 + 1e-9;

/** Nearest valid corner (x0, z0) for a w x d skylight, or null if none fits. */
function fit2(x0, z0, w, d, placed, A) {
  const ok = (x, z) => {
    if (x < A.x0 - 1e-9 || x + w > A.x1 + 1e-9 || z < A.z0 - 1e-9 || z + d > A.z1 + 1e-9) return false;
    const r = { x0: x, x1: x + w, z0: z, z1: z + d };
    return placed.every((p) => apart(r, p));
  };
  if (ok(x0, z0)) return [x0, z0];
  let best = null, bd = Infinity;
  const tryAt = (x, z) => {
    const dist = Math.hypot(x - x0, z - z0);
    if (dist < bd && ok(x, z)) { best = [x, z]; bd = dist; }
  };
  const xs = [x0, A.x0, A.x1 - w], zs = [z0, A.z0, A.z1 - d];
  for (const p of placed) {
    xs.push(p.x1 + SKY.gap, p.x0 - SKY.gap - w);
    zs.push(p.z1 + SKY.gap, p.z0 - SKY.gap - d);
  }
  for (const x of xs) for (const z of zs) tryAt(x, z);
  return best;
}

/** Genes -> buildable ceiling { d: 0, h, skylights: [{x0, x1, z0, z1}] }. Repairs g in place. */
export function decodeCeiling(spec, g) {
  const B = spec.buildable;
  const A = spec.area;
  const spanX = A.x1 - A.x0, spanZ = A.z1 - A.z0;
  let h = lerp(spec.hMin, spec.hMax, g[0]);
  if (B) h = Math.abs(h - spec.h0) < BUILD.minCeilingChange ? spec.h0 : snapIn(h, BUILD.ceilingGrid, spec.hMin, spec.hMax);
  const wMax = Math.min(SKY.max, spanX), dMax = Math.min(SKY.max, spanZ);
  const ws = sizesUpTo(wMax), ds = sizesUpTo(dMax);

  const cands = [];
  for (let k = 0; k < MAX_SKY; k++) {
    const o = 1 + k * PER;
    if (g[o] < 0.5 || wMax < SKY.min || dMax < SKY.min || (B && (!ws.length || !ds.length))) continue;
    let w = lerp(SKY.min, wMax, g[o + 3]);
    let d = lerp(SKY.min, dMax, g[o + 4]);
    if (B) { w = nearest(ws, w); d = nearest(ds, d); }
    let x = A.x0 + g[o + 1] * (spanX - w);
    let z = A.z0 + g[o + 2] * (spanZ - d);
    if (B) {
      x = snapIn(x, BUILD.module, A.x0, A.x1 - w, spec.bounds.x0);
      z = snapIn(z, BUILD.module, A.z0, A.z1 - d, spec.bounds.z0);
    }
    cands.push({ k, x, z, w, d });
  }

  // The largest skylight is placed first; the other slides aside or switches off.
  cands.sort((a, b) => b.w * b.d - a.w * a.d || a.k - b.k);
  const skylights = [];
  for (const c of cands) {
    const o = 1 + c.k * PER;
    const at = fit2(c.x, c.z, c.w, c.d, skylights, A);
    if (!at) { g[o] = 0.25; continue; }
    g[o + 1] = spanX > c.w ? clamp01((at[0] - A.x0) / (spanX - c.w)) : 0;
    g[o + 2] = spanZ > c.d ? clamp01((at[1] - A.z0) / (spanZ - c.d)) : 0;
    skylights.push({ x0: at[0], x1: at[0] + c.w, z0: at[1], z1: at[1] + c.d });
  }
  skylights.sort((a, b) => a.x0 - b.x0 || a.z0 - b.z0);
  return { d: 0, h, skylights };
}

/** The ceiling as built, as a genome (the search starts from "as is"). */
export function encodeCeiling(spec) {
  const g = new Float64Array(CEIL_GENES);
  const A = spec.area;
  const spanX = A.x1 - A.x0, spanZ = A.z1 - A.z0;
  const wMax = Math.min(SKY.max, spanX), dMax = Math.min(SKY.max, spanZ);
  g[0] = norm(spec.h0, spec.hMin, spec.hMax);
  const skies = [...spec.base].sort((a, b) => a.x0 - b.x0).slice(0, MAX_SKY);
  for (let k = 0; k < MAX_SKY; k++) {
    const o = 1 + k * PER;
    const s = skies[k];
    if (!s) {
      g[o] = 0.25;
      g[o + 1] = g[o + 2] = g[o + 3] = g[o + 4] = 0.5;
      continue;
    }
    const w = s.x1 - s.x0, d = s.z1 - s.z0;
    g[o] = 0.75;
    g[o + 1] = norm(s.x0 - A.x0, 0, spanX - w);
    g[o + 2] = norm(s.z0 - A.z0, 0, spanZ - d);
    g[o + 3] = norm(w, SKY.min, wMax);
    g[o + 4] = norm(d, SKY.min, dMax);
  }
  return g;
}

/** Phenotype -> a full design state (the base state is never mutated). */
export function applyCeiling(spec, ph) {
  const s = cloneState(spec.state);
  s.height = ph.h;
  s.ceiling = { openings: ph.skylights.map((r) => ({ x0: r.x0, x1: r.x1, z0: r.z0, z1: r.z1, type: 'skylight' })) };
  return s;
}

/** How many skylights differ from the ceiling as built (added, removed, moved or resized). */
export function skylightEdits(spec, ph) {
  const same = (a, b) => Math.abs(a.x0 - b.x0) < 0.02 && Math.abs(a.x1 - b.x1) < 0.02 && Math.abs(a.z0 - b.z0) < 0.02 && Math.abs(a.z1 - b.z1) < 0.02;
  const kept = ph.skylights.filter((r) => spec.base.some((b) => same(r, b))).length;
  return ph.skylights.length - kept + (spec.base.length - kept);
}

/** Skylight area as a share of the floor. */
export function roofRatio(spec, ph) {
  let a = 0;
  for (const r of ph.skylights) a += (r.x1 - r.x0) * (r.z1 - r.z0);
  return a / spec.floor;
}

/** A small vector describing the ceiling idea, used to keep the top 3 different. */
export function ceilingDescriptor(spec, ph) {
  const n = ph.skylights.length;
  const { x0, x1, z0, z1 } = spec.bounds;
  let cx = 0, cz = 0, long = 0;
  for (const r of ph.skylights) {
    cx += ((r.x0 + r.x1) / 2 - x0) / (x1 - x0);
    cz += ((r.z0 + r.z1) / 2 - z0) / (z1 - z0);
    const a = r.x1 - r.x0, b = r.z1 - r.z0;
    long += 1 - Math.min(a, b) / Math.max(a, b);
  }
  return [
    norm(ph.h, spec.hMin, spec.hMax),
    Math.min(1, roofRatio(spec, ph) / 0.2),
    n / MAX_SKY,
    n ? cx / n : 0.5,
    n ? cz / n : 0.5,
    n ? long / n : 0,
  ];
}

// ------------------------------------------------------------ words
const NUM = ['no', 'one', 'two', 'three'];
const m1 = (x) => x.toFixed(1);
const cm = (x) => String(+x.toFixed(2)); // 0.15 -> "0.15", 0.6 -> "0.6"
/** 'long' (at least 2 : 1), 'large' (2 m² or more) or plain. */
export function skyKind(r) {
  const a = r.x1 - r.x0, b = r.z1 - r.z0;
  if (Math.max(a, b) / Math.min(a, b) >= 2) return 'long';
  if (a * b >= 2) return 'large';
  return 'plain';
}
const sizeOf = (r) => {
  const a = r.x1 - r.x0, b = r.z1 - r.z0;
  return `${m1(Math.min(a, b))} × ${m1(Math.max(a, b))} m`;
};

/**
 * The ceiling idea in two words, e.g. "raised/long" or "same/plain+plain":
 * which way the height went and the kinds of skylight. `focus` keeps the
 * alternatives on the axis that was asked for (as idea() for walls).
 */
export function ceilingIdea(spec, ph, focus = 'both') {
  const dh = ph.h - spec.h0;
  const lever = Math.abs(dh) < 0.05 ? 'same' : dh > 0 ? 'raised' : 'lowered';
  const sky = ph.skylights.map(skyKind).sort().join('+') || 'none';
  if (focus === 'light') return sky;
  return `${lever}/${sky}`;
}

/** "Ceiling raised 0.6 m · two skylights", "One long skylight 0.9 × 3.0 m". */
export function ceilingCaption(spec, ph) {
  const parts = [];
  const dh = ph.h - spec.h0;
  if (Math.abs(dh) >= 0.05) parts.push(`ceiling ${dh > 0 ? 'raised' : 'lowered'} ${cm(Math.abs(dh))} m`);
  const n = ph.skylights.length;
  if (n === 1) {
    const r = ph.skylights[0], k = skyKind(r);
    parts.push(`one ${k === 'plain' ? '' : `${k} `}skylight ${sizeOf(r)}`);
  } else if (n > 1) {
    const kinds = [...new Set(ph.skylights.map(skyKind))];
    const sizes = [...new Set(ph.skylights.map(sizeOf))];
    const adj = kinds.length === 1 && kinds[0] !== 'plain' ? `${kinds[0]} ` : '';
    parts.push(`${NUM[n]} ${adj}skylights${sizes.length === 1 ? ` ${sizes[0]}` : ''}`);
  } else if (spec.base.length) {
    parts.push('no skylights');
  }
  if (!parts.length) parts.push('ceiling as it is');
  const text = parts.join(' · ');
  return text[0].toUpperCase() + text.slice(1);
}
