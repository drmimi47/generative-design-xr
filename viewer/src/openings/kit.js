/**
 * Small shared tools for the opening systems (systems.js): seeded
 * randomness, smooth noise and a mesh builder. Plain arrays, no three.js.
 */

export function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
export const hash = (...n) => n.reduce((h, x) => Math.imul(h ^ (Math.floor(x * 9973) >>> 0), 2654435761) >>> 0, 0x9e3779b9);

/** Smooth 2D value noise in [-1, 1], seeded. */
export function noise2(seed) {
  const r = (i, j) => {
    let h = hash(seed, i, j);
    h ^= h >>> 13; h = Math.imul(h, 1274126177); h ^= h >>> 16;
    return (h >>> 0) / 2147483648 - 1;
  };
  const s = (t) => t * t * (3 - 2 * t);
  return (x, y) => {
    const i = Math.floor(x), j = Math.floor(y), fx = s(x - i), fy = s(y - j);
    const a = r(i, j), b = r(i + 1, j), c = r(i, j + 1), d = r(i + 1, j + 1);
    return a + (b - a) * fx + (c - a) * fy + (a - b - c + d) * fx * fy;
  };
}

export const lerp = (a, b, t) => a + (b - a) * t;
export const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));
export const smooth = (e0, e1, x) => { const t = clamp((x - e0) / (e1 - e0), 0, 1); return t * t * (3 - 2 * t); };
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const norm = (a) => { const l = Math.hypot(a[0], a[1], a[2]) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };

/** Flat-shaded triangles (double-sided in the material, so winding doesn't matter). */
export class Mesher {
  constructor() {
    this.pos = [];
    this.nor = [];
  }

  get triangles() {
    return this.pos.length / 9;
  }

  tri(a, b, c) {
    const n = norm(cross(sub(b, a), sub(c, a)));
    if (!Number.isFinite(n[0])) return;
    for (const p of [a, b, c]) { this.pos.push(p[0], p[1], p[2]); this.nor.push(n[0], n[1], n[2]); }
  }

  quad(a, b, c, d) {
    this.tri(a, b, c);
    this.tri(a, c, d);
  }

  /** A solid ring between an outer and an inner outline (same point count), in the plane z, `th` thick. */
  ring(outer, inner, z, th) {
    const n = outer.length, z0 = z - th / 2, z1 = z + th / 2;
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n;
      const [o0, o1, i0, i1] = [outer[i], outer[j], inner[i], inner[j]];
      this.quad([o0[0], o0[1], z0], [o1[0], o1[1], z0], [i1[0], i1[1], z0], [i0[0], i0[1], z0]);
      this.quad([o0[0], o0[1], z1], [o1[0], o1[1], z1], [i1[0], i1[1], z1], [i0[0], i0[1], z1]);
      this.quad([i0[0], i0[1], z0], [i1[0], i1[1], z0], [i1[0], i1[1], z1], [i0[0], i0[1], z1]); // the hole's side
    }
  }

  /** A box from corner p0 to p1 (axis-aligned in the local frame). */
  box(x0, y0, z0, x1, y1, z1) {
    const P = (x, y, z) => [x ? x1 : x0, y ? y1 : y0, z ? z1 : z0];
    this.quad(P(0, 0, 0), P(1, 0, 0), P(1, 1, 0), P(0, 1, 0));
    this.quad(P(0, 0, 1), P(1, 0, 1), P(1, 1, 1), P(0, 1, 1));
    this.quad(P(0, 0, 0), P(1, 0, 0), P(1, 0, 1), P(0, 0, 1));
    this.quad(P(0, 1, 0), P(1, 1, 0), P(1, 1, 1), P(0, 1, 1));
    this.quad(P(0, 0, 0), P(0, 1, 0), P(0, 1, 1), P(0, 0, 1));
    this.quad(P(1, 0, 0), P(1, 1, 0), P(1, 1, 1), P(1, 0, 1));
  }
}
