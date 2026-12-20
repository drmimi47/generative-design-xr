import { dims, openingRects, skylightRects } from './model.js';
import { TAU, reflected, transmittance } from './metrics.js';
import { CELLS, cellLines } from './targets.js';

/**
 * The feel field: how the room feels from where you stand, looking where you
 * look. It drives the always-on dial at the bottom of the screen.
 *
 * Rays leave your eyes in RAYS directions around you, weighted toward your
 * gaze. Each ray is scored on the same two drivers as the feel pad:
 *   light  vertical daylight factor at your eyes facing that way (the share
 *          of sky light arriving from that direction; exact view factor of
 *          every opening and skylight, as in metrics.js, plus the reflected
 *          part).
 *          Measured against 2.5 %, a little above the 2 % that makes a desk
 *          read as daylit. Until the room has an opening the light axis reads
 *          neutral ("unresolved").
 *   space  how far you can see that way (seeing out through an opening adds
 *          an outlook bonus) and the ceiling over you, against the room as you
 *          found it from where you started.
 * Each ray lands somewhere on the 3 x 3 feel plane (Brighter right, Roomier
 * up). The dial's contour is a rose of those rays: every part of your view
 * that leans one way grows a lobe toward that feel. Neutral is a circle.
 *
 * Pure (no three.js), so Node can check it.
 */

export const RES = 64; // contour samples around the dial
const RAYS = 24;
const OUTLOOK = 6; // m added to the depth when a ray sees out through an opening
const L_REF = 2.5; // % vertical daylight at the eyes that reads neutral
const KAPPA = 4.5; // lobe width (von Mises concentration)
const GAIN = 1.5;
const DEAD = 0.08; // ignore tiny leanings, so neutral stays a calm circle
const TWO_PI = Math.PI * 2;

// ------------------------------------------------------------ dial + amount
// Dial radii in the dial's own units (1 = its outer edge); feelDial.js draws
// with these. A neutral contour sits at R0; reach 1 is RMAX. The hollow (IN)
// is small: just room for the facing arrow, so the gradient fills the dial.
export const DIAL_R = { IN: 0.19, ZERO: 0.46, MAX: 0.92 };
/**
 * On the pad, how far out you point sets how strong the change is: amount 1
 * just outside the hollow (IN) .. 10 at the outer ring (MAX); 5 is the
 * calibrated one-step default. Inside the hollow there is no amount (null):
 * that is "same feel, new take".
 */
export const AMOUNT = { min: 1, max: 10, default: 5 };
export const clampAmount = (a) => Math.min(AMOUNT.max, Math.max(AMOUNT.min, Number.isFinite(a) ? a : AMOUNT.default));
export function amountAt(rho) {
  if (rho < DIAL_R.IN) return null;
  return clampAmount(AMOUNT.min + ((AMOUNT.max - AMOUNT.min) * (rho - DIAL_R.IN)) / (DIAL_R.MAX - DIAL_R.IN));
}
export const amountRadius = (amount) =>
  DIAL_R.IN + ((clampAmount(amount) - AMOUNT.min) / (AMOUNT.max - AMOUNT.min)) * (DIAL_R.MAX - DIAL_R.IN);

// ------------------------------------------------------------ geometry
/** One edge of Lambert's contour integral for a horizontal receiver normal (nx, 0, nz). */
function edge(ax, ay, az, bx, by, bz, nx, nz) {
  const cx = ay * bz - az * by;
  const cy = az * bx - ax * bz;
  const cz = ax * by - ay * bx;
  const cn = Math.sqrt(cx * cx + cy * cy + cz * cz);
  if (cn < 1e-9) return 0;
  return ((nx * cx + nz * cz) / cn) * Math.atan2(cn, ax * bx + ay * by + az * bz);
}

/**
 * View factor from a vertical receiver at (ex, ey, ez) facing (nx, 0, nz) to a
 * vertical opening (see model.openingRects). The opening is first clipped to
 * the half-space in front of the receiver.
 */
export function viewFactorV(ex, ey, ez, nx, nz, r) {
  const d0 = (r.x - ex) * nx + (r.z - ez) * nz; // signed distance of the u = 0 edge
  const du = r.ux * nx + r.uz * nz;
  let u0 = 0, u1 = r.w;
  if (Math.abs(du) < 1e-9) {
    if (d0 <= 0) return 0;
  } else {
    const uc = -d0 / du;
    if (du > 0) u0 = Math.max(u0, uc);
    else u1 = Math.min(u1, uc);
    if (u1 - u0 < 1e-6) return 0;
  }
  const ax = r.x + r.ux * u0 - ex, az = r.z + r.uz * u0 - ez;
  const bx = r.x + r.ux * u1 - ex, bz = r.z + r.uz * u1 - ez;
  const yl = r.v0 - ey, yh = r.v1 - ey;
  const s =
    edge(ax, yl, az, bx, yl, bz, nx, nz) +
    edge(bx, yl, bz, bx, yh, bz, nx, nz) +
    edge(bx, yh, bz, ax, yh, az, nx, nz) +
    edge(ax, yh, az, ax, yl, az, nx, nz);
  return Math.abs(s) / TWO_PI;
}

