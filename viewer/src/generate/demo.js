import { WALLS, WALL_T, LIMITS, createState, wallFrame, openingFromUV } from './model.js';
import { clash } from './world.js';

/**
 * Three connected rooms, every wall and ceiling built, different every time:
 * random sizes and heights, doorways between them at random places, and a
 * random mix of windows (bands, tall slots, floor-level openings,
 * clerestories) and skylights. Everything stays within the app's limits
 * (model.js LIMITS), so the dial, edges and the generative rooms all work.
 *
 *            +---------------+-------------+
 *            |               |             |
 *            |       A       D      B      |   B east of A, C south of A
 *            |               |             |   (sizes and offsets vary)
 *            +-----D---------+-------------+
 *            |      C      |                   D = doorway (both sides of the shared wall)
 *            +-------------+
 *
 * Shared walls sit one wall thickness apart (world.js), and each doorway is
 * on both sides of its wall, at the same place. No windows on a shared wall
 * (the other side is a room).
 *   R   random in [0, 1) (seeded in the engine checks)
 */
export function demoRooms(R = Math.random) {
  const T = WALL_T;
  const snap = (x) => Math.round(x / 0.15) * 0.15;
  const pick = (lo, hi) => snap(lo + R() * (hi - lo));
  const room = (x0, x1, z0, z1, height) => {
    const s = createState({ height });
    s.bounds = { x0, x1, z0, z1 };
    for (const id of WALLS) s.walls[id].locked = true; // built
    s.ceilingLocked = true;
    s.ceilingBy = 'ceiling';
    return s;
  };

  // ---- three rooms that fit together
  let A, B, C;
  for (let tries = 0; tries < 50; tries++) {
    const Aw = pick(4.8, 9.6), Ad = pick(4.2, 8.4);
    A = room(-Aw / 2, Aw / 2, -Ad / 2, Ad / 2, pick(2.7, 4.2));
    // B shares A's east wall over at least 1.8 m.
    const Bw = pick(3.6, 7.8), Bd = pick(3.6, 8.4);
    const bz0 = pick(A.bounds.z0 - Bd + 1.8, A.bounds.z1 - 1.8);
    B = room(A.bounds.x1 + T, A.bounds.x1 + T + Bw, bz0, bz0 + Bd, pick(2.7, 4.2));
    // C shares A's south wall over at least 1.8 m.
    const Cw = pick(3.6, 8.4), Cd = pick(3.6, 7.8);
    const cx0 = pick(A.bounds.x0 - Cw + 1.8, A.bounds.x1 - 1.8);
    C = room(cx0, cx0 + Cw, A.bounds.z1 + T, A.bounds.z1 + T + Cd, pick(2.7, 4.2));
    if (!clash(B.bounds, C.bounds)) break;
  }

  // ---- doorways, on both sides of each shared wall
  const door = (s1, w1, s2, w2, lo, hi) => {
    const width = Math.min(pick(0.9, 1.6), hi - lo - 0.6);
    const a0 = Math.min(hi - 0.3 - width, Math.max(lo + 0.3, snap(lo + 0.3 + R() * Math.max(0, hi - lo - 0.6 - width)))); // on the grid, never closer than 0.3 m to a corner
    const head = Math.min(pick(2.1, 2.7), s1.height - LIMITS.headGap, s2.height - LIMITS.headGap);
    for (const [s, w] of [[s1, w1], [s2, w2]]) s.walls[w].openings.push({ a0, a1: a0 + width, v0: 0, v1: head, type: 'doorway' });
  };
  door(A, 'east', B, 'west', Math.max(A.bounds.z0, B.bounds.z0), Math.min(A.bounds.z1, B.bounds.z1));
  door(A, 'south', C, 'north', Math.max(A.bounds.x0, C.bounds.x0), Math.min(A.bounds.x1, C.bounds.x1));
  const shared = new Map([[A, ['east', 'south']], [B, ['west']], [C, ['north']]]);

  // ---- windows: 0..2 per outside wall, of a random kind
  const kinds = [
    (H) => ({ w: [1.8, 4.8], v0: pick(0.6, 1.0), v1: pick(H - 0.6, H - 0.25) }),   // a band
    (H) => ({ w: [0.6, 1.2], v0: pick(0, 0.45), v1: pick(H - 0.5, H - 0.25) }),    // a tall slot
    (H) => ({ w: [1.2, 3.0], v0: 0, v1: pick(2.1, H - 0.25) }),                     // floor-level, walkable
    (H) => ({ w: [1.8, 5.4], v0: pick(H - 1.3, H - 1.0), v1: H - 0.25 }),          // a clerestory
  ];
  /**
   * Is it outside behind this stretch of wall (u0..u1)? A window may only
   * open where no other room stands within 2 m behind it (it would look
   * straight at that room's wall).
   */
  const outside = (s, id, u0, u1) => {
    const f = wallFrame(s, id);
    const pt = (u, d) => [f.origin[0] + f.u[0] * u - f.normal[0] * d, f.origin[2] + f.u[2] * u - f.normal[2] * d];
    const pts = [pt(u0, 0), pt(u1, 0), pt(u0, 2), pt(u1, 2)];
    const box = { x0: Math.min(...pts.map((p) => p[0])), x1: Math.max(...pts.map((p) => p[0])), z0: Math.min(...pts.map((p) => p[1])), z1: Math.max(...pts.map((p) => p[1])) };
    return [A, B, C].every((o) => o === s || box.x1 <= o.bounds.x0 + 1e-6 || box.x0 >= o.bounds.x1 - 1e-6 || box.z1 <= o.bounds.z0 + 1e-6 || box.z0 >= o.bounds.z1 - 1e-6);
  };
  for (const s of [A, B, C]) {
    const H = s.height;
    let any = false;
    for (const id of WALLS) {
      if (shared.get(s).includes(id)) continue;
      const L = wallFrame(s, id).length;
      let u = 0.3 + R() * 0.6;
      const n = Math.floor(R() * 3);
      for (let k = 0; k < n; k++) {
        const kind = kinds[Math.floor(R() * kinds.length)](H);
        const w = Math.min(pick(...kind.w), L - 0.3 - u);
        if (w < 0.6) break;
        const v1 = Math.min(kind.v1, H - LIMITS.headGap), v0 = Math.max(0, Math.min(kind.v0, v1 - 0.6));
        if (outside(s, id, u, u + w)) {
          s.walls[id].openings.push(openingFromUV(wallFrame(s, id), u, v0, u + w, v1, 'window'));
          any = true;
        }
        u += w + 0.3 + R() * 1.2;
        if (u > L - 0.9) break;
      }
    }
    // Every room gets at least one window (on a wall with the outside behind it).
    if (!any) {
      for (const id of WALLS) {
        if (shared.get(s).includes(id)) continue;
        const L = wallFrame(s, id).length, u1 = Math.min(L - 0.6, 3.0);
        if (u1 - 0.6 < 0.6 || !outside(s, id, 0.6, u1)) continue;
        s.walls[id].openings.push(openingFromUV(wallFrame(s, id), 0.6, 0.9, u1, H - 0.4, 'window'));
        break;
      }
    }
    // 0..2 skylights, apart from each other and the walls.
    const { x0, x1, z0, z1 } = s.bounds;
    const want = Math.floor(R() * 3);
    for (let k = 0, made = 0; k < 10 && made < want; k++) {
      const w = pick(0.9, 2.4), d = pick(0.9, 2.4);
      if (x1 - x0 < w + 1.2 || z1 - z0 < d + 1.2) continue;
      const sx = snap(x0 + 0.6 + R() * (x1 - x0 - 1.2 - w)), sz = snap(z0 + 0.6 + R() * (z1 - z0 - 1.2 - d));
      const r = { x0: sx, x1: sx + w, z0: sz, z1: sz + d, type: 'skylight' };
      if (r.x0 < x0 + 0.3 || r.x1 > x1 - 0.3 || r.z0 < z0 + 0.3 || r.z1 > z1 - 0.3) continue;
      if (s.ceiling.openings.some((o) => !(r.x1 + 0.6 <= o.x0 || o.x1 + 0.6 <= r.x0 || r.z1 + 0.6 <= o.z0 || o.z1 + 0.6 <= r.z0))) continue;
      s.ceiling.openings.push(r);
      made++;
    }
  }
  return [A, B, C];
}
