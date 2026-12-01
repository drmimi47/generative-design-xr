import { LIMITS, WALLS, wallFrame, openingUV, openingFromUV, cloneState, moveWall, skylightsOf, wallMoveRange } from './model.js';
import { BUILD, snapIn, nearest } from './genome.js';
import { SKY } from './ceiling.js';

/**
 * Direct edge editing (pure: no three.js, checked in scripts/check-engine.mjs).
 *
 * Every edge moves along one axis only, orthogonal to itself, and is
 * described by one number (its value):
 *
 *   opening   { kind: 'opening', wall, index, side }
 *               left / right  -> u of that side (wall-local, metres)
 *               sill / head   -> v of that side (height above the floor)
 *             A doorway's bottom stays on the floor (not an edge).
 *   skylight  { kind: 'skylight', index, side: 'x0' | 'x1' | 'z0' | 'z1' }
 *               -> that world coordinate, in the ceiling plane
 *   wall      { kind: 'wall', wall }      the wall's floor line
 *               -> d, how far the whole wall moves along its normal (> 0 = outward)
 *   height    { kind: 'height', wall }    a wall / ceiling junction
 *               -> the ceiling height (every junction moves the same ceiling)
 *
 * edgeRange() is the set of buildable values (the same limits as the
 * generative engine: LIMITS, BUILD, SKY), snapEdge() snaps a raw value into
 * it, applyEdge() returns the edited state. The value an edge has now is
 * always inside its range, so grabbing never makes a room jump.
 */

export const INCH = 0.0254;

/** Opening sizes for hand edits (the generative engine's own windows: genome.js W_MIN / W_MAX). */
export const OPENING = {
  minWidth: 0.6, // m
  maxWidth: 4.0, // m, windows (doorways: only the wall's corners limit them)
  doorHead: 2.0, // m, a doorway's lowest head
};

const EPS = 1e-6;
const SIDE = { left: 0, sill: 1, right: 2, head: 3 }; // index into openingUV's [u0, v0, u1, v1]
const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));

/** A stable id for an edge (survives the edit of its own value). */
export const edgeKey = (e) => `${e.kind}:${e.wall ?? ''}:${e.index ?? ''}:${e.side ?? ''}`;

/**
 * Every editable edge of a state with its geometry (world, viewer frame):
 *   a, b    the segment's ends [x, y, z]
 *   axis    unit direction in which its value grows [x, y, z]
 *   plane   { normal, point }: the surface the pointer slides on while
 *           dragging (the wall, the ceiling or the floor), or null for a
 *           junction that rises and falls (pointer projected on the axis)
 */
export function listEdges(state) {
  const out = [];
  const H = state.height;
  const up = [0, 1, 0];
  for (const id of WALLS) {
    const f = wallFrame(state, id);
    const P = (u, v) => [f.origin[0] + f.u[0] * u, v, f.origin[2] + f.u[2] * u];
    const plane = { normal: f.normal, point: f.origin };
    state.walls[id].openings.forEach((o, index) => {
      const [u0, v0, u1, v1] = openingUV(f, o);
      const add = (side, a, b, axis) => out.push({ edge: { kind: 'opening', wall: id, index, side }, a, b, axis, plane });
      add('left', P(u0, v0), P(u0, v1), f.u);
      add('right', P(u1, v0), P(u1, v1), f.u);
      if (o.type !== 'doorway') add('sill', P(u0, v0), P(u1, v0), up);
      add('head', P(u0, v1), P(u1, v1), up);
    });
    out.push({ edge: { kind: 'wall', wall: id }, a: P(0, 0), b: P(f.length, 0), axis: f.normal.map((x) => -x || 0), plane: { normal: up, point: [0, 0, 0] } });
    out.push({ edge: { kind: 'height', wall: id }, a: P(0, H), b: P(f.length, H), axis: up, plane: null });
  }
  const ceiling = { normal: [0, -1, 0], point: [0, H, 0] };
  skylightsOf(state).forEach((o, index) => {
    const add = (side, a, b, axis) => out.push({ edge: { kind: 'skylight', index, side }, a, b, axis, plane: ceiling });
    add('x0', [o.x0, H, o.z0], [o.x0, H, o.z1], [1, 0, 0]);
    add('x1', [o.x1, H, o.z0], [o.x1, H, o.z1], [1, 0, 0]);
    add('z0', [o.x0, H, o.z0], [o.x1, H, o.z0], [0, 0, 1]);
    add('z1', [o.x0, H, o.z1], [o.x1, H, o.z1], [0, 0, 1]);
  });
  return out;
}

