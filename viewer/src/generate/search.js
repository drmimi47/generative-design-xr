import { makeSpec, decode, encode, apply, descriptor, glazingRatio, GENES, HEAD as WALL_HEAD, finishRho } from './genome.js';
import {
  makeCeilingSpec, decodeCeiling, encodeCeiling, applyCeiling, ceilingDescriptor, roofRatio,
  ceilingCaption, ceilingIdea, skylightEdits, CEIL_GENES,
} from './ceiling.js';
import { daylight, space } from './metrics.js';
import { LIMITS } from './model.js';
import { targetsFor } from './targets.js';
import { caption, idea } from './describe.js';
import { climateFit, MATERIALS } from './materials.js';

/**
 * The generative search: a small seeded genetic algorithm.
 *
 *   population -> score every option against the requested feel
 *              -> keep the best (elitism), breed the rest (tournament,
 *                 crossover, mutation that calms down over time)
 *              -> repeat until it stops improving
 *
 * A GA converges on one idea, so after the main run (A) two short runs look
 * for alternatives (B, C): same score, minus a penalty for repeating an idea
 * already chosen (sequential niching). The person, not the score, makes the
 * final call, so the three should be genuinely different designs.
 *
 * It returns the full log (what the HUD plays back as the room morphs) and
 * the top 3.
 */

export const DEFAULTS = {
  pop: 40, gens: 32, elite: 4, samples: 6, tournament: 3, patience: 8,
  altPop: 24, altGens: 12, // each alternative run
};
const SAME_IDEA = 0.3; // fitness cost of repeating a chosen idea
const NEAR = 0.3, NEAR_D = 0.2; // and of being close to one in descriptor space

const SIG_L = Math.log(1.6) * 0.5; // half a light step
const SIG_S = Math.log(1.25) * 0.5; // half a space step
// When only space was asked for, daylight is held to within about a third of
// a light step (openings may resize to keep it), not merely half a step.
const HOLD_L = SIG_L * 0.7;
// A pure light pick holds the room's size: the wall never moves, and the
// ceiling only rises if a taller window can't be had any other way.
const HOLD_H = 0.6; // fitness per metre of ceiling change
// Touching a lever at all costs a little, so an option never carries an
// incidental nudge ("pushed out 0.15 m" beside a ceiling doing the work).
const TOUCH = 0.015;
// A space pick keeps the windows as they are unless they must change to hold
// the daylight (each window added, removed or resized costs this much).
const WIN_EDIT = 0.012;
// Refinishing the wall (genome g[2]) is a real change (the whole wall is clad
// again): it costs about as much
// as moving the wall a metre and a half, so it is used when it earns its place. A
// finish that suits the site's climate poorly costs up to FINISH_CLIMATE more,
// so the search prefers materials that make sense where the room is.
const FINISH = 0.05;
const FINISH_CLIMATE = 0.04;

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const clamp01 = (x) => (x < 0 ? 0 : x > 1 ? 1 : x);
const nrm = (x, a, b) => (b - a > 1e-9 ? clamp01((x - a) / (b - a)) : 0.5);
const r20 = (x) => Math.round(x * 20);

/**
 * The two things a request can work on, behind one interface so the same GA
 * searches both: a wall (genome.js) or the ceiling (ceiling.js). Each has a
 * few scalar genes (HEAD) followed by blocks of 5 genes per element (a window
 * or a skylight) whose first gene switches it on.
 */
