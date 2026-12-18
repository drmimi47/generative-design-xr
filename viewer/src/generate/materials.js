/**
 * Materials: what each surface of the room is made of, chosen by hand.
 *
 * Each material carries:
 *   rho      visible-light reflectance (0..1): the share of light its surface
 *            bounces back. It feeds the BRE split-flux reflected component in
 *            metrics.js, so a material really changes the daylight score: the
 *            same windows give a brighter room in white drywall than in brick.
 *            Values are typical figures from lighting handbooks (CIBSE LG10,
 *            IES), for the usual interior face of each material.
 *   hue      the material's real colour (sRGB), drawn toned down to the
 *            project's matte clay look by `sat` (see tint()).
 *   pattern  the joint lines, in metres (surfaceMaterial.js matPattern):
 *            brick coursing, block bond, board joints, formwork ...
 *   tex      the surface's character (surfaceMaterial.js matTone):
 *            [texture, amount, unit]: a texture (wood grain, concrete
 *            mottling ...) at `amount`, plus `unit`: how much each brick,
 *            board or panel differs in shade from the next.
 *   joint    'light' for mortar joints lighter than the units (brick, stone),
 *            else the joints are drawn as darker lines.
 *   feel     four qualities, each 0..1 between two words (QUALITIES).
 *
 * A surface with no material keeps the project's original neutral values
 * (R_AVG / R_FW / R_CW in metrics.js), so rooms without materials score
 * exactly as before.
 *
 * Plain data (no three.js) so the generative engine and the Node checks can
 * read it.
 */

/** The surfaces a material can go on. */
export const SURFACES = ['north', 'east', 'south', 'west', 'floor', 'ceiling'];
export const WALL_SURFACES = ['north', 'east', 'south', 'west'];

/** Each quality: [id, word at 0, word at 1]. */
export const QUALITIES = [
  ['warmth', 'Cool', 'Warm'],
  ['finish', 'Raw', 'Refined'],
  ['mass', 'Light', 'Heavy'],
  ['origin', 'Industrial', 'Natural'],
];

// Ids shared with the shader (surfaceMaterial.js matPattern / matTone).
export const PATTERN = {
  none: 0, boards: 1, formwork: 2, bond: 3, ashlar: 4, planks: 5,
  clt: 6, panels: 7, culms: 8, strata: 9,
};
export const TEXTURE = {
  none: 0, mottle: 1, grain: 2, brushed: 3, culm: 4, strata: 5, blotch: 6, speckle: 7,
};

/**
 * The catalogue, in the order the panel lists it.
 * pattern: [type, a, b, joint width (m), strength 0..1]
 * tex:     [texture, amount, unit variation]
 */