/** The edge's value in `state` (a wall's d is 0: it is measured from where the wall stands). */
export function edgeValue(state, e) {
  switch (e.kind) {
    case 'opening': {
      const f = wallFrame(state, e.wall);
      return openingUV(f, state.walls[e.wall].openings[e.index])[SIDE[e.side]];
    }
    case 'skylight': return skylightsOf(state)[e.index][e.side];
    case 'wall': return 0;
    case 'height': return state.height;
    default: throw new Error(`unknown edge ${e.kind}`);
  }
}

/**
 * The values this edge may take: { lo, hi, value }.
 *   openings   LIMITS.corner from the wall's ends, LIMITS.gap (BUILD.pier
 *              with the buildable rules) from the openings beside it,
 *              OPENING sizes, LIMITS.minWin tall, sill >= 0, head <=
 *              ceiling - LIMITS.headGap
 *   skylights  LIMITS.corner from the walls, SKY.min..SKY.max a side,
 *              SKY.gap from a skylight beside it
 *   walls      wallMoveRange (room size, openings on the two walls it meets,
 *              skylights)
 *   height     LIMITS.hMin..hMax, never below an opening head + headGap
 */
export function edgeRange(state, e, { buildable = false } = {}) {
  const value = edgeValue(state, e);
  let lo, hi;
  if (e.kind === 'opening') {
    const f = wallFrame(state, e.wall);
    const ops = state.walls[e.wall].openings;
    const o = ops[e.index];
    const [u0, v0, u1, v1] = openingUV(f, o);
    const door = o.type === 'doorway';
    const gap = buildable ? BUILD.pier : LIMITS.gap;
    // Openings sit side by side along a wall (never stacked): only the ones beside it limit it.
    const others = ops.filter((_, i) => i !== e.index).map((p) => openingUV(f, p));
    const maxW = door ? Infinity : OPENING.maxWidth;
    if (e.side === 'left') {
      lo = Math.max(LIMITS.corner, u1 - maxW);
      hi = u1 - OPENING.minWidth;
      for (const p of others) if (p[2] <= u0 + EPS) lo = Math.max(lo, p[2] + gap);
    } else if (e.side === 'right') {
      lo = u0 + OPENING.minWidth;
      hi = Math.min(f.length - LIMITS.corner, u0 + maxW);
      for (const p of others) if (p[0] >= u1 - EPS) hi = Math.min(hi, p[0] - gap);
    } else if (e.side === 'sill') {
      lo = 0;
      hi = v1 - LIMITS.minWin;
    } else {
      lo = Math.max(v0 + LIMITS.minWin, door ? OPENING.doorHead : 0);
      hi = state.height - LIMITS.headGap;
    }
  } else if (e.kind === 'skylight') {
    const sk = skylightsOf(state);
    const o = sk[e.index];
    const k = e.side[0], q = k === 'x' ? 'z' : 'x';
    const m = LIMITS.corner, b = state.bounds;
    // A skylight that overlaps this one across the other axis must stay SKY.gap away along this one.
    const beside = sk.filter((p, i) => i !== e.index && p[`${q}0`] < o[`${q}1`] + SKY.gap - EPS && p[`${q}1`] > o[`${q}0`] - SKY.gap + EPS);
    if (e.side.endsWith('0')) {
      lo = Math.max(b[`${k}0`] + m, o[`${k}1`] - SKY.max);
      hi = o[`${k}1`] - SKY.min;
      for (const p of beside) if (p[`${k}1`] <= o[`${k}0`] + EPS) lo = Math.max(lo, p[`${k}1`] + SKY.gap);
    } else {
      lo = o[`${k}0`] + SKY.min;
      hi = Math.min(b[`${k}1`] - m, o[`${k}0`] + SKY.max);
      for (const p of beside) if (p[`${k}0`] >= o[`${k}1`] - EPS) hi = Math.min(hi, p[`${k}0`] - SKY.gap);
    }
  } else if (e.kind === 'wall') {
    ({ dMin: lo, dMax: hi } = wallMoveRange(state, e.wall));
  } else {
    let maxHead = 0;
    for (const id of WALLS) for (const o of state.walls[id].openings) maxHead = Math.max(maxHead, o.v1);
    lo = Math.max(LIMITS.hMin, maxHead + LIMITS.headGap);
    hi = LIMITS.hMax;
  }
  // Staying put is always allowed (an older room may predate a stricter rule).
  return { lo: Math.min(lo, value), hi: Math.max(hi, value), value };
}