const KINDS = {
  wall: {
    GENES, HEAD: WALL_HEAD,
    make: (state, id, o) => makeSpec(state, id, o),
    decode, encode, apply, descriptor, idea, caption,
    glaze: glazingRatio,
    overGlazed: (glaze) => 0.6 * Math.max(0, glaze - 0.35), // don't glaze more than 35 % of the wall
    change: (spec, ph) => 0.03 * Math.abs(ph.d) + 0.05 * Math.abs(ph.h - spec.h0),
    count: (ph) => ph.windows.length,
    key: (ph) => [ph.d, ph.h, ...ph.windows.flatMap((w) => [w.u0, w.u1, w.v0, w.v1])].map(r20).join(',') + (ph.mat ? `|${ph.mat}` : ''),
    bars: (spec, e) => [nrm(e.ph.d, spec.dMin, spec.dMax), nrm(e.ph.h, spec.hMin, spec.hMax), Math.min(1, e.glaze / 0.6), e.ph.windows.length / 3],
    // "Different" is measured on the axis that was asked for (see idea()).
    // (the 7th: how light the wall's finish is, a light lever)
    weights: (focus) => (focus === 'light' ? [0, 0, 1, 1, 1, 1, 1] : focus === 'space' ? [1, 1, 0, 0, 0, 0, 0] : [1, 1, 1, 1, 1, 1, 1]),
    notes: {
      closest: 'Closest this wall can get', fromOthers: 'Most of the light comes from other walls',
      noMore: 'This wall alone can’t add that much light', size: 'Room size limit reached',
      darkest: 'Already as dim as it gets on this side',
    },
  },
  ceiling: {
    GENES: CEIL_GENES, HEAD: 1,
    make: (state, id, o) => makeCeilingSpec(state, o),
    decode: decodeCeiling, encode: encodeCeiling, apply: applyCeiling, descriptor: ceilingDescriptor,
    idea: ceilingIdea, caption: ceilingCaption,
    glaze: roofRatio,
    overGlazed: (glaze) => 0.6 * Math.max(0, glaze - 0.15), // rooflights past ~15 % of the floor overheat a room
    change: (spec, ph) => 0.05 * Math.abs(ph.h - spec.h0),
    // Each skylight added, removed, moved or resized costs a little, so a
    // "Roomier" step doesn't reshuffle skylights nobody asked about.
    edits: (spec, ph) => 0.015 * skylightEdits(spec, ph),
    count: (ph) => ph.skylights.length,
    key: (ph) => [ph.h, ...ph.skylights.flatMap((r) => [r.x0, r.x1, r.z0, r.z1])].map(r20).join(','),
    bars: (spec, e) => [nrm(e.ph.h, spec.hMin, spec.hMax), Math.min(1, e.glaze / 0.3), e.ph.skylights.length / 2, 0],
    weights: (focus) => (focus === 'light' ? [0, 1, 1, 1, 1, 1] : focus === 'space' ? [1, 1, 1, 0, 0, 0] : [1, 1, 1, 1, 1, 1]),
    notes: {
      closest: 'Closest the ceiling can get', fromOthers: 'Most of the light comes from the walls',
      noMore: 'Skylights alone can’t add that much light',
      size: (spec, targets, base) =>
        targets.volume > base.volume ? `The ceiling tops out at ${spec.hMax.toFixed(1)} m`
          : spec.hMin > LIMITS.hMin + 1e-6 ? 'The window heads stop the ceiling going lower'
            : `The ceiling bottoms out at ${LIMITS.hMin.toFixed(1)} m`,
      darkest: 'Already as dim as it gets',
    },
  },
};
const kindOf = (spec) => KINDS[spec.target === 'ceiling' ? 'ceiling' : 'wall'];

/** An option's genes -> full design state, for either kind of request (the HUD playback uses it). */
export const applyOption = (spec, ph) => kindOf(spec).apply(spec, ph);

export function distance(a, b) {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += (a[i] - b[i]) ** 2;
  return Math.sqrt(s);
}

/**
 * Score one option. `match` (0..1) is how well it hits the requested feel;
 * `fitness` adds the built-in restraint: change no more than needed, don't
 * over-glaze, prefer even light (and, for "new take", be different).
 */
