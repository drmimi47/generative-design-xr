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