/**
 * View factor from a vertical receiver at (ex, ey, ez) facing (nx, 0, nz) to a
 * skylight (a horizontal rectangle { x0, x1, z0, z1, y } above the eye). The
 * rectangle is clipped to the half-space in front of the receiver (a line in
 * the ceiling plane), leaving a convex polygon of up to 5 corners, and
 * Lambert's contour integral runs round it, exactly as for wall openings.
 */
export function viewFactorSkyV(ex, ey, ez, nx, nz, s) {
  const y = s.y - ey;
  if (y <= 1e-6) return 0;
  const P = [[s.x0 - ex, s.z0 - ez], [s.x1 - ex, s.z0 - ez], [s.x1 - ex, s.z1 - ez], [s.x0 - ex, s.z1 - ez]];
  const Q = [];
  for (let i = 0; i < 4; i++) {
    const a = P[i], b = P[(i + 1) % 4];
    const da = a[0] * nx + a[1] * nz, db = b[0] * nx + b[1] * nz;
    if (da > 0) Q.push(a);
    if ((da > 0) !== (db > 0)) {
      const t = da / (da - db);
      Q.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
    }
  }
  if (Q.length < 3) return 0;
  let sum = 0;
  for (let i = 0; i < Q.length; i++) {
    const a = Q[i], b = Q[(i + 1) % Q.length];
    sum += edge(a[0], y, a[1], b[0], y, b[1], nx, nz);
  }
  return Math.abs(sum) / TWO_PI;
}

/** Distance from (ex, ez) along (dx, dz) to the room boundary, plus the outlook bonus. */
function depth(state, ex, ey, ez, dx, dz) {
  const { x0, x1, z0, z1 } = state.bounds;
  const tx = dx > 1e-9 ? (x1 - ex) / dx : dx < -1e-9 ? (x0 - ex) / dx : Infinity;
  const tz = dz > 1e-9 ? (z1 - ez) / dz : dz < -1e-9 ? (z0 - ez) / dz : Infinity;
  const t = Math.max(0.3, Math.min(tx, tz));
  const wall = tx < tz ? (dx > 0 ? 'east' : 'west') : dz > 0 ? 'south' : 'north';
  const a = wall === 'north' || wall === 'south' ? ex + dx * t : ez + dz * t;
  for (const o of state.walls[wall].openings) {
    if (a >= o.a0 && a <= o.a1 && ey >= o.v0 && ey <= o.v1) return t + OUTLOOK;
  }
  return t;
}

// ------------------------------------------------------------ field
const weight = (theta) => 0.12 + 0.88 * ((1 + Math.cos(theta)) / 2) ** 3;
// The headline lean only looks where you look (about +-40 deg).
const focus = (theta) => ((1 + Math.cos(theta)) / 2) ** 8;

/** Shared per-state work (openings, reflected light, light confidence). */
function prep(state) {
  const rects = openingRects(state);
  const skies = skylightRects(state);
  for (const r of rects) r.t = transmittance(state, r); // a system in it lets less through (metrics.js)
  for (const k of skies) k.t = transmittance(state, k);
  let glazed = 0, roof = 0, open = 0;
  for (const r of rects) { glazed += r.t * r.w * (r.v1 - r.v0); open += r.w * (r.v1 - r.v0); }
  for (const k of skies) { roof += k.t * k.w * k.d; open += k.w * k.d; }
  return {
    rects,
    skies,
    irc: rects.length || skies.length ? reflected(state, glazed, roof) : 0,
    // No openings yet: there is no daylight to judge, so light stays neutral.
    confidence: Math.min(1, open / 1.0),
  };
}

function clampEye(state, eye) {
  const { x0, x1, z0, z1 } = state.bounds;
  return {
    x: Math.min(x1 - 0.1, Math.max(x0 + 0.1, eye.x)),
    y: Math.min(state.height - 0.1, Math.max(0.2, eye.y)),
    z: Math.min(z1 - 0.1, Math.max(z0 + 0.1, eye.z)),
  };
}

/**
 * The reference "neutral": the room as you found it, from where you started.
 * Call once at load with the spawn eye + yaw.
 */
export function feelReference(state, eye, yaw) {
  const e = clampEye(state, eye);
  let sw = 0, sl = 0;
  for (let j = 0; j < RAYS; j++) {
    const th = (TWO_PI * j) / RAYS;
    const w = weight(th);
    const dx = -Math.sin(yaw + th), dz = -Math.cos(yaw + th);
    sl += w * Math.log(depth(state, e.x, e.y, e.z, dx, dz));
    sw += w;
  }
  return { depth: Math.exp(sl / sw), height: dims(state).height };
}

/**
 * Feel samples + dial contour for `state` seen from `eye` (x, y, z) looking
 * along `yaw` (three.js camera yaw: forward = (-sin yaw, 0, -cos yaw)).
 *   reach      Float32Array(RES), 0 (neutral) .. 1 (strongest), around the
 *              feel plane starting at Brighter and turning toward Roomier
 *   mean       [light, space] in -1..1, the lean of what you look at
 *   ahead      { df, depth } straight ahead (daylight % at the eyes, metres)
 *   resolved   false while the room has no openings (light unknown)
 */