export function score(spec, ph, targets, baseDesc, basePh = null) {
  const K = kindOf(spec);
  const st = K.apply(spec, ph);
  const day = daylight(st);
  const sp = space(st);
  const eL = (Math.log(day.avg + 0.3) - Math.log(targets.df + 0.3)) / (targets.holdLight ? HOLD_L : SIG_L);
  const eS = Math.log(sp.volume / targets.volume) / SIG_S;
  const match = Math.exp(-0.5 * (eL * eL + eS * eS));
  const glaze = K.glaze(spec, ph);
  const desc = K.descriptor(spec, ph);
  const dd = Math.abs(ph.d || 0), dh = Math.abs(ph.h - spec.h0);
  let change = K.change(spec, ph) + TOUCH * ((dd > 1e-6) + (dh > 1e-6));
  if (targets.holdShape) change += HOLD_H * dh; // only light was asked for: the size holds
  if (ph.mat) change += FINISH + FINISH_CLIMATE * (1 - (climateFit(ph.mat, spec.climate)?.score ?? 0.5));
  // "How" refinements (refinementsFor): a bias toward one lever, never a lock.
  if (targets.refine === 'height') change += 0.3 * dd;
  else if (targets.refine === 'wall') change += 0.8 * dh;
  const overGlazed = K.overGlazed(glaze);
  let edits = K.edits ? K.edits(spec, ph) : 0;
  if (!K.edits && targets.holdLight && basePh) edits += WIN_EDIT * windowEdits(basePh, ph);
  // Even light is a tie-breaker among options that hit the feel, not a reason
  // to pick one that misses it. The Even / Dramatic refinements make light's
  // character count: openings spread across the wall (or ceiling) and a more
  // even floor, against one concentrated opening and a pool of light.
  let even = 0.04 * match * Math.min(1, day.uniformity / 0.4);
  if (targets.refine === 'even' || targets.refine === 'dramatic') {
    const lean = 0.5 * spreadOf(spec, ph) + 0.5 * clamp01(0.5 + (day.uniformity - (targets.uni0 ?? 0.3)) / 0.12);
    even = 0.1 * match * (targets.refine === 'even' ? lean : 1 - lean);
  }
  // Far from an unreachable target every match is ~0, so reward any progress
  // toward it (relative to leaving the room as is, targets.d0): this keeps
  // "Dimmer" from ever choosing something brighter, and lets "Cozier" lower
  // the ceiling as far as it can even when it can't get all the way.
  const d = Math.hypot(eL, eS);
  const toward = targets.d0 > 1e-6 ? 0.1 * (1 - match) * Math.max(-1, 1 - d / targets.d0) : 0;
  const novelty = targets.novelty ? 0.25 * Math.min(1, distance(desc, baseDesc) / 0.5) : 0;
  return {
    fitness: match + toward - change - edits - overGlazed + even + novelty,
    match, df: day.avg, volume: sp.volume, area: sp.area, glaze, desc,
  };
}

/**
 * How spread out the openings are, 0 (none, or one small one) .. 1 (across
 * the whole wall or ceiling): along the wall for windows, over the floor for
 * skylights.
 */
function spreadOf(spec, ph) {
  if (spec.target === 'ceiling') {
    const k = ph.skylights;
    if (!k.length) return 0;
    const { x0, x1, z0, z1 } = spec.bounds;
    const sx = (Math.max(...k.map((r) => r.x1)) - Math.min(...k.map((r) => r.x0))) / (x1 - x0);
    const sz = (Math.max(...k.map((r) => r.z1)) - Math.min(...k.map((r) => r.z0))) / (z1 - z0);
    return clamp01(Math.sqrt(sx * sz) * 1.4);
  }
  const w = ph.windows;
  if (!w.length) return 0;
  return clamp01((w.at(-1).u1 - w[0].u0) / spec.len);
}

/** How many of a wall's windows differ from the wall as built (added, removed, moved or resized). */
function windowEdits(a, b) {
  const same = (p, q) => Math.abs(p.u0 - q.u0) < 0.02 && Math.abs(p.u1 - q.u1) < 0.02 && Math.abs(p.v0 - q.v0) < 0.02 && Math.abs(p.v1 - q.v1) < 0.02;
  const kept = b.windows.filter((w) => a.windows.some((x) => same(w, x))).length;
  return b.windows.length - kept + (a.windows.length - kept);
}

/**
 * What a pick may touch, as limits on the spec (the levers it is about):
 *   pure light (Brighter / Dimmer)  the wall stays where it is (moving it
 *                                   changes the size, which wasn't asked);
 *                                   the ceiling is held by a cost (HOLD_H)
 *   Roomier (any)                   walls only move out, ceilings only rise
 *   Cozier (any)                    walls only move in, ceilings only drop
 *   pure space (Roomier / Cozier)   the wall's finish stays as built (a
 *                                   finish is a light lever)
 *   Brighter / Dimmer (any)         a new finish only ever lighter / darker
 *   new take                        anything, as long as both feels hold
 */
function restrict(spec, cell) {
  const wall = spec.target !== 'ceiling';
  if (cell.light && !cell.space && wall) spec.dMin = spec.dMax = 0;
  if (!cell.light && cell.space && wall) spec.finishFree = false; // a finish is a light lever: not asked
  // ... and it goes the way the light was asked: lighter for Brighter, darker
  // for Dimmer (never a darker wall made up for by more glass).
  if (cell.light && wall) {
    const rho0 = finishRho(spec, null);
    spec.finishes = spec.finishes.filter((id) => Math.sign(MATERIALS[id].rho - rho0) === Math.sign(cell.light));
  }
  if (cell.space > 0) {
    if (wall) spec.dMin = Math.max(spec.dMin, 0);
    if (spec.heightFree) spec.hMin = Math.max(spec.hMin, spec.h0);
  } else if (cell.space < 0) {
    if (wall) spec.dMax = Math.min(spec.dMax, 0);
    if (spec.heightFree) spec.hMax = Math.min(spec.hMax, spec.h0);
  }
  if (wall && spec.dMax < spec.dMin) spec.dMax = spec.dMin;
  if (spec.hMax < spec.hMin) spec.hMax = spec.hMin;
}

