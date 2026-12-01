import { rng, hash, noise2, lerp, clamp, smooth, Mesher } from './kit.js';

/**
 * Parametric opening systems, the kind usually built in Grasshopper: each
 * one fills an opening (a window or a skylight) with a screen, blades or a
 * grid, from a handful of genes (each 0..1). Pure geometry, in the opening's
 * own frame:
 *
 *   x  across the opening (-a .. a)
 *   y  up the opening (-b .. b)     (for a skylight: across its other side)
 *   z  through it: 0 = the room-side face of the wall or ceiling, negative =
 *      into the wall and out; nothing comes into the room (z <= 0.02)
 *
 * The opening context: { a, b, T (wall thickness), sky (bool), seed,
 * sun: the direction towards the sun in this frame, eye: where you stand,
 * in this frame (or null) }.
 *
 * Every system responds to the room: attractors follow where you stand
 * (genes "follow"), blades turn with the sun ("sun").
 */

const TAU = Math.PI * 2;

/** The intersection of a polygon with the half plane n . p <= c. */
function clipPoly(poly, nx, ny, c) {
  const out = [];
  for (let i = 0; i < poly.length; i++) {
    const p = poly[i], q = poly[(i + 1) % poly.length];
    const dp = nx * p[0] + ny * p[1] - c, dq = nx * q[0] + ny * q[1] - c;
    if (dp <= 0) out.push(p);
    if ((dp <= 0) !== (dq <= 0)) { const t = dp / (dp - dq); out.push([p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t]); }
  }
  return out;
}
const rectPoly = (a, b) => [[-a, -b], [a, -b], [a, b], [-a, b]];
const clipToRect = (poly, a, b) => [[1, 0, a], [-1, 0, a], [0, 1, b], [0, -1, b]].reduce((p, [nx, ny, c]) => (p.length ? clipPoly(p, nx, ny, c) : p), poly);
const centroid = (poly) => poly.reduce((s, p) => [s[0] + p[0] / poly.length, s[1] + p[1] / poly.length], [0, 0]);
const shrink = (poly, k) => { const c = centroid(poly); return poly.map((p) => [c[0] + (p[0] - c[0]) * k, c[1] + (p[1] - c[1]) * k]); };

/** Where the attractor sits: its own place, pulled towards you by `follow`. */
function attractor(g, ctx) {
  const own = [lerp(-ctx.a, ctx.a, g.ax), lerp(-ctx.b, ctx.b, g.ay)];
  if (!ctx.eye) return own;
  const eye = [clamp(ctx.eye[0], -ctx.a, ctx.a), clamp(ctx.eye[1], -ctx.b, ctx.b)];
  return [lerp(own[0], eye[0], g.follow), lerp(own[1], eye[1], g.follow)];
}

// ----------------------------------------------------- Attractor perforation
/** A plate perforated on a grid; holes grow towards an attractor (that can follow you). */
function perforation(g, ctx, m) {
  const s = lerp(0.12, 0.34, g.spacing);
  const nx = Math.max(2, Math.round((2 * ctx.a) / s)), ny = Math.max(2, Math.round((2 * ctx.b) / s));
  const cw = (2 * ctx.a) / nx, ch = (2 * ctx.b) / ny;
  const at = attractor(g, ctx), reach = Math.hypot(ctx.a, ctx.b) * lerp(0.5, 1.6, g.reach);
  const z = ctx.sky ? -ctx.T * 0.6 : -ctx.T * 0.5, th = 0.025;
  const K = 16;
  for (let i = 0; i < nx; i++) {
    for (let j = 0; j < ny; j++) {
      const cx = -ctx.a + (i + 0.5) * cw, cy = -ctx.b + (j + 0.5) * ch;
      const near = 1 - smooth(0, reach, Math.hypot(cx - at[0], cy - at[1]));
      const open = clamp(lerp(g.size * 0.5, 0.15 + g.size * 0.8, g.invert > 0.5 ? 1 - near : near), 0.06, 0.94);
      const r = (Math.min(cw, ch) / 2) * open;
      const outer = [], inner = [];
      for (let k = 0; k < K; k++) {
        const t = (k / K) * TAU, c = Math.cos(t), sn = Math.sin(t);
        const f = Math.min((cw / 2) / Math.max(1e-6, Math.abs(c)), (ch / 2) / Math.max(1e-6, Math.abs(sn)));
        outer.push([cx + c * f, cy + sn * f]);
        inner.push([cx + c * r, cy + sn * r]);
      }
      m.ring(outer, inner, z, th);
    }
  }
}

