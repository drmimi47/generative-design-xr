/**
 * Renders each material (src/generate/materials.js) as a seamless, real-scale
 * texture tile for Rhino: the same joint lines, unit shading and surface
 * character the viewer's shader draws (surfaceMaterial.js matPattern /
 * unitTone / texTone), in the material's real colour (srgb()).
 *
 *   node scripts/make-textures.mjs
 *
 * Writes ../grasshopper/textures/<id>.png and textures.json, which ROOM (live
 * preview) and EXPORT 3DM (render materials) read. Each tile covers `size`
 * metres square (u along the wall, v up), chosen to hold whole units (bricks,
 * boards, panels ...) so it repeats without a seam; every spacing and noise
 * frequency is snapped to fit the tile, and every random choice wraps with it.
 * Rerun after changing a material's look.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateSync } from 'node:zlib';
import { MATERIALS, PATTERN as P, TEXTURE as X, srgb } from '../src/generate/materials.js';

const OUT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'grasshopper', 'textures');
const PX_PER_M = 400; // texel density (2.5 mm), capped so no tile passes MAX_PX
const MAX_PX = 1024;

/**
 * Tile size (m) per material: square (Rhino scales a texture by one repeat
 * size, the same along and up), holding whole units both ways: 8 bricks x
 * 24 courses, 3 blocks x 6 courses ...
 */
const TILE = {
  drywall: 1.2, concrete: 2.4, brick: 1.8, cmu: 1.2, stone: 1.8, timber: 2.4,
  clt: 2.4, steel: 2.0, bamboo: 0.8, mycelium: 1.0, earth: 2.4, hempcrete: 1.2,
};

/** How each finish renders in Rhino: shine and reflectivity, 0..1. */
const FINISH = {
  drywall: [0.05, 0], concrete: [0.05, 0], brick: [0, 0], cmu: [0, 0], stone: [0.1, 0],
  timber: [0.25, 0.02], clt: [0.2, 0.02], steel: [0.7, 0.3], bamboo: [0.3, 0.03],
  mycelium: [0, 0], earth: [0, 0], hempcrete: [0, 0],
};

// ---- the shader's helpers, in JS -----------------------------------------
const fract = (x) => x - Math.floor(x);
const mod = (x, n) => ((x % n) + n) % n;
const clamp = (x, a, b) => Math.min(b, Math.max(a, x));
const smooth = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
function hash12(x, y) {
  let a = fract(x * 0.1031), b = fract(y * 0.1031), c = fract(x * 0.1031);
  const d = a * b + b * c + c * a; // dot(p3, p3.yzx + 33.33) with the 33.33 folded in below
  const k = d + 33.33 * (a + b + c);
  a += k; b += k; c += k;
  return fract((a + b) * c);
}
const matHash = (n) => fract(Math.sin(n * 12.9898 + 4.1414) * 43758.5453);

/** Value noise on a lattice that wraps every (nx, ny) cells: seamless. */
function vnoiseP(x, y, nx, ny) {
  const ix = Math.floor(x), iy = Math.floor(y), fx = x - ix, fy = y - iy;
  const ux = fx * fx * (3 - 2 * fx), uy = fy * fy * (3 - 2 * fy);
  const h = (i, j) => hash12(mod(i, nx), mod(j, ny));
  const a = h(ix, iy), b = h(ix + 1, iy), c = h(ix, iy + 1), d = h(ix + 1, iy + 1);
  return (a + (b - a) * ux) * (1 - uy) + (c + (d - c) * ux) * uy;
}

