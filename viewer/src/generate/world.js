import { WALLS, WALL_T, createState, cloneState } from './model.js';

/**
 * The walkable world (pure: no three.js, checked in scripts/check-engine.mjs).
 *
 * An endless flat plane holding axis-aligned rooms, each one a full design
 * state (model.js) in world coordinates. Rooms never overlap: two rooms are
 * at least one wall thickness (WALL_T) apart, and exactly WALL_T apart where
 * they share a wall. Built walls block walking except at their floor-level
 * openings; unbuilt (ghost) walls never block.
 *
 * Like chunks in a voxel game, space appears as you walk into it: step out of
 * the room you are in (through a doorway or a ghost wall) and you are either
 * in another room already there, or a fresh ghost room is spawned in the
 * next cell of the grid, aligned with and sharing the wall you crossed.
 * src/world.js keeps the rooms and decides when to switch; this file holds
 * the rules.
 */

export const WALK = {
  radius: 0.25,  // m, body radius against built walls
  sill: 0.05,    // m, an opening this close to the floor ...
  head: 1.9,     // m, ... at least this tall ...
  width: 0.6,    // m, ... and this wide can be walked through
  pad: WALL_T / 2, // m, you are in a room until you pass the middle of its wall
  minRoom: 1.2,  // m, a spawned room is at least this wide and deep
};
const EPS = 1e-6;
const SHARE = 0.01; // m, tolerance for "the same wall"
const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));

/** The wall on the other side of a shared wall. */
export const OPPOSITE = { north: 'south', south: 'north', east: 'west', west: 'east' };

/** The along-wall axis of a wall ('x' for north / south, 'z' for east / west). */
export const alongAxis = (id) => (id === 'north' || id === 'south' ? 'x' : 'z');

/** Can you walk through this opening (a doorway, or any opening down to the floor and tall enough)? */
export function isPassable(o) {
  return o.v0 <= WALK.sill && o.v1 >= WALK.head && Math.abs(o.a1 - o.a0) >= WALK.width - EPS;
}

/** Is p ({ x, z }) inside the room's interior, grown by pad? */
export function inside(state, p, pad = 0) {
  const b = state.bounds;
  return p.x >= b.x0 - pad && p.x <= b.x1 + pad && p.z >= b.z0 - pad && p.z <= b.z1 + pad;
}

/** The room (a record { state }) whose interior, grown by WALK.pad, holds p. */
export function roomAt(rooms, p, pad = WALK.pad) {
  return rooms.find((r) => inside(r.state, p, pad)) ?? null;
}

/**
 * The wall p has gone past (the one it is furthest beyond), with the
 * along-wall coordinate where it crossed, or null while p is inside.
 */
export function crossedWall(state, p) {
  const b = state.bounds;
  const over = { north: b.z0 - p.z, south: p.z - b.z1, west: b.x0 - p.x, east: p.x - b.x1 };
  let best = null;
  for (const id of WALLS) if (over[id] > 0 && (!best || over[id] > over[best])) best = id;
  return best ? { wall: best, a: alongAxis(best) === 'x' ? p.x : p.z } : null;
}

/**
 * Solid footprints (axis-aligned rectangles in x / z) of a room's built
 * walls, minus their walkable openings. A built wall runs WALL_T past each
 * end of the room, so corners are closed.
 */
export function wallSolids(state, T = WALL_T) {
  const out = [];
  const b = state.bounds;
  for (const id of WALLS) {
    const w = state.walls[id];
    if (!w.locked) continue;
    const ax = alongAxis(id);
    const s0 = (ax === 'x' ? b.x0 : b.z0) - T, s1 = (ax === 'x' ? b.x1 : b.z1) + T;
    const [c0, c1] = id === 'north' ? [b.z0 - T, b.z0] : id === 'south' ? [b.z1, b.z1 + T] : id === 'west' ? [b.x0 - T, b.x0] : [b.x1, b.x1 + T];
    const gaps = w.openings.filter(isPassable).map((o) => [Math.min(o.a0, o.a1), Math.max(o.a0, o.a1)]).sort((p, q) => p[0] - q[0]);
    const push = (lo, hi) => {
      if (hi - lo > EPS) out.push(ax === 'x' ? { x0: lo, x1: hi, z0: c0, z1: c1 } : { x0: c0, x1: c1, z0: lo, z1: hi });
    };
    let a = s0;
    for (const [g0, g1] of gaps) { push(a, g0); a = Math.max(a, g1); }
    push(a, s1);
  }
  return out;
}