// ------------------------------------------------------------ Voronoi screen
/** A screen of irregular cells, denser towards one side; each cell framed, its opening drifting. */
function voronoi(g, ctx, m) {
  const area = 4 * ctx.a * ctx.b;
  const n = Math.max(4, Math.round(lerp(10, 46, g.count) * Math.sqrt(area / 2)));
  const R = rng(hash(ctx.seed, 11)), N = noise2(hash(ctx.seed, 12));
  const pts = [];
  for (let i = 0; i < n; i++) {
    let u = R(), v = R();
    // Denser towards one side: across the opening, or (dir) up it.
    if (g.dir < 0.5) u **= 1 + g.gradient * 2; else v **= 1 + g.gradient * 2;
    let x = lerp(-ctx.a, ctx.a, u), y = lerp(-ctx.b, ctx.b, v);
    const cell = Math.sqrt(area / n);
    x += N(i * 1.7 + g.drift * 4, 0.3) * cell * 0.45; // the cells drift as the genes change
    y += N(i * 1.3 - g.drift * 4, 2.1) * cell * 0.45;
    pts.push([clamp(x, -ctx.a * 0.98, ctx.a * 0.98), clamp(y, -ctx.b * 0.98, ctx.b * 0.98)]);
  }
  const z = ctx.sky ? -ctx.T * 0.6 : -ctx.T * 0.5, th = lerp(0.03, 0.14, g.depth);
  for (let i = 0; i < n; i++) {
    let poly = rectPoly(ctx.a, ctx.b);
    const p = pts[i];
    for (let j = 0; j < n && poly.length; j++) {
      if (j === i) continue;
      const q = pts[j], nx = q[0] - p[0], ny = q[1] - p[1];
      poly = clipPoly(poly, nx, ny, (nx * (p[0] + q[0])) / 2 + (ny * (p[1] + q[1])) / 2);
    }
    if (poly.length < 3) continue;
    const k = lerp(0.45, 0.88, g.openness) * (0.92 + 0.08 * N(i, g.drift * 3));
    m.ring(poly, shrink(poly, k), z, th);
  }
}

// ------------------------------------------------------ Kinetic folding panels
/** Hexagonal units whose petals fold open or shut (like a kinetic mashrabiya), opening most at the attractor. */
function kinetic(g, ctx, m) {
  const r = lerp(0.12, 0.34, g.size), w = Math.sqrt(3) * r, h = 1.5 * r;
  const at = attractor(g, ctx), reach = Math.hypot(ctx.a, ctx.b) * lerp(0.5, 1.5, g.reach);
  const z0 = ctx.sky ? -ctx.T * 0.4 : -ctx.T * 0.3;
  for (let row = -Math.ceil(ctx.b / h) - 1; row <= Math.ceil(ctx.b / h) + 1; row++) {
    for (let col = -Math.ceil(ctx.a / w) - 1; col <= Math.ceil(ctx.a / w) + 1; col++) {
      const cx = col * w + (row % 2 ? w / 2 : 0), cy = row * h;
      let hex = Array.from({ length: 6 }, (_, k) => [cx + r * Math.cos((k / 6) * TAU + Math.PI / 6), cy + r * Math.sin((k / 6) * TAU + Math.PI / 6)]);
      hex = clipToRect(hex, ctx.a, ctx.b);
      if (hex.length < 3) continue;
      const near = 1 - smooth(0, reach, Math.hypot(cx - at[0], cy - at[1]));
      const open = clamp(lerp(g.open * 0.6, 0.2 + g.open * 0.75, near), 0.05, 0.9);
      const fold = lerp(0.02, 0.22, g.fold) * (1 - open * 0.6);
      const inner = shrink(hex, open);
      // The petals: from each edge of the unit, folded out towards its opening.
      for (let k = 0; k < hex.length; k++) {
        const k1 = (k + 1) % hex.length;
        m.quad([hex[k][0], hex[k][1], z0], [hex[k1][0], hex[k1][1], z0], [inner[k1][0], inner[k1][1], z0 - fold], [inner[k][0], inner[k][1], z0 - fold]);
      }
    }
  }
  // A thin frame around the whole screen.
  m.ring(rectPoly(ctx.a, ctx.b), rectPoly(ctx.a - 0.03, ctx.b - 0.03), z0, 0.04);
}

// -------------------------------------------------------------- Rotating fins
/**
 * Blades across the opening, each turned by its own angle: a base angle, a
 * twist along its length, a wave across the set, and the sun (blades turn to
 * cut it). Vertical fins, or (louvers) horizontal blades.
 */
