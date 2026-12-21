/**
 * The design state: one rectangular room whose walls can move, plus the
 * openings on each wall. Plain data (no three.js) so the generative engine can
 * run anywhere, including Node for the checks in viewer/scripts.
 *
 * World frame = the viewer's (three.js, Y up): x east, z south.
 * Each wall has a (u, v) frame matching viewer surfaces:
 *   u runs left -> right seen from inside, v runs up, u x v = inward normal.
 * Openings are stored in ABSOLUTE along-wall coordinates (a = x for north /
 * south walls, a = z for east / west), so they stay put when a neighbouring
 * wall moves and that wall's u = 0 corner shifts.
 *
 * The ceiling (plane y = height) can hold up to 2 skylights, stored as world
 * rectangles { x0, x1, z0, z1, type: 'skylight' } in state.ceiling.openings.
 * They stay put when a wall moves (a wall can't be pulled in through one) and
 * ride up / down with the ceiling height. States from before skylights have
 * no `ceiling`: every reader treats that as no skylights.
 */

export const WALLS = ['north', 'east', 'south', 'west'];

export const LIMITS = {
  dimMin: 2.4,   // m, smallest room width / depth
  dimMax: 12,    // m, largest
  hMin: 2.4,     // m, ceiling
  hMax: 4.2,
  corner: 0.3,   // m, keep openings this far from wall ends
  gap: 0.3,      // m, between two openings
  headGap: 0.25, // m, between an opening head and the ceiling
  minWin: 0.4,   // m, smallest opening height
  stepMax: 3,    // m, largest wall move per request
};

export const WORK_PLANE = 0.8; // m, desk height where daylight is measured
export const WALL_T = 0.3;     // m, wall thickness (the inner face stays on the room bounds)

/**
 * A room in a walkable world (src/world.js) carries `state.env`, its
 * neighbours as constraints (generate/world.js envFor):
 *   maxOut[wall]   how far that wall may move outward before it runs into
 *                  another room (Infinity when nothing is in the way)
 *   shared[wall]   true when it is the same wall as a neighbour's: it stays
 *                  put (so the doorway keeps connecting both rooms)
 * A lone room has no env: every reader treats that as no constraints.
 */
export const envOf = (state) => state.env ?? null;

export function createState({ width = 7.2, depth = 6.0, height = 3.0 } = {}) {
  return {
    bounds: { x0: -width / 2, x1: width / 2, z0: -depth / 2, z1: depth / 2 },
    height,
    walls: Object.fromEntries(WALLS.map((id) => [id, { locked: false, openings: [] }])),
    ceiling: { openings: [] }, // skylights, see skylightRects()
    ceilingLocked: false,
    // Who set the ceiling height: a wall id (that wall may change it again),
    // 'ceiling' (a ceiling step built it: walls leave the height alone), or null.
    ceilingBy: null,
  };
}

export const MAX_SKY = 2;

/** The ceiling's skylights ([] for states from before skylights). */
export const skylightsOf = (state) => state.ceiling?.openings ?? [];

/**
 * Skylights as world rectangles on the ceiling plane, for daylight / rendering:
 *   { x0, x1, z0, z1 (world x / z extents), y (= state.height), w (x size), d (z size), type }
 */
export function skylightRects(state) {
  return skylightsOf(state).map((o) => ({
    x0: o.x0, x1: o.x1, z0: o.z0, z1: o.z1, y: state.height,
    w: o.x1 - o.x0, d: o.z1 - o.z0, type: o.type || 'skylight',
    // (its key, for state.screens, is only built when asked: rectKey)
  }));
}

/**
 * An opening's identity, from where it is (openings have no ids): the same
 * opening in the same place has the same key, a moved or resized one a new
 * one. The openings layer keys its systems this way, and state.screens (how
 * much sky each system lets through, metrics.js) is keyed by it.
 */