/**
 * Move a body of radius r at p by d against solid rectangles, one axis at a
 * time (so it slides along walls). A rectangle you are already inside (a
 * wall was just built where you stand) never traps you.
 */
export function collide(p, d, solids, r = WALK.radius) {
  let x = p.x, z = p.z;
  let nx = x + d.x;
  for (const s of solids) {
    if (z <= s.z0 - r || z >= s.z1 + r || nx <= s.x0 - r || nx >= s.x1 + r) continue;
    if (x <= s.x0 - r + 1e-9) nx = s.x0 - r;
    else if (x >= s.x1 + r - 1e-9) nx = s.x1 + r;
  }
  x = nx;
  let nz = z + d.z;
  for (const s of solids) {
    if (x <= s.x0 - r || x >= s.x1 + r || nz <= s.z0 - r || nz >= s.z1 + r) continue;
    if (z <= s.z0 - r + 1e-9) nz = s.z0 - r;
    else if (z >= s.z1 + r - 1e-9) nz = s.z1 + r;
  }
  return { x, z: nz };
}

/** Are two room interiors closer than a wall thickness (they would overlap)? */
export function clash(a, b, T = WALL_T) {
  return a.x0 < b.x1 + T - SHARE && a.x1 > b.x0 - T + SHARE && a.z0 < b.z1 + T - SHARE && a.z1 > b.z0 - T + SHARE;
}

/**
 * Bounds of the ghost room to spawn when p has left room `from`: the next
 * cell of the grid in the direction you went (on each axis: the same span as
 * `from`, or the cell beyond it, size.width / size.depth long), so it lines up
 * with and shares the wall you crossed. Cut back where it would run into one
 * of `others` (records { state }), keeping you inside. null if it can't fit.
 */
export function spawnBounds(from, p, others, size, T = WALL_T) {
  const b = from.bounds;
  const span = (v, lo, hi, len) => (v > hi + T / 2 ? [hi + T, hi + T + len] : v < lo - T / 2 ? [lo - T - len, lo - T] : [lo, hi]);
  const [x0, x1] = span(p.x, b.x0, b.x1, size.width);
  const [z0, z1] = span(p.z, b.z0, b.z1, size.depth);
  const n = { x0, x1, z0, z1 };
  if (n.x0 === b.x0 && n.z0 === b.z0) return null; // p is not outside `from`
  const m = 0.3;
  const ref = { x: clamp(p.x, n.x0 + m, n.x1 - m), z: clamp(p.z, n.z0 + m, n.z1 - m) };
  for (let iter = 0; iter < 64; iter++) {
    const q = others.map((o) => o.state.bounds).find((q) => clash(n, q, T));
    if (!q) break;
    // Cut the side that keeps the most floor, with you still inside.
    const cuts = [
      ['x1', q.x0 - T, (v) => v < n.x1 && v >= ref.x + m],
      ['x0', q.x1 + T, (v) => v > n.x0 && v <= ref.x - m],
      ['z1', q.z0 - T, (v) => v < n.z1 && v >= ref.z + m],
      ['z0', q.z1 + T, (v) => v > n.z0 && v <= ref.z - m],
    ];
    let best = null, area = -1;
    for (const [k, v, ok] of cuts) {
      if (!ok(v)) continue;
      const c = { ...n, [k]: v };
      const a = (c.x1 - c.x0) * (c.z1 - c.z0);
      if (a > area) { area = a; best = c; }
    }
    if (!best) return null;
    Object.assign(n, best);
  }
  if (others.some((o) => clash(n, o.state.bounds, T))) return null;
  if (n.x1 - n.x0 < WALK.minRoom || n.z1 - n.z0 < WALK.minRoom) return null;
  return n;
}