function blades(g, ctx, m, horizontal) {
  const L = horizontal ? ctx.a : ctx.b, W = horizontal ? ctx.b : ctx.a;
  const sp = lerp(0.12, 0.42, g.spacing), n = Math.max(2, Math.round((2 * W) / sp));
  const depth = lerp(0.12, 0.6, g.depth), th = 0.025;
  // The sun, seen across the blades: the angle that cuts it.
  const sx = horizontal ? ctx.sun[1] : ctx.sun[0], sz = ctx.sun[2];
  const sunAng = Math.atan2(sx, Math.max(0.05, -sz)) || 0;
  const segs = 10;
  for (let i = 0; i < n; i++) {
    const c = -W + ((i + 0.5) * 2 * W) / n;
    const sec = [];
    for (let k = 0; k <= segs; k++) {
      const t = -L + (k * 2 * L) / segs;
      // (never past 70 degrees: a blade always points out, never into the room)
      const ang = clamp(lerp(-1, 1, g.angle) * 0.9 + (g.twist - 0.5) * 1.6 * (t / L)
        + g.wave * 0.7 * Math.sin(g.phase * TAU + (c / Math.max(W, 0.3)) * 2.4)
        + g.sun * 0.8 * sunAng, -1.22, 1.22);
      const ex = Math.sin(ang) * depth, ez = -Math.cos(ang) * depth;
      const nx = Math.cos(ang) * th, nz = Math.sin(ang) * th;
      const base = -0.04;
      // The blade's two faces (front and back), from its inner edge to its outer edge.
      sec.push([[c - nx, t, base - nz], [c + ex - nx, t, base + ez - nz], [c + nx, t, base + nz], [c + ex + nx, t, base + ez + nz]]);
    }
    const P = (p) => (horizontal ? [p[1], p[0], p[2]] : p);
    for (let k = 0; k < segs; k++) {
      const A = sec[k], B = sec[k + 1];
      m.quad(P(A[0]), P(A[1]), P(B[1]), P(B[0]));
      m.quad(P(A[2]), P(A[3]), P(B[3]), P(B[2]));
      m.quad(P(A[1]), P(A[3]), P(B[3]), P(B[1])); // the outer edge
    }
  }
}

// ----------------------------------------------------------- Waffle grid
/** Two sets of deep crossing ribs in a skylight (or a window), their depth rising and falling in waves. */
function waffle(g, ctx, m) {
  const sp = lerp(0.14, 0.45, g.spacing), depth = lerp(0.08, ctx.sky ? 0.5 : 0.28, g.depth);
  const rot = g.rotate * (Math.PI / 2), th = 0.03;
  for (const fam of [0, 1]) {
    const ang = rot + fam * (Math.PI / 2), d = [Math.cos(ang), Math.sin(ang)], p = [-d[1], d[0]];
    const ext = Math.hypot(ctx.a, ctx.b);
    for (let o = -ext + sp / 2; o < ext; o += sp) {
      // The rib's line, clipped to the opening.
      let t0 = -ext, t1 = ext;
      for (const [ax, lim] of [[0, ctx.a], [1, ctx.b]]) {
        const base = o * p[ax], dir = d[ax];
        if (Math.abs(dir) < 1e-9) { if (Math.abs(base) > lim) { t0 = 1; t1 = 0; } continue; }
        const ta = (-lim - base) / dir, tb = (lim - base) / dir;
        t0 = Math.max(t0, Math.min(ta, tb)); t1 = Math.min(t1, Math.max(ta, tb));
      }
      if (t1 - t0 < 0.05) continue;
      const segs = Math.max(2, Math.ceil((t1 - t0) / 0.1));
      for (let k = 0; k < segs; k++) {
        const ta = lerp(t0, t1, k / segs), tb = lerp(t0, t1, (k + 1) / segs);
        const hA = depth * (0.55 + 0.45 * Math.sin(g.phase * TAU + ta * lerp(1, 6, g.curve))), hB = depth * (0.55 + 0.45 * Math.sin(g.phase * TAU + tb * lerp(1, 6, g.curve)));
        const xA = o * p[0] + ta * d[0], yA = o * p[1] + ta * d[1], xB = o * p[0] + tb * d[0], yB = o * p[1] + tb * d[1];
        const ox = p[0] * th / 2, oy = p[1] * th / 2;
        for (const s of [-1, 1]) {
          m.quad([xA + s * ox, yA + s * oy, -0.02], [xB + s * ox, yB + s * oy, -0.02], [xB + s * ox, yB + s * oy, -0.02 - hB], [xA + s * ox, yA + s * oy, -0.02 - hA]);
        }
        m.quad([xA - ox, yA - oy, -0.02 - hA], [xB - ox, yB - oy, -0.02 - hB], [xB + ox, yB + oy, -0.02 - hB], [xA + ox, yA + oy, -0.02 - hA]);
      }
    }
  }
}