/**
 * The optional "how" of a pick, offered once its options are on show: two
 * refinements that bias the search toward one way of getting the feel, never
 * a parameter. Space picks choose the lever (the ceiling or the wall), when
 * both can move; light picks choose the character of the light (Even or
 * Dramatic). Returns [] when there is no real choice to make.
 */
export function refinementsFor(cell, spec) {
  if (!cell.light && !cell.space) return [];
  if (cell.space && spec.target !== 'ceiling' && spec.heightFree && spec.dMax - spec.dMin > 0.1 && spec.hMax - spec.hMin > 0.1) {
    return cell.space > 0 ? [{ id: 'height', label: 'Taller' }, { id: 'wall', label: 'Deeper' }]
      : [{ id: 'height', label: 'Lower' }, { id: 'wall', label: 'Closer' }];
  }
  if (cell.light) return [{ id: 'even', label: 'Even' }, { id: 'dramatic', label: 'Dramatic' }];
  return [];
}

/**
 * Be honest when a feel can't be reached from this wall (e.g. most of the
 * light comes from walls already built), instead of presenting a weak match
 * as a success.
 */
function reach(best, targets, base, cell, N, spec) {
  if (cell.light < 0 && base.df < 0.05) return { limited: true, note: N.darkest };
  if (!best || best.match >= 0.6) return { limited: false, note: '' };
  const lightOff = Math.abs(Math.log(best.df + 0.3) - Math.log(targets.df + 0.3)) / SIG_L > 1;
  const spaceOff = Math.abs(Math.log(best.volume / targets.volume)) / SIG_S > 1;
  let note = N.closest;
  if (lightOff && targets.df < base.df) note = N.fromOthers;
  else if (lightOff) note = N.noMore;
  else if (spaceOff) note = typeof N.size === 'function' ? N.size(spec, targets, base) : N.size;
  return { limited: true, note };
}

/**
 * One request. `target` is a wall id ('north' ...) or 'ceiling' (`wallId` is
 * accepted as the same thing, and 'ceiling' there works too).
 */