export const openingKey = (wall, u0, u1, v0, v1) => `${wall}:${u0.toFixed(2)}:${u1.toFixed(2)}:${v0.toFixed(2)}:${v1.toFixed(2)}`;
export const skylightKey = (x0, x1, z0, z1, h) => `sky:${x0.toFixed(2)}:${x1.toFixed(2)}:${z0.toFixed(2)}:${z1.toFixed(2)}:${h.toFixed(2)}`;

/** The key of an openingRects / skylightRects entry (built on demand: the search makes thousands of rects). */
export const rectKey = (r) => (r.wall
  ? openingKey(r.wall, r.u0, r.u1, r.v0, r.v1)
  : skylightKey(Math.min(r.x0, r.x1), Math.max(r.x0, r.x1), Math.min(r.z0, r.z1), Math.max(r.z0, r.z1), r.y));

// Hand-written (the search clones a state per option; ~4x faster than structuredClone).
export function cloneState(s) {
  const walls = {};
  for (const id in s.walls) {
    const w = s.walls[id];
    walls[id] = { locked: w.locked, openings: w.openings.map((o) => ({ ...o })) };
  }
  const out = {
    bounds: { ...s.bounds }, height: s.height, walls,
    ceiling: { openings: skylightsOf(s).map((o) => ({ ...o })) },
    ceilingLocked: s.ceilingLocked, ceilingBy: s.ceilingBy ?? null,
  };
  if (s.env) out.env = s.env; // neighbours (read-only, shared)
  if (s.materials) out.materials = { ...s.materials }; // surface id -> material id (materials.js)
  if (s.screens) out.screens = s.screens; // how much sky each opening's system lets through (read-only, shared)
  return out;
}

/**
 * Clamp a wall's move range [dMin, dMax] by its neighbours (state.env): a
 * shared wall stays put, any other may move out only until it meets another
 * room. Staying put (0) stays inside the range.
 */
export function envRange(state, id, dMin, dMax) {
  const env = state.env;
  if (!env) return { dMin, dMax };
  if (env.shared?.[id]) return { dMin: 0, dMax: 0 };
  const out = env.maxOut?.[id];
  return { dMin, dMax: out == null ? dMax : Math.max(0, Math.min(dMax, out)) };
}

export function dims(state) {
  const { x0, x1, z0, z1 } = state.bounds;
  return { width: x1 - x0, depth: z1 - z0, height: state.height };
}

/**
 * Geometry of one wall in the current state.
 *   origin   world point at u = v = 0
 *   u        unit vector along the wall (left -> right from inside)
 *   normal   inward unit normal
 *   length   wall length (m)
 *   start, dir   a = start + dir * u  (a = absolute along-wall coordinate)
 *   out      +1 if moving the wall outward increases its bound, else -1
 *   bound    the bounds key this wall sits on
 */
export function wallFrame(state, id) {
  const { x0, x1, z0, z1 } = state.bounds;
  switch (id) {
    case 'north': return { id, origin: [x0, 0, z0], u: [1, 0, 0], normal: [0, 0, 1], length: x1 - x0, start: x0, dir: 1, out: -1, bound: 'z0', across: ['east', 'west'] };
    case 'east': return { id, origin: [x1, 0, z0], u: [0, 0, 1], normal: [-1, 0, 0], length: z1 - z0, start: z0, dir: 1, out: 1, bound: 'x1', across: ['north', 'south'] };
    case 'south': return { id, origin: [x1, 0, z1], u: [-1, 0, 0], normal: [0, 0, -1], length: x1 - x0, start: x1, dir: -1, out: 1, bound: 'z1', across: ['east', 'west'] };
    case 'west': return { id, origin: [x0, 0, z1], u: [0, 0, -1], normal: [1, 0, 0], length: z1 - z0, start: z1, dir: -1, out: -1, bound: 'x0', across: ['north', 'south'] };
    default: throw new Error(`unknown wall ${id}`);
  }
}