/** A fresh ghost room with these bounds and height. */
export function ghostRoom(bounds, height) {
  const s = createState({ height });
  s.bounds = { ...bounds };
  return s;
}

/**
 * Walls of `state` that are the same wall as a neighbour's (records
 * { id, state }): { north: [{ id, wall, lo, hi }], ... }, lo / hi = the
 * stretch along the wall that both share.
 */
export function sharedWalls(state, others, T = WALL_T) {
  const b = state.bounds;
  const out = { north: [], east: [], south: [], west: [] };
  for (const o of others) {
    const q = o.state.bounds;
    const ox = Math.min(b.x1, q.x1) - Math.max(b.x0, q.x0);
    const oz = Math.min(b.z1, q.z1) - Math.max(b.z0, q.z0);
    const add = (wall, lo, hi) => out[wall].push({ id: o.id, wall: OPPOSITE[wall], lo, hi });
    if (ox > 0.05 && Math.abs(q.z1 - (b.z0 - T)) < SHARE) add('north', Math.max(b.x0, q.x0), Math.min(b.x1, q.x1));
    if (ox > 0.05 && Math.abs(q.z0 - (b.z1 + T)) < SHARE) add('south', Math.max(b.x0, q.x0), Math.min(b.x1, q.x1));
    if (oz > 0.05 && Math.abs(q.x1 - (b.x0 - T)) < SHARE) add('west', Math.max(b.z0, q.z0), Math.min(b.z1, q.z1));
    if (oz > 0.05 && Math.abs(q.x0 - (b.x1 + T)) < SHARE) add('east', Math.max(b.z0, q.z0), Math.min(b.z1, q.z1));
  }
  return out;
}

/**
 * The neighbours of a room as constraints (state.env, see model.js): how far
 * each wall may move out before it reaches another room, and which walls are
 * shared (those stay put).
 */
export function envFor(state, others, T = WALL_T) {
  const b = state.bounds;
  const maxOut = { north: Infinity, east: Infinity, south: Infinity, west: Infinity };
  for (const o of others) {
    const q = o.state.bounds;
    const overX = q.x0 < b.x1 + T - SHARE && q.x1 > b.x0 - T + SHARE; // in the way of north / south
    const overZ = q.z0 < b.z1 + T - SHARE && q.z1 > b.z0 - T + SHARE; // in the way of east / west
    if (overX && q.z1 <= b.z0 + SHARE) maxOut.north = Math.min(maxOut.north, Math.max(0, b.z0 - T - q.z1));
    if (overX && q.z0 >= b.z1 - SHARE) maxOut.south = Math.min(maxOut.south, Math.max(0, q.z0 - T - b.z1));
    if (overZ && q.x1 <= b.x0 + SHARE) maxOut.west = Math.min(maxOut.west, Math.max(0, b.x0 - T - q.x1));
    if (overZ && q.x0 >= b.x1 - SHARE) maxOut.east = Math.min(maxOut.east, Math.max(0, q.x0 - T - b.x1));
  }
  const sh = sharedWalls(state, others, T);
  const shared = Object.fromEntries(WALLS.map((id) => [id, sh[id].length > 0]));
  const spans = Object.fromEntries(WALLS.map((id) => [id, sh[id].map((x) => [x.lo, x.hi])]));
  return { maxOut, shared, spans };
}

/** Is along-wall coordinate a on a stretch of this wall shared with a neighbour (state.env)? */
export function inSharedSpan(state, wall, a) {
  const spans = state.env?.spans?.[wall];
  return !!spans && spans.some(([lo, hi]) => a >= lo - EPS && a <= hi + EPS);
}