function renderer(id, mat) {
  const TU = TILE[id], TV = TILE[id];
  const fit = (s, T) => T / Math.max(1, Math.round(T / s)); // a spacing that divides the tile
  const cells = (s, T) => Math.round(T / s);
  const [type, a0, b0, w, strength] = mat.pattern;
  const [tt, amount, unitAmt] = mat.tex;
  const ppm = Math.min(PX_PER_M, MAX_PX / Math.max(TU, TV));
  const fw = 1 / ppm; // metres per texel: the shader's fwidth

  // spacings snapped to the tile; a runs along u (x), b up v (y)
  const along = [P.boards, P.formwork, P.bond, P.ashlar, P.planks, P.clt, P.panels, P.culms].includes(type);
  const a = along ? fit(a0, TU) : fit(a0, TV);
  const b = type === P.clt ? fit(b0, TU) : fit(b0, TV);
  const na = cells(a, along ? TU : TV), nb = cells(b, type === P.clt ? TU : TV);
  const CLT_END = fit(1.8, TV);
  // noise at frequency f (cycles per m) on both axes, wrapped to the tile
  const noise = (u, v, fu, fv = fu, offV = 0) => {
    const nx = Math.max(1, Math.round(fu * TU)), ny = Math.max(1, Math.round(fv * TV));
    return vnoiseP((u / TU) * nx, (v / TV) * ny + offV, nx, ny);
  };
  const waveK = (2 * Math.PI * Math.max(1, Math.round((1.7 * TU) / (2 * Math.PI)))) / TU; // earth strata wobble

  const jl = (x, s, ww) => {
    const d = Math.abs(fract(x / s - 0.5) - 0.5) * s;
    return clamp((ww * 0.5 + fw * 0.5 - d) / fw, 0, 1) * Math.min(1, ww / fw);
  };
  const coursed = (u, v, irregular) => {
    const row = Math.floor(v / b);
    const shift = irregular ? matHash(mod(row, nb)) * a : mod(row, 2) * 0.5 * a;
    return Math.max(jl(v, b, w), jl(u + shift, a, w));
  };
  const earthY = (u, v) => v + 0.025 * Math.sin(u * waveK + 3 * matHash(mod(Math.floor(v / a), na)));

  function pattern(u, v) {
    switch (type) {
      case P.boards: return jl(u, a, w);
      case P.formwork: {
        const j = Math.max(jl(u, a, w), jl(v, b, w));
        const qx = (fract(u / 0.6) - 0.5) * 0.6, qy = (fract(v / 0.6) - 0.5) * 0.6;
        const tie = 1 - smooth(0.011, 0.011 + fw * 1.5, Math.hypot(qx, qy));
        return Math.max(j, tie * 0.8);
      }
      case P.bond: return coursed(u, v, false);
      case P.ashlar: return coursed(u, v, true);
      case P.planks: {
        const col = mod(Math.floor(u / a), na);
        return Math.max(jl(u, a, w), jl(v + matHash(col) * b, b, w));
      }
      case P.clt: {
        const col = mod(Math.floor(u / a), na);
        const lam = Math.max(jl(u, a, w * 0.6), jl(v + matHash(col) * CLT_END, CLT_END, w * 0.6)) * 0.4;
        return Math.max(lam, jl(u, b, w * 2));
      }
      case P.panels: return Math.max(jl(u, a, w), jl(v, b, w));
      case P.culms: {
        const col = mod(Math.floor(u / a), na);
        return Math.max(jl(u, a, w), jl(v + matHash(col) * b, b, w * 1.5) * 0.7);
      }
      case P.strata: return Math.max(jl(earthY(u, v), a, w) * 0.6, jl(v, b, w * 2));
      default: return 0;
    }
  }
  function unitTone(u, v) {
    if (type === P.bond || type === P.ashlar) {
      const row = Math.floor(v / b);
      const shift = type === P.ashlar ? matHash(mod(row, nb)) * a : mod(row, 2) * 0.5 * a;
      return hash12(mod(Math.floor((u + shift) / a), na), mod(row, nb)) * 2 - 1;
    }
    if (type === P.planks || type === P.clt || type === P.culms) return hash12(mod(Math.floor(u / a), na), 7) * 2 - 1;
    if (type === P.panels) return hash12(mod(Math.floor(u / a), na), mod(Math.floor(v / b), nb)) * 2 - 1;
    if (type === P.formwork) return hash12(mod(Math.floor(u / a), na), mod(Math.floor(v / b), nb) + 3) * 2 - 1;
    return 0;
  }
  function texTone(u, v) {
    switch (tt) {
      case X.mottle: return (noise(u, v, 1.4) - 0.5) * 1.6 + (noise(u, v, 7) - 0.5) * 0.8;
      case X.grain: {
        const col = mod(Math.floor(u / a), na);
        const g = noise(u, v, 55, 1.6, col * 9.1);
        return (g - 0.5) * 2 + (noise(u, v, 160, 3) - 0.5) * 0.8;
      }
      case X.brushed: return (noise(u, v, 70, 0.7) - 0.5) * 2;
      case X.culm: { const x = fract(u / a) * 2 - 1; return 0.7 - 2 * x * x; }
      case X.strata: {
        const y = earthY(u, v);
        return (hash12(mod(Math.floor(y / a), na), 5) * 2 - 1) * 1.3 + (noise(u, v, 9) - 0.5) * 0.6;
      }
      case X.blotch: return (noise(u, v, 3.5) - 0.5) * 1.6 + (noise(u, v, 14) - 0.5) * 0.7;
      case X.speckle: return (noise(u, v, 45) - 0.5) * 2.4 + (noise(u, v, 4) - 0.5) * 0.4;
      default: return 0;
    }
  }

  const toLin = (c) => { c /= 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };
  const toSrgb = (c) => {
    c = clamp(c, 0, 1);
    return Math.round(255 * (c <= 0.0031308 ? c * 12.92 : 1.055 * c ** (1 / 2.4) - 0.055));
  };
  const base = srgb(mat).map(toLin);
  const joint = mat.joint === 'light' ? [0.62, 0.6, 0.56] : base.map((c) => c * 0.4);

  const W = Math.round(TU * ppm), H = Math.round(TV * ppm);
  return {
    size: [TU, TV], W, H,
    pixel(i, j) { // image row 0 is the top of the tile (v = TV)
      const u = ((i + 0.5) / W) * TU, v = TV * (1 - (j + 0.5) / H);
      const pat = pattern(u, v) * strength;
      const tone = amount * texTone(u, v) + unitAmt * unitTone(u, v);
      const k = clamp(1 + tone, 0.4, 1.6);
      return base.map((c, n) => toSrgb(c * k * (1 - pat) + joint[n] * pat));
    },
  };
}