export const MATERIALS = {
  drywall: {
    name: 'Drywall', note: 'gypsum board, white paint',
    rho: 0.8, hue: '#f4f2ee', sat: 0.3,
    pattern: [PATTERN.boards, 1.2, 0, 0.003, 0.3],
    tex: [TEXTURE.none, 0, 0],
    feel: { warmth: 0.5, finish: 0.95, mass: 0.25, origin: 0.3 },
  },
  concrete: {
    name: 'Concrete', note: 'exposed, board-formed',
    rho: 0.35, hue: '#a9aba8', sat: 0.4,
    pattern: [PATTERN.formwork, 1.2, 2.4, 0.005, 0.7],
    tex: [TEXTURE.mottle, 0.22, 0],
    feel: { warmth: 0.15, finish: 0.3, mass: 0.9, origin: 0.15 },
  },
  brick: {
    name: 'Brick', note: 'red clay, running bond',
    rho: 0.2, hue: '#b04e32', sat: 0.75,
    pattern: [PATTERN.bond, 0.225, 0.075, 0.012, 0.85],
    tex: [TEXTURE.speckle, 0.1, 0.24], joint: 'light',
    feel: { warmth: 0.75, finish: 0.35, mass: 0.8, origin: 0.55 },
  },
  cmu: {
    name: 'CMU', note: 'concrete block, exposed',
    rho: 0.3, hue: '#8f8d86', sat: 0.4,
    pattern: [PATTERN.bond, 0.4, 0.2, 0.012, 0.75],
    tex: [TEXTURE.speckle, 0.28, 0.08],
    feel: { warmth: 0.25, finish: 0.1, mass: 0.75, origin: 0.15 },
  },
  stone: {
    name: 'Stone', note: 'limestone, coursed ashlar',
    rho: 0.45, hue: '#dcc9a2', sat: 0.6,
    pattern: [PATTERN.ashlar, 0.6, 0.3, 0.01, 0.7],
    tex: [TEXTURE.speckle, 0.12, 0.16],
    feel: { warmth: 0.45, finish: 0.4, mass: 1.0, origin: 0.85 },
  },
  timber: {
    name: 'Timber', note: 'oak boards on stud, drywall behind',
    rho: 0.35, hue: '#a8683a', sat: 0.75,
    pattern: [PATTERN.planks, 0.14, 2.4, 0.004, 0.6],
    tex: [TEXTURE.grain, 0.3, 0.2],
    feel: { warmth: 0.9, finish: 0.6, mass: 0.3, origin: 0.85 },
  },
  clt: {
    name: 'CLT', note: 'cross-laminated spruce, exposed',
    rho: 0.5, hue: '#e8c78e', sat: 0.7,
    pattern: [PATTERN.clt, 0.16, 2.4, 0.004, 0.55],
    tex: [TEXTURE.grain, 0.2, 0.1],
    feel: { warmth: 0.85, finish: 0.75, mass: 0.45, origin: 0.8 },
  },
  steel: {
    name: 'Steel', note: 'galvanised panels',
    rho: 0.4, hue: '#7c8a97', sat: 0.75,
    pattern: [PATTERN.panels, 1.0, 2.0, 0.008, 0.75],
    tex: [TEXTURE.brushed, 0.22, 0.06],
    feel: { warmth: 0.05, finish: 0.7, mass: 0.6, origin: 0.0 },
  },
  bamboo: {
    name: 'Bamboo', note: 'split culms, natural',
    rho: 0.45, hue: '#cdb25e', sat: 0.75,
    pattern: [PATTERN.culms, 0.07, 0.4, 0.004, 0.6],
    tex: [TEXTURE.culm, 0.35, 0.12],
    feel: { warmth: 0.85, finish: 0.55, mass: 0.15, origin: 0.95 },
  },
  mycelium: {
    name: 'Mycelium', note: 'grown blocks, bio-based',
    rho: 0.6, hue: '#efe5cb', sat: 0.6,
    pattern: [PATTERN.bond, 0.5, 0.25, 0.008, 0.3],
    tex: [TEXTURE.blotch, 0.3, 0.04],
    feel: { warmth: 0.7, finish: 0.25, mass: 0.05, origin: 1.0 },
  },
  earth: {
    name: 'Rammed earth', note: 'compacted soil, bio-based',
    rho: 0.3, hue: '#c07a4e', sat: 0.7,
    pattern: [PATTERN.strata, 0.11, 0.6, 0.004, 0.45],
    tex: [TEXTURE.strata, 0.32, 0],
    feel: { warmth: 0.8, finish: 0.2, mass: 0.95, origin: 0.95 },
  },
  hempcrete: {
    name: 'Hempcrete', note: 'hemp-lime blocks, bio-based',
    rho: 0.55, hue: '#cdcaa9', sat: 0.65,
    pattern: [PATTERN.bond, 0.6, 0.3, 0.008, 0.35],
    tex: [TEXTURE.speckle, 0.32, 0.05],
    feel: { warmth: 0.65, finish: 0.45, mass: 0.35, origin: 0.9 },
  },
};

export const MATERIAL_IDS = Object.keys(MATERIALS);

// ----------------------------------------------------------------- climate
/**
 * How each material behaves thermally, each 0..1 (a simple, explainable
 * model, not a simulation):
 *   mass   thermal mass: stores heat and gives it back hours later
 *   insul  insulation: slows heat flowing through the wall
 *   damp   copes with humid air: breathable, resists mould and rot
 */
export const PROPS = {
  drywall: { mass: 0.2, insul: 0.2, damp: 0.2 },
  concrete: { mass: 0.9, insul: 0.1, damp: 0.5 },
  brick: { mass: 0.8, insul: 0.2, damp: 0.7 },
  cmu: { mass: 0.7, insul: 0.2, damp: 0.5 },
  stone: { mass: 1.0, insul: 0.1, damp: 0.7 },
  timber: { mass: 0.3, insul: 0.5, damp: 0.5 },
  clt: { mass: 0.45, insul: 0.65, damp: 0.5 },
  steel: { mass: 0.3, insul: 0.0, damp: 0.4 },
  bamboo: { mass: 0.15, insul: 0.3, damp: 0.9 },
  mycelium: { mass: 0.1, insul: 0.85, damp: 0.2 },
  earth: { mass: 0.95, insul: 0.25, damp: 0.45 },
  hempcrete: { mass: 0.35, insul: 0.8, damp: 0.85 },
};

/**
 * Typical wall assembly thickness (m) for each material, as Grasshopper
 * builds it (ROOM, outward from the interior face): one brick, one block,
 * a CLT panel, a stud wall with boards ... A surface with no material keeps
 * the definition's own wall thickness. The viewer itself draws every wall at
 * WALL_T (model.js).
 */
export const THICKNESS = {
  drywall: 0.15, concrete: 0.25, brick: 0.215, cmu: 0.2, stone: 0.4, timber: 0.2,
  clt: 0.16, steel: 0.15, bamboo: 0.12, mycelium: 0.3, earth: 0.45, hempcrete: 0.3,
};

/**
 * A material's real colour (its `hue`), sRGB 0..255, for Rhino's display and
 * render materials. (The viewer's tint() is tuned for its own dark,
 * daylight-only lighting, and reads washed out as a plain colour.)
 */
export function srgb(mat) {
  const h = mat.hue.replace('#', '');
  return [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16));
}