/**
 * The openings of a wall as this room can show them: a shared wall carries
 * its taller neighbour's openings too, so anything above this room's ceiling
 * is cut off there (that part opens above this room's roof, to the outside),
 * and an opening entirely above it is not drawn on this side at all.
 */
export function openingsIn(state, wall) {
  const H = state.height;
  const list = state.walls[wall].openings;
  if (list.every((o) => o.v1 <= H + EPS)) return list;
  return list.filter((o) => o.v0 < H - 0.05).map((o) => (o.v1 > H ? { ...o, v1: H } : o));
}

/**
 * The cells you could step into next ("phantoms", like chunks about to load):
 * for every wall you can walk through (unbuilt, or built with a walkable
 * opening), the ghost room spawnBounds would make if you crossed it from p,
 * unless a room is already there. Exactly what World spawns, so a phantom
 * drawn ahead of you becomes the room you walk into without a change.
 *   others  the other rooms ({ id, state }); returns [{ wall, bounds }]
 */
export function phantomCells(state, p, others, size, T = WALL_T) {
  const b = state.bounds;
  const out = [];
  const beyond = WALK.pad + 0.1;
  for (const id of WALLS) {
    const w = state.walls[id];
    const ax = alongAxis(id);
    let a = ax === 'x' ? p.x : p.z;
    if (w.locked) {
      const doors = w.openings.filter(isPassable).map((o) => [Math.min(o.a0, o.a1), Math.max(o.a0, o.a1)]);
      if (!doors.length) continue;
      const near = doors.reduce((m, d) => (Math.abs(clamp(a, d[0], d[1]) - a) < Math.abs(clamp(a, m[0], m[1]) - a) ? d : m));
      a = clamp(a, near[0] + WALK.radius, Math.max(near[0] + WALK.radius, near[1] - WALK.radius));
    }
    const c = id === 'north' ? b.z0 - beyond : id === 'south' ? b.z1 + beyond : id === 'west' ? b.x0 - beyond : b.x1 + beyond;
    const q = ax === 'x' ? { x: a, z: c } : { x: c, z: a };
    if (roomAt(others, q)) continue;
    const nb = spawnBounds(state, q, others, size, T);
    if (nb && !out.some((o) => sameBounds(o.bounds, nb))) out.push({ wall: id, bounds: nb });
  }
  return out;
}

/**
 * A room as drawn next to phantom cells (only for drawing: env.shared and
 * env.spans also cover the stretches it shares with `cells`, records
 * { state }, so the reveals there are half deep and straight on both sides,
 * as they will be once a phantom is a room). maxOut (what the search and edge
 * editing obey) is untouched. Returns `state` itself when nothing is shared.
 */
export function withSpans(state, cells, T = WALL_T) {
  if (!cells.length) return state;
  const sh = sharedWalls(state, cells.map((c, i) => ({ id: -1 - i, state: c.state })), T);
  if (WALLS.every((id) => !sh[id].length)) return state;
  const env = state.env ?? { maxOut: { north: Infinity, east: Infinity, south: Infinity, west: Infinity }, shared: {}, spans: {} };
  const shared = { ...env.shared }, spans = { ...env.spans };
  for (const id of WALLS) {
    if (!sh[id].length) continue;
    shared[id] = true;
    spans[id] = [...(spans[id] ?? []), ...sh[id].map((x) => [x.lo, x.hi])];
  }
  return { ...state, env: { ...env, shared, spans } };
}

export const sameBounds = (a, b) => Math.abs(a.x0 - b.x0) < 1e-6 && Math.abs(a.x1 - b.x1) < 1e-6 && Math.abs(a.z0 - b.z0) < 1e-6 && Math.abs(a.z1 - b.z1) < 1e-6;

/**
 * Can this room take state `next` (an undo) without running into another
 * room? Rooms built since may stand where an older version of it reached.
 */