/**
 * Snap a raw value into the edge's range. With the buildable rules, sizes
 * come from the standard lists (BUILD.widths, BUILD.sills, BUILD.heads,
 * SKY.sizes) and the rest sits on the 15 cm module (BUILD.module /
 * ceilingGrid); without them, the dimension being set is a whole inch.
 * The opposite side of an opening or skylight stays put.
 */
export function snapEdge(state, e, x, { buildable = false } = {}) {
  const { lo, hi } = edgeRange(state, e, { buildable });
  x = clamp(x, lo, hi);
  const B = buildable;
  // value = fixed + sign * size: snap the size, keep the value in range.
  const sized = (fixed, sign, list, offset = 0) => {
    const sLo = sign > 0 ? lo - fixed : fixed - hi, sHi = sign > 0 ? hi - fixed : fixed - lo;
    const size = sign * (x - fixed);
    if (!B) return fixed + sign * snapIn(size, INCH, sLo, sHi);
    const fits = list.filter((s) => s >= sLo - 1e-9 && s <= sHi + 1e-9);
    return fits.length ? fixed + sign * nearest(fits, size) : snapIn(x, BUILD.module, lo, hi, offset);
  };
  const pick = (list, q) => {
    const fits = list.filter((s) => s >= lo - 1e-9 && s <= hi + 1e-9);
    return fits.length ? nearest(fits, x) : snapIn(x, q, lo, hi);
  };
  switch (e.kind) {
    case 'opening': {
      const f = wallFrame(state, e.wall);
      const [u0, v0, u1] = openingUV(f, state.walls[e.wall].openings[e.index]);
      if (e.side === 'left') return sized(u1, -1, BUILD.widths);
      if (e.side === 'right') return sized(u0, 1, BUILD.widths);
      if (e.side === 'sill') return B ? pick(BUILD.sills, BUILD.module) : snapIn(x, INCH, lo, hi);
      return B ? pick(BUILD.heads, BUILD.module) : sized(v0, 1, null); // head: the opening's height in inches
    }
    case 'skylight': {
      const o = skylightsOf(state)[e.index];
      const k = e.side[0], start = e.side.endsWith('0');
      return sized(start ? o[`${k}1`] : o[`${k}0`], start ? -1 : 1, SKY.sizes, state.bounds[`${k}0`]);
    }
    case 'wall': return snapIn(x, B ? BUILD.module : INCH, lo, hi);
    case 'height': return snapIn(x, B ? BUILD.ceilingGrid : INCH, lo, hi);
    default: return x;
  }
}

/** A copy of `state` with the edge at value x (no snapping: see snapEdge). */
export function applyEdge(state, e, x) {
  const s = cloneState(state);
  if (e.kind === 'opening') {
    const f = wallFrame(s, e.wall);
    const ops = s.walls[e.wall].openings;
    const o = ops[e.index];
    const r = openingUV(f, o);
    r[SIDE[e.side]] = x;
    const n = openingFromUV(f, r[0], r[1], r[2], r[3], o.type);
    for (const k of ['a0', 'a1']) if (Math.abs(n[k] - o[k]) < 1e-9) n[k] = o[k]; // the side that stays, exactly
    ops[e.index] = { ...o, ...n };
  } else if (e.kind === 'skylight') {
    s.ceiling.openings[e.index][e.side] = x;
  } else if (e.kind === 'wall') {
    moveWall(s, e.wall, x);
  } else if (e.kind === 'height') {
    s.height = x;
  }
  return s;
}