// ------------------------------------------------------------------ registry
/** genes: [id, low quality, high quality] (each 0..1). */
export const SYSTEMS = {
  perforation: {
    name: 'Attractor perforation', gen: perforation, wall: true, sky: true,
    genes: [['spacing', 'Fine', 'Coarse'], ['size', 'Pinholes', 'Wide holes'], ['reach', 'Tight', 'Spread'], ['follow', 'Fixed', 'Follows you'], ['ax', 'Left', 'Right'], ['ay', 'Low', 'High'], ['invert', 'Open near', 'Closed near']],
  },
  voronoi: {
    name: 'Voronoi screen', gen: voronoi, wall: true, sky: true,
    genes: [['count', 'Few cells', 'Many cells'], ['openness', 'Solid', 'Open'], ['gradient', 'Even', 'Graded'], ['depth', 'Thin', 'Deep'], ['drift', 'Still', 'Drifted'], ['dir', 'Graded across', 'Graded up']],
  },
  kinetic: {
    name: 'Kinetic folding panels', gen: kinetic, wall: true, sky: true,
    genes: [['size', 'Small units', 'Large units'], ['open', 'Shut', 'Open'], ['fold', 'Flat', 'Deep folds'], ['reach', 'Tight', 'Spread'], ['follow', 'Fixed', 'Follows you'], ['ax', 'Left', 'Right'], ['ay', 'Low', 'High']],
  },
  fins: {
    name: 'Rotating fins', gen: (g, c, m) => blades(g, c, m, false), wall: true, sky: false,
    genes: [['spacing', 'Dense', 'Sparse'], ['depth', 'Shallow', 'Deep'], ['angle', 'Turned left', 'Turned right'], ['twist', 'Twist one way', 'Twist other'], ['wave', 'Even', 'Waving'], ['phase', 'Wave start', 'Wave end'], ['sun', 'Ignore sun', 'Track sun']],
  },
  louvers: {
    name: 'Horizontal louvers', gen: (g, c, m) => blades(g, c, m, true), wall: true, sky: false,
    genes: [['spacing', 'Dense', 'Sparse'], ['depth', 'Shallow', 'Deep'], ['angle', 'Tilted down', 'Tilted up'], ['twist', 'Twist one way', 'Twist other'], ['wave', 'Even', 'Waving'], ['phase', 'Wave start', 'Wave end'], ['sun', 'Ignore sun', 'Track sun']],
  },
  waffle: {
    name: 'Waffle grid', gen: waffle, wall: false, sky: true,
    genes: [['spacing', 'Tight', 'Open'], ['depth', 'Shallow', 'Deep'], ['rotate', 'Square', 'Diagonal'], ['curve', 'Long waves', 'Short waves'], ['phase', 'Wave start', 'Wave end']],
  },
};
export const systemIds = Object.keys(SYSTEMS);
export const systemsFor = (sky) => systemIds.filter((id) => (sky ? SYSTEMS[id].sky : SYSTEMS[id].wall));

const gauss = (R) => Math.sqrt(-2 * Math.log(Math.max(1e-9, R()))) * Math.cos(TAU * R());

/** A fresh opening genome: a system that fits (wall or skylight) and its genes. */
export function freshGenome(sky, R = Math.random) {
  const list = systemsFor(sky);
  const system = list[Math.floor(R() * list.length)];
  const g = {};
  for (const [id] of SYSTEMS[system].genes) g[id] = lerp(0.2, 0.8, R());
  return { system, g };
}

/** The next generation: every gene drifts; now and then the opening takes up another system. */
export function mutate(gen, sky, R = Math.random, { rate = 0.12, switchRate = 0.15 } = {}) {
  if (R() < switchRate) return freshGenome(sky, R);
  const g = { ...gen.g };
  for (const [id] of SYSTEMS[gen.system].genes) g[id] = clamp(g[id] + gauss(R) * rate, 0, 1);
  if (R() < 0.35) {
    const [id] = SYSTEMS[gen.system].genes[Math.floor(R() * SYSTEMS[gen.system].genes.length)];
    g[id] = clamp(g[id] + (R() < 0.5 ? -1 : 1) * lerp(0.25, 0.45, R()), 0, 1);
  }
  return { system: gen.system, g };
}

/** Genes part way from one generation to the next (same system). */
export const blend = (a, b, t) => ({ system: b.system, g: Object.fromEntries(Object.keys(b.g).map((k) => [k, lerp(a.g[k] ?? b.g[k], b.g[k], t)])) });

/** Build one opening's system: { pos, nor } in the opening's frame. */
export function build(gen, ctx) {
  const m = new Mesher();
  SYSTEMS[gen.system].gen(gen.g, ctx, m);
  return m;
}
