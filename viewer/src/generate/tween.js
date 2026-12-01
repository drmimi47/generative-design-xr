/**
 * Morphing between two design states, for the search playback: walls slide,
 * the ceiling rises or drops, and openings move / resize into place instead
 * of popping. Pure (no three.js), so Node can test it.
 *
 * Openings are matched between the two states per wall (and for skylights)
 * by type and centre distance. A matched pair interpolates its rectangle; an
 * opening only in `a` shrinks away about its centre, one only in `b` grows
 * from its centre. Openings are in absolute coordinates (see model.js), so
 * the ones on walls that don't change stay exactly put.
 */
import { cloneState, skylightsOf } from './model.js';

const lerp = (a, b, t) => a + (b - a) * t;
/** Smooth start and stop (C2), so motion eases in and settles. */
export const ease = (t) => (t <= 0 ? 0 : t >= 1 ? 1 : t * t * t * (t * (t * 6 - 15) + 10));

// Rectangle accessors: wall openings are (a0, a1) x (v0, v1), skylights (x0, x1) x (z0, z1).
const WALL = ['a0', 'a1', 'v0', 'v1'];
const SKY = ['x0', 'x1', 'z0', 'z1'];

function centre(o, [u0, u1, w0, w1]) {
  return [(o[u0] + o[u1]) / 2, (o[w0] + o[w1]) / 2];
}

/** Collapse a rectangle onto its centre (for growing in / shrinking away). */
function collapsed(o, keys) {
  const [cu, cw] = centre(o, keys);
  return { ...o, [keys[0]]: cu, [keys[1]]: cu, [keys[2]]: cw, [keys[3]]: cw };
}

/** Greedy nearest-centre matching of two opening lists (same type only). */
export function matchOpenings(A, B, keys) {
  const pairs = [];
  const freeB = new Set(B.map((_, j) => j));
  const cand = [];
  A.forEach((a, i) => B.forEach((b, j) => {
    if (a.type !== b.type) return;
    const [ax, ay] = centre(a, keys), [bx, by] = centre(b, keys);
    cand.push({ i, j, d: Math.hypot(ax - bx, ay - by) });
  }));
  cand.sort((p, q) => p.d - q.d);
  const usedA = new Set();
  for (const { i, j } of cand) {
    if (usedA.has(i) || !freeB.has(j)) continue;
    usedA.add(i);
    freeB.delete(j);
    pairs.push([A[i], B[j]]);
  }
  A.forEach((a, i) => { if (!usedA.has(i)) pairs.push([a, collapsed(a, keys)]); });
  for (const j of freeB) pairs.push([collapsed(B[j], keys), B[j]]);
  return pairs;
}

function blend(pairs, keys, t) {
  const out = [];
  for (const [a, b] of pairs) {
    const o = { ...(t < 0.5 ? a : b) };
    for (const k of keys) o[k] = lerp(a[k], b[k], t);
    // Too small to draw (just grown in / about to vanish): leave it out.
    if (o[keys[1]] - o[keys[0]] > 0.01 && o[keys[3]] - o[keys[2]] > 0.01) out.push(o);
  }
  return out;
}

/**
 * A morph from state a to state b; call the result with t in 0..1 (already
 * eased or not; it isn't eased here). t = 0 gives a, t = 1 gives b exactly.
 */
export function morph(a, b) {
  const walls = {};
  for (const id in b.walls) walls[id] = matchOpenings(a.walls[id]?.openings ?? [], b.walls[id].openings, WALL);
  const sky = matchOpenings(skylightsOf(a), skylightsOf(b), SKY);
  return (t) => {
    if (t >= 1) return b;
    if (t <= 0) return a;
    const s = cloneState(b);
    for (const k in s.bounds) s.bounds[k] = lerp(a.bounds[k], b.bounds[k], t);
    s.height = lerp(a.height, b.height, t);
    for (const id in walls) s.walls[id].openings = blend(walls[id], WALL, t);
    s.ceiling = { openings: blend(sky, SKY, t) };
    return s;
  };
}
