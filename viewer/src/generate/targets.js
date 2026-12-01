/**
 * The feel pad: a 3 x 3 grid of intents. Horizontal = light, vertical = space.
 * Each cell is ONE perceptible step from how the room is now; asking twice
 * takes two steps. The centre cell keeps the feel and asks for a new take.
 *
 * How far out you pick a direction on the dial sets the amount, 1..10:
 * 5 is that one step, and the step scales geometrically with the amount
 * (amount / 5 steps), so 1 is a small nudge and 10 is two steps' push.
 */
export const AMOUNT_DEFAULT = 5;
const steps = (amount) => Math.min(10, Math.max(1, Number.isFinite(amount) ? amount : AMOUNT_DEFAULT)) / AMOUNT_DEFAULT;

// Row-major, top row first (top = roomier), left column = dimmer.
export const CELLS = [
  { id: 'dim-roomy', light: -1, space: 1 },
  { id: 'roomy', light: 0, space: 1 },
  { id: 'bright-roomy', light: 1, space: 1 },
  { id: 'dim', light: -1, space: 0 },
  { id: 'same', light: 0, space: 0 },
  { id: 'bright', light: 1, space: 0 },
  { id: 'dim-cozy', light: -1, space: -1 },
  { id: 'cozy', light: 0, space: -1 },
  { id: 'bright-cozy', light: 1, space: -1 },
];

export const cellById = (id) => CELLS.find((c) => c.id === id);

const LIGHT_WORD = { '-1': 'Dimmer', 1: 'Brighter' };
const SPACE_WORD = { '-1': 'Cozier', 1: 'Roomier' };

/** Short label lines for the pad cell. */
export function cellLines(c) {
  if (!c.light && !c.space) return ['New take'];
  return [LIGHT_WORD[c.light], SPACE_WORD[c.space]].filter(Boolean);
}

/**
 * Title for HUD panels and the history, e.g. "Brighter · Roomier", or with
 * the "how" refinement it was asked with (search.refinementsFor): "Roomier · taller".
 */
export function cellTitle(c, refine = null) {
  if (!c.light && !c.space) return 'Same feel · new take';
  const how = refine ? REFINE_WORD[c.space < 0 ? 'down' : 'up'][refine] : null;
  return [...cellLines(c), ...(how ? [how.toLowerCase()] : [])].join(' · ');
}

// The "how" words (search.refinementsFor offers them; ids are the levers / characters).
const REFINE_WORD = {
  up: { height: 'Taller', wall: 'Deeper', even: 'Even', dramatic: 'Dramatic' },
  down: { height: 'Lower', wall: 'Closer', even: 'Even', dramatic: 'Dramatic' },
};

/**
 * One light step: x1.6 in daylight factor, but always at least 1 % DF so the
 * first step out of a windowless room lands in "Soft". Steps happen in a
 * shifted log space so they feel even from dim to very bright. `k` = how
 * many steps (amount / 5): the factor, the 1 % floor and the 2 % daylit
 * threshold all scale with it.
 */
export function lightTarget(df, step, k = 1) {
  // From a dim room, "Brighter" goes at least to 2 %, the usual threshold for
  // a room that reads as daylit, so the first step is one you can see.
  if (step > 0) return Math.min(10, Math.max((df + 0.3) * 1.6 ** k - 0.3, df + 1.0 * k, df < 2 * k ? 2 * k : 0));
  if (step < 0) return Math.max(0, Math.min((df + 0.3) / 1.6 ** k - 0.3, df - 1.0 * k));
  return df;
}

/** One space step: x1.25 in volume (k steps: x1.25^k). */
export const spaceTarget = (volume, step, k = 1) => volume * 1.25 ** (step * k);

/** What a pad cell asks for from `base`, at `amount` 1..10 (5 = one step). */
export function targetsFor(cell, base, amount = AMOUNT_DEFAULT) {
  const k = steps(amount);
  return {
    df: lightTarget(base.df, cell.light, k),
    volume: spaceTarget(base.volume, cell.space, k),
    novelty: !cell.light && !cell.space,
    // Only light was asked for: reshaping the room is an unrequested change.
    holdShape: !!cell.light && !cell.space,
    // Only space was asked for: the daylight holds (openings may resize to keep it).
    holdLight: !cell.light && !!cell.space,
  };
}