/** Absolute along-wall coordinate <-> wall-local u. */
export const aToU = (f, a) => (a - f.start) * f.dir;
export const uToA = (f, u) => f.start + f.dir * u;

/** An opening as a wall-local rectangle [u0, v0, u1, v1]. */
export function openingUV(f, o) {
  const ua = aToU(f, o.a0), ub = aToU(f, o.a1);
  return [Math.min(ua, ub), o.v0, Math.max(ua, ub), o.v1];
}

/** Build an opening record from wall-local u / v. */
export function openingFromUV(f, u0, v0, u1, v1, type = 'window') {
  const a = uToA(f, u0), b = uToA(f, u1);
  return { a0: Math.min(a, b), a1: Math.max(a, b), v0, v1, type };
}

/**
 * All openings as world-space rectangles for daylight / rendering:
 *   { wall, type, x, z (corner at u0, floor level), ux, uz (unit along wall),
 *     w (width), v0, v1 (bottom / top height) }
 */
export function openingRects(state) {
  const out = [];
  for (const id of WALLS) {
    const f = wallFrame(state, id);
    for (const o of state.walls[id].openings) {
      const [u0, v0, u1, v1] = openingUV(f, o);
      out.push({
        wall: id, type: o.type,
        x: f.origin[0] + f.u[0] * u0, z: f.origin[2] + f.u[2] * u0,
        ux: f.u[0], uz: f.u[2], w: u1 - u0, v0, v1,
        u0, u1, o, // (its key, for state.screens, is only built when asked: rectKey)
      });
    }
  }
  return out;
}

/**
 * Move a wall outward by d metres (negative = inward). Mutates `state`.
 * Searches never pull a wall in through a skylight (makeSpec limits dMin);
 * as a safety net, a skylight that would end up closer than LIMITS.corner
 * to a wall is dropped rather than left poking through it.
 */
export function moveWall(state, id, d) {
  const f = wallFrame(state, id);
  state.bounds[f.bound] += f.out * d;
  if (d < 0 && state.ceiling?.openings.length) {
    const b = state.bounds[f.bound], m = LIMITS.corner - 1e-6, k = f.bound[0]; // 'x' | 'z'
    state.ceiling.openings = state.ceiling.openings.filter((o) =>
      f.out < 0 ? o[`${k}0`] >= b + m : o[`${k}1`] <= b - m);
  }
}

/**
 * How far wall `id` may move along its normal by hand (d > 0 = outward), with
 * no per-step cap: the room stays within LIMITS.dimMin..dimMax, and pulling
 * it in stops LIMITS.corner short of every opening on the two walls it meets
 * and of every skylight (the same rules as makeSpec in genome.js, without
 * LIMITS.stepMax). Staying put (d = 0) is always inside the range.
 */
export function wallMoveRange(state, id) {
  const f = wallFrame(state, id);
  const { x0, x1, z0, z1 } = state.bounds;
  const L0 = f.bound[0] === 'z' ? z1 - z0 : x1 - x0;
  const b = state.bounds[f.bound], k = f.bound[0];
  let dMin = LIMITS.dimMin - L0;
  for (const nb of f.across) {
    for (const o of state.walls[nb].openings) dMin = Math.max(dMin, f.out < 0 ? b + LIMITS.corner - o.a0 : o.a1 + LIMITS.corner - b);
  }
  for (const o of skylightsOf(state)) dMin = Math.max(dMin, f.out < 0 ? b + LIMITS.corner - o[`${k}0`] : o[`${k}1`] + LIMITS.corner - b);
  dMin = Math.min(dMin, 0);
  return envRange(state, id, dMin, Math.max(LIMITS.dimMax - L0, 0));
}

export function centre(state) {
  const { x0, x1, z0, z1 } = state.bounds;
  return [(x0 + x1) / 2, (z0 + z1) / 2];
}