// ---- PNG (RGB, 8 bit) ----------------------------------------------------
const CRC = new Int32Array(256).map((_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c;
});
function crc32(buf) {
  let c = -1;
  for (const byte of buf) c = CRC[(c ^ byte) & 255] ^ (c >>> 8);
  return (c ^ -1) >>> 0;
}
function chunk(type, data) {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(data.length, 0);
  head.write(type, 4, 'ascii');
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), data])));
  return Buffer.concat([head, data, crc]);
}
function png(W, H, pixel) {
  const raw = Buffer.alloc((W * 3 + 1) * H);
  for (let j = 0; j < H; j++) {
    const row = j * (W * 3 + 1); // filter byte 0, then RGB
    for (let i = 0; i < W; i++) raw.set(pixel(i, j), row + 1 + i * 3);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(W, 0);
  ihdr.writeUInt32BE(H, 4);
  ihdr.set([8, 2, 0, 0, 0], 8);
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0)),
  ]);
}

mkdirSync(OUT, { recursive: true });
const index = {};
for (const [id, mat] of Object.entries(MATERIALS)) {
  const r = renderer(id, mat);
  const file = `${id}.png`;
  const bytes = png(r.W, r.H, r.pixel);
  writeFileSync(join(OUT, file), bytes);
  const [shine, reflect] = FINISH[id];
  index[id] = { name: mat.name, file, size: r.size, color: srgb(mat), shine, reflect };
  console.log(`${id.padEnd(10)} ${r.W}x${r.H}px  ${r.size[0]} x ${r.size[1]} m  ${(bytes.length / 1024).toFixed(0)} KB`);
}
writeFileSync(join(OUT, 'textures.json'), `${JSON.stringify(index, null, 2)}\n`);
console.log(`wrote ${Object.keys(index).length} textures to ${OUT}`);

// --preview <file.png>: every material over a 2.4 m square, tiled, to check seams and scale
const at = process.argv.indexOf('--preview');
if (at > 0) {
  const ids = Object.keys(MATERIALS), cols = 4, cell = 300, gap = 6, ppm = cell / 2.4;
  const tiles = ids.map((id) => {
    const r = renderer(id, MATERIALS[id]);
    const px = []; // cache the tile once
    for (let j = 0; j < r.H; j++) for (let i = 0; i < r.W; i++) px.push(r.pixel(i, j));
    return { r, px };
  });
  const W = cols * (cell + gap), H = Math.ceil(ids.length / cols) * (cell + gap);
  writeFileSync(process.argv[at + 1], png(W, H, (x, y) => {
    const n = Math.floor(y / (cell + gap)) * cols + Math.floor(x / (cell + gap));
    const cx = x % (cell + gap), cy = y % (cell + gap);
    if (n >= ids.length || cx >= cell || cy >= cell) return [255, 255, 255];
    const { r, px } = tiles[n];
    const u = (cx + 0.5) / ppm, v = (cy + 0.5) / ppm;
    const i = Math.floor(((u % r.size[0]) / r.size[0]) * r.W), j = Math.floor(((v % r.size[1]) / r.size[1]) * r.H);
    return px[j * r.W + i];
  }));
  console.log(`preview: ${process.argv[at + 1]} (${ids.join(', ')})`);
}