export function feelField(state, eye, yaw, ref, pre = prep(state)) {
  const e = clampEye(state, eye);
  const h = state.height;
  const heightTerm = 0.6 * Math.log(h / ref.height);
  const L = new Float32Array(RAYS), S = new Float32Array(RAYS), W = new Float32Array(RAYS);
  let sw = 0, sf = 0, mL = 0, mS = 0;
  let ahead = null;
  for (let j = 0; j < RAYS; j++) {
    const th = (TWO_PI * j) / RAYS;
    const dx = -Math.sin(yaw + th), dz = -Math.cos(yaw + th);
    let f = 0;
    for (const r of pre.rects) f += r.t * viewFactorV(e.x, e.y, e.z, dx, dz, r);
    for (const k of pre.skies) f += k.t * viewFactorSkyV(e.x, e.y, e.z, dx, dz, k);
    const dfv = 100 * TAU * f + pre.irc;
    const d = depth(state, e.x, e.y, e.z, dx, dz);
    L[j] = pre.confidence * Math.tanh(Math.log((dfv + 0.3) / (L_REF + 0.3)) / 1.2);
    S[j] = Math.tanh((Math.log(d / ref.depth) + heightTerm) / 0.9);
    W[j] = weight(th);
    sw += W[j];
    const fw = focus(th);
    sf += fw;
    mL += fw * L[j];
    mS += fw * S[j];
    if (j === 0) ahead = { df: dfv, depth: d };
  }

  // Rose of the rays on the feel plane.
  const reach = new Float32Array(RES);
  for (let j = 0; j < RAYS; j++) {
    const m = Math.max(0, Math.min(1, Math.hypot(L[j], S[j])) - DEAD) / (1 - DEAD);
    if (m <= 0) continue;
    const a = Math.atan2(S[j], L[j]);
    const k = (W[j] / sw) * m;
    for (let i = 0; i < RES; i++) {
      reach[i] += k * Math.exp(KAPPA * (Math.cos((TWO_PI * i) / RES - a) - 1));
    }
  }
  for (let i = 0; i < RES; i++) reach[i] = Math.min(1, reach[i] * GAIN);

  return { reach, mean: [mL / sf, mS / sf], ahead, resolved: pre.confidence > 0.05 };
}

/** The pad cell a feel vector leans toward, or null when it is near neutral. */
export function leaning([l, s], threshold = 0.16) {
  if (Math.hypot(l, s) < threshold) return null;
  const k = ((Math.round(Math.atan2(s, l) / (Math.PI / 4)) % 8) + 8) % 8;
  const dir = [[1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0], [-1, -1], [0, -1], [1, -1]][k];
  return CELLS.find((c) => c.light === dir[0] && c.space === dir[1]);
}

/** Angle of a pad cell on the dial (radians, Brighter = 0, Roomier = pi / 2). */
export const cellAngle = (c) => Math.atan2(c.space, c.light);

/**
 * Lowest reach the ghost can show: its tip may come in to the hollow (amount
 * 1 sits just outside it, well inside the neutral ring). feelDial.js stores
 * the ghost row with this offset.
 */
export const GHOST_LO = (DIAL_R.IN - DIAL_R.ZERO) / (DIAL_R.MAX - DIAL_R.ZERO);
const SECTOR = Math.PI / 8; // half a pad sector
const BLEND = Math.PI / 6; // how far past the sector the ghost eases back into the contour

/**
 * The dashed ghost on the pad: the request drawn on the dial. Across the
 * hovered sector it IS the amount arc (its reach there is exactly the radius
 * you point at, `rho` in dial units, or the radius of `amount`), so it moves
 * with the pointer continuously, in or out, even inside the current colour;
 * past the sector's edges it eases back into the current contour (`reach`),
 * so everything the pick doesn't ask about keeps its shape. The centre cell
 * has no lobe.
 */
export function ghostReach(reach, cell, amount = AMOUNT.default, rho = null) {
  const out = Float32Array.from(reach);
  if (!cell.light && !cell.space) return out;
  const a = cellAngle(cell);
  const r = Math.min(DIAL_R.MAX, Math.max(DIAL_R.IN, rho ?? amountRadius(amount)));
  const tip = (r - DIAL_R.ZERO) / (DIAL_R.MAX - DIAL_R.ZERO);
  for (let i = 0; i < RES; i++) {
    const t = (TWO_PI * i) / RES - a;
    const off = Math.abs(Math.atan2(Math.sin(t), Math.cos(t))) - SECTOR;
    const x = off <= 1e-6 ? 0 : Math.min(1, off / BLEND);
    const w = 1 - x * x * (3 - 2 * x); // 1 across the sector, smooth to 0 past it
    out[i] = reach[i] + (tip - reach[i]) * w;
  }
  return out;
}

export { prep as feelPrep };