/**
 * Each climate rewards some properties (weights sum to 1). `light` is the
 * opposite of mass: a light room cools fast once the sun is down, which a
 * hot-humid climate (warm nights, no cool air to store) needs.
 */
export const CLIMATES = {
  hotDry: { name: 'Hot-dry', note: 'big day–night swings, dry air', weights: { mass: 0.6, insul: 0.2, damp: 0.2 } },
  hotHumid: { name: 'Hot-humid', note: 'warm nights, damp air', weights: { light: 0.4, damp: 0.5, insul: 0.1 } },
  temperate: { name: 'Temperate', note: 'mild, with seasons', weights: { insul: 0.4, mass: 0.3, damp: 0.3 } },
  cold: { name: 'Cold', note: 'long heating season', weights: { insul: 0.7, mass: 0.2, damp: 0.1 } },
};
export const CLIMATE_IDS = Object.keys(CLIMATES);
export const CLIMATE_DEFAULT = 'temperate';

const FACTOR = {
  mass: { good: 'holds heat (thermal mass)', poor: 'little thermal mass' },
  light: { good: 'cools fast at night', poor: 'holds heat into the night' },
  insul: { good: 'insulates', poor: 'little insulation' },
  damp: { good: 'handles humidity', poor: 'sensitive to damp' },
};
const value = (p, f) => (f === 'light' ? 1 - p.mass : p[f]);

export function fitBand(score) {
  score = Math.round(score * 100) / 100; // the band agrees with the % shown
  if (score >= 0.6) return 'Good';
  if (score >= 0.4) return 'Fair';
  return 'Poor';
}

/**
 * How well material `id` suits climate `cid`: { score 0..1, band, good, poor }.
 * `good` names the property that helps most here, `poor` the one that costs
 * most (null when nothing costs much).
 */
export function climateFit(id, cid) {
  const p = PROPS[id], w = CLIMATES[cid]?.weights;
  if (!p || !w) return null;
  let score = 0, best = null, bestV = -1, worst = null, worstV = 0.08;
  for (const [f, wt] of Object.entries(w)) {
    const v = value(p, f);
    score += wt * v;
    if (wt * v > bestV) { bestV = wt * v; best = f; }
    if (wt * (1 - v) > worstV) { worstV = wt * (1 - v); worst = f; }
  }
  return { score, band: fitBand(score), good: FACTOR[best].good, poor: worst ? FACTOR[worst].poor : null };
}

/**
 * The room's climate fit: every surface with a material, weighted by its
 * area. null when the room has no materials.
 */
export function roomFit(state, cid) {
  const { x0, x1, z0, z1 } = state.bounds;
  const W = x1 - x0, D = z1 - z0, H = state.height;
  const area = { north: W * H, south: W * H, east: D * H, west: D * H, floor: W * D, ceiling: W * D };
  let sum = 0, A = 0;
  for (const s of SURFACES) {
    const id = state.materials?.[s];
    if (!id || !PROPS[id]) continue;
    sum += climateFit(id, cid).score * area[s];
    A += area[s];
  }
  if (!A) return null;
  const score = sum / A;
  return { score, band: fitBand(score) };
}

/** The material on a surface (null = none: the original neutral surface). */
export function materialOf(state, surface) {
  const id = state.materials?.[surface];
  return id && MATERIALS[id] ? MATERIALS[id] : null;
}

/** Does any surface of this room have a material? */
export const hasMaterials = (state) => !!state.materials && SURFACES.some((s) => materialOf(state, s));

/**
 * The state with `ids` set to material `mat` (null = take the material off).
 * Returns a new materials map; the caller puts it on a cloned state.
 */
export function withMaterial(materials, ids, mat) {
  const out = { ...(materials ?? {}) };
  for (const id of ids) {
    if (mat) out[id] = mat;
    else delete out[id];
  }
  return out;
}

// ------------------------------------------------------------------ colour
const toLinear = (c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
const lum = ([r, g, b]) => 0.2126 * r + 0.7152 * g + 0.0722 * b;

// The original walls are drawn at 0.612 (linear) for a reflectance of 0.5.
const BASE_ALBEDO = 0.612;
const BASE_RHO = 0.5;
const SATURATION = 0.6; // default; each material may set its own `sat`

/**
 * The colour a material is drawn in (linear RGB, 0..1): its hue, desaturated
 * by `sat` towards the project's matte clay look, at a brightness that follows
 * its reflectance (compressed a little, so white drywall does not blow out and
 * brick does not go black). Lighter materials look lighter: what you see
 * follows what gets scored.
 */
export function tint(mat) {
  const h = mat.hue.replace('#', '');
  const c = [0, 2, 4].map((i) => toLinear(parseInt(h.slice(i, i + 2), 16) / 255));
  const l0 = lum(c);
  const sat = mat.sat ?? SATURATION;
  const d = c.map((v) => Math.max(0, l0 + sat * (v - l0)));
  const target = Math.min(0.9, BASE_ALBEDO * (mat.rho / BASE_RHO) ** 0.6);
  const l1 = lum(d) || 1e-6;
  return d.map((v) => Math.min(1, (v * target) / l1));
}