export function fitsAmong(next, others, T = WALL_T) {
  return !others.some((o) => clash(next.bounds, o.state.bounds, T));
}

const centreIn = (o, lo, hi) => {
  const c = (o.a0 + o.a1) / 2;
  return c >= lo - EPS && c <= hi + EPS;
};

/**
 * One side of a shared wall copied onto the other: `dst` keeps its openings
 * outside the shared stretch [lo, hi] and takes `src`'s inside it (openings
 * are in absolute along-wall coordinates, the same on both sides), and the
 * same built / unbuilt status. Returns a new wall record.
 */
export function mirrorWall(dst, src, lo, hi) {
  return {
    locked: src.locked,
    openings: [
      ...dst.openings.filter((o) => !centreIn(o, lo, hi)),
      ...src.openings.filter((o) => centreIn(o, lo, hi)).map((o) => ({ ...o })),
    ].sort((p, q) => Math.min(p.a0, p.a1) - Math.min(q.a0, q.a1)),
  };
}

const sameWall = (a, b) => a.locked === b.locked && JSON.stringify(a.openings) === JSON.stringify(b.openings);

/**
 * Bring the neighbours' side of every shared wall (or only `only`, a set of
 * wall ids) into `state`. A shared wall is built if any neighbour built it.
 * Returns `state` itself when nothing changes, else a new state.
 */
export function pullShared(state, others, only = null, T = WALL_T) {
  const sh = sharedWalls(state, others, T);
  let out = state;
  for (const id of WALLS) {
    if (!sh[id].length || (only && !only.has(id))) continue;
    let w = out.walls[id];
    let locked = false;
    for (const s of sh[id]) {
      const nb = others.find((o) => o.id === s.id).state.walls[s.wall];
      w = mirrorWall(w, nb, s.lo, s.hi);
      locked = locked || nb.locked;
    }
    w.locked = locked;
    if (sameWall(w, out.walls[id])) continue;
    if (out === state) out = cloneState(state);
    out.walls[id] = w;
  }
  return out;
}

/**
 * Push `state`'s side of every shared wall onto its neighbours. Returns
 * [{ id, state }] for the neighbours that changed (new state objects).
 */
export function pushShared(state, others, T = WALL_T) {
  const sh = sharedWalls(state, others, T);
  const changed = new Map();
  for (const id of WALLS) {
    for (const s of sh[id]) {
      const rec = others.find((o) => o.id === s.id);
      const cur = changed.get(s.id) ?? rec.state;
      const w = mirrorWall(cur.walls[s.wall], state.walls[id], s.lo, s.hi);
      if (sameWall(w, cur.walls[s.wall])) continue;
      const next = cur === rec.state ? cloneState(cur) : cur;
      next.walls[s.wall] = w;
      changed.set(s.id, next);
    }
  }
  return [...changed].map(([id, st]) => ({ id, state: st }));
}

/**
 * You walked through wall `wall` at along-wall coordinate a: the walkable
 * opening you used becomes a doorway (Grasshopper builds it as one, and the
 * feel search keeps it). Returns the same state when nothing changes.
 */
export function markDoorway(state, wall, a) {
  const w = state.walls[wall];
  if (!w.locked) return state;
  const i = w.openings.findIndex((o) => isPassable(o) && a >= Math.min(o.a0, o.a1) - 0.1 && a <= Math.max(o.a0, o.a1) + 0.1);
  if (i < 0 || w.openings[i].type === 'doorway') return state;
  const s = cloneState(state);
  s.walls[wall].openings[i].type = 'doorway';
  return s;
}

/** Shortest distance on the plane from p to a room's footprint (0 inside). */
export function distanceTo(state, p) {
  const b = state.bounds;
  const dx = Math.max(b.x0 - p.x, 0, p.x - b.x1);
  const dz = Math.max(b.z0 - p.z, 0, p.z - b.z1);
  return Math.hypot(dx, dz);
}