export function search({ state, wallId, target, cell, seed = 1, amount = 5, buildable = true, refine = null, climate, ...opts }) {
  const P = { ...DEFAULTS, ...opts };
  const t0 = performance.now();
  const rnd = mulberry32(seed * 9973 + 17);
  const gauss = () => {
    const u = 1 - rnd(), v = rnd();
    return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
  };

  const id = target ?? wallId;
  const K = KINDS[id === 'ceiling' ? 'ceiling' : 'wall'];
  const { GENES: NG, HEAD } = K;
  const isActiveGene = (i) => i >= HEAD && (i - HEAD) % 5 === 0;
  const spec = K.make(state, id, { buildable, climate });
  restrict(spec, cell);
  const baseG = K.encode(spec);
  const basePh = K.decode(spec, Float64Array.from(baseG));
  const baseDay = daylight(state), baseSp = space(state);
  const base = { df: baseDay.avg, volume: baseSp.volume, area: baseSp.area, height: state.height };
  const targets = targetsFor(cell, base, amount); // amount: how far out the feel was picked (5 = one step)
  // Only a refinement this pick offers counts (see refinementsFor).
  targets.refine = refinementsFor(cell, spec).some((r) => r.id === refine) ? refine : null;
  // How far "as is" sits from the target, in the same units as score()'s match.
  targets.d0 = Math.hypot((Math.log(base.df + 0.3) - Math.log(targets.df + 0.3)) / SIG_L, Math.log(base.volume / targets.volume) / SIG_S);
  const baseDesc = K.descriptor(spec, basePh);
  targets.uni0 = baseDay.uniformity;
  // A lever refinement (Taller / Deeper ...) settles how the space is made, so
  // the alternatives differ in everything else.
  const lever = targets.refine === 'height' || targets.refine === 'wall';
  const focus = lever ? 'both'
    : cell.space === 0 && cell.light !== 0 ? 'light' : cell.light === 0 && cell.space !== 0 ? 'space' : 'both';
  // What every option on show should honour, when the search found one that
  // does and still fits the feel (see the picks below):
  //   Taller / Lower     the ceiling does most of the change; Deeper / Closer the wall
  //   Even               light from two or more openings; Dramatic from one
  //   pure light         the ceiling stays (the wall is already fixed by restrict)
  const honours = (e) => {
    if (lever) {
      const rw = Math.abs(e.ph.d) / spec.L0, rh = Math.abs(e.ph.h - spec.h0) / spec.h0;
      if (targets.refine === 'height' ? rw > rh : rh > rw) return false;
    }
    if (targets.refine === 'even' && K.count(e.ph) < 2) return false;
    if (targets.refine === 'dramatic' && K.count(e.ph) > 1) return false;
    if (targets.holdShape && Math.abs(e.ph.h - spec.h0) > 0.01) return false;
    return true;
  };

  // ------------------------------------------------------------ evaluate
  const archive = new Map();
  // A GA meets the same design again and again (elites, a converging
  // population): its score is the same every time, so it is worked out once.
  // Keyed by the exact design (JSON of the phenotype, full precision), so two
  // designs never share a score.
  const scored = new Map();
  let evaluated = 0;
  const evaluate = (g) => {
    const ph = K.decode(spec, g);
    const exact = JSON.stringify(ph);
    let sc = scored.get(exact);
    if (!sc) scored.set(exact, (sc = { ...score(spec, ph, targets, baseDesc, basePh), idea: K.idea(spec, ph, focus) }));
    const e = { g, ph, ...sc, r: 0 };
    evaluated++;
    const key = K.key(ph);
    const prev = archive.get(key);
    if (!prev || prev.fitness < e.fitness) archive.set(key, e);
    return e;
  };

  // ------------------------------------------------------------ operators
  const random = () => {
    const g = new Float64Array(NG);
    for (let i = 0; i < NG; i++) g[i] = rnd();
    return g;
  };
  const mutate = (g, sigma, p) => {
    for (let i = 0; i < NG; i++) {
      if (rnd() >= p) continue;
      if (isActiveGene(i)) { if (rnd() < 0.5) g[i] = 1 - g[i]; }
      else g[i] = clamp01(g[i] + gauss() * sigma);
    }
    return g;
  };
  const crossover = (a, b) => {
    const c = new Float64Array(NG);
    for (let i = 0; i < HEAD; i++) c[i] = clamp01(a[i] + (b[i] - a[i]) * (rnd() * 1.5 - 0.25));
    for (let o = HEAD; o < NG; o += 5) {
      const src = rnd() < 0.5 ? a : b; // windows / skylights travel as whole blocks
      for (let i = 0; i < 5; i++) c[o + i] = src[o + i];
    }
    return c;
  };
  const tournament = (pop) => {
    let best = pop[(rnd() * pop.length) | 0];
    for (let i = 1; i < P.tournament; i++) {
      const c = pop[(rnd() * pop.length) | 0];
      if (c.r > best.r) best = c;
    }
    return best;
  };

  // ------------------------------------------------------------ log
  const compact = (e) => ({ ph: e.ph, df: e.df, volume: e.volume, match: e.match, fitness: e.fitness });
  const record = (gen, pop, phase) => {
    const per = pop.map((e) => K.bars(spec, e));
    const bars = [0, 1, 2, 3].map((i) => per.map((b) => b[i]));
    const picks = new Set();
    while (picks.size < Math.min(P.samples, pop.length)) picks.add((rnd() * pop.length) | 0);
    let mean = 0;
    for (const e of pop) mean += e.fitness;
    return {
      phase,
      gen,
      evaluated,
      best: pop[0].fitness,
      mean: mean / pop.length,
      match: pop[0].match,
      spread: bars.map((v) => [Math.min(...v), Math.max(...v), v[0]]),
      values: { d: pop[0].ph.d, h: pop[0].ph.h, glaze: pop[0].glaze, n: K.count(pop[0].ph) },
      top: compact(pop[0]),
      samples: [...picks].map((i) => compact(pop[i])),
    };
  };

  // ------------------------------------------------------------ evolve
  // `rank` is what selection sees: plain fitness in the main run, fitness
  // minus the "already chosen" penalty while looking for alternatives.
  const log = [];
  const evolve = (pop, { phase, size, gens, minGens, patience, rank }) => {
    for (const e of pop) e.r = rank(e);
    let bestEver = -Infinity, stale = 0;
    for (let gen = 0; gen < gens; gen++) {
      pop.sort((a, b) => b.r - a.r);
      log.push(record(gen, pop, phase));
      if (pop[0].r > bestEver + 1e-4) { bestEver = pop[0].r; stale = 0; } else stale++;
      if ((gen >= minGens && stale >= patience) || gen === gens - 1) break;
      const sigma = 0.22 * (1 - gen / gens) + 0.04;
      const next = pop.slice(0, P.elite);
      while (next.length < size) {
        const e = evaluate(mutate(crossover(tournament(pop).g, tournament(pop).g), sigma, 0.18));
        e.r = rank(e);
        next.push(e);
      }
      pop = next;
    }
  };

  const pop = [evaluate(Float64Array.from(baseG))];
  while (pop.length < 4) pop.push(evaluate(mutate(Float64Array.from(baseG), 0.15, 0.5)));
  while (pop.length < P.pop) pop.push(evaluate(random()));
  evolve(pop, { phase: 'A', size: P.pop, gens: P.gens, minGens: 12, patience: P.patience, rank: (e) => e.fitness });

  // ------------------------------------------------------------ top 3
  // "Different" is measured on the axis that was asked for (see idea()).
  const W = K.weights(focus);
  const apart = (a, b) => Math.sqrt(a.reduce((s, x, i) => s + W[i] * (x - b[i]) ** 2, 0));
  const byRank = (rank) => [...archive.values()].sort((a, b) => rank(b) - rank(a));
  // A: the best design, or the best one that honours the pick if it fits the
  // feel nearly as well (a ceiling may still rise for a pure light pick when
  // nothing else gets there, but then only because it had to).
  const best = byRank((e) => e.fitness)[0];
  const chosen = [byRank((e) => e.fitness).find((e) => honours(e) && e.match >= best.match - 0.15) ?? best];
  const strict = honours(chosen[0]); // alternatives honour the pick too, unless A could not
  const penalty = (e) => {
    let p = 0;
    for (const c of chosen) {
      if (e.idea === c.idea) p = Math.max(p, SAME_IDEA);
      p = Math.max(p, NEAR * Math.max(0, 1 - apart(e.desc, c.desc) / NEAR_D));
    }
    return p;
  };
  for (const phase of ['B', 'C']) {
    const rank = (e) => e.fitness - penalty(e);
    // Start from the best design of every idea not yet chosen, then the best
    // by rank, plus fresh blood.
    const ranked = byRank(rank).filter((e) => !chosen.includes(e));
    const ideas = new Set(chosen.map((c) => c.idea));
    const alt = [];
    for (const e of ranked) if (!ideas.has(e.idea) && alt.length < P.altPop - 6) { ideas.add(e.idea); alt.push(e); }
    for (const e of ranked) { if (alt.length >= P.altPop - 6) break; if (!alt.includes(e)) alt.push(e); }
    while (alt.length < P.altPop) alt.push(evaluate(random()));
    evolve(alt, { phase, size: P.altPop, gens: P.altGens, minGens: 4, patience: 4, rank });

    // Prefer a new idea that fits the feel nearly as well as A; otherwise a
    // clear variation. If neither exists, offer fewer options rather than
    // padding the list with near-copies.
    const used = new Set(chosen.map((c) => c.idea));
    const caps = new Set(chosen.map((c) => K.caption(spec, c.ph)));
    const fresh = (e) => !chosen.includes(e) && !caps.has(K.caption(spec, e.ph));
    const floor = Math.max(0.5, chosen[0].match - 0.25);
    const all = byRank(rank);
    const pick =
      all.find((e) => !used.has(e.idea) && e.match >= floor && fresh(e) && (!strict || honours(e))) ||
      all.find((e) => e.match >= floor && chosen.every((c) => apart(e.desc, c.desc) >= 0.15) && fresh(e) && (!strict || honours(e)));
    if (pick) chosen.push(pick);
  }
  const top = chosen.sort((a, b) => b.fitness - a.fitness);

  return {
    spec, cell, seed, amount, base, targets, log, evaluated,
    refine: targets.refine, refinements: refinementsFor(cell, spec),
    reach: reach(top[0], targets, base, cell, K.notes, spec),
    ms: performance.now() - t0,
    top: top.map((e, i) => ({
      id: 'ABC'[i],
      ph: e.ph, df: e.df, volume: e.volume, area: e.area, height: e.ph.h,
      match: e.match, fitness: e.fitness, idea: e.idea,
      caption: K.caption(spec, e.ph),
      state: K.apply(spec, e.ph),
    })),
  };
}
