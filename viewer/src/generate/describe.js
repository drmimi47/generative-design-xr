import { MATERIALS } from './materials.js';
import { finishRho } from './genome.js';

/**
 * Plain-language captions for a generated option, so people who can't read a
 * plan still know what they are looking at: "Pushed out 1.2 m · two tall windows".
 */

const NUM = ['no', 'one', 'two', 'three'];

export function kind(w, h) {
  const ww = w.u1 - w.u0, wh = w.v1 - w.v0;
  if (w.v0 >= 1.4 && wh <= 1.0) return 'clerestory';
  if (w.v0 <= 0.3 && w.v1 >= h - 0.5) return 'full-height';
  if (ww / wh >= 1.6) return 'wide';
  if (wh / ww >= 1.6) return 'tall';
  return 'square';
}

const LABEL = {
  clerestory: ['clerestory', 'clerestories'],
  'full-height': ['full-height window', 'full-height windows'],
  wide: ['wide window', 'wide windows'],
  tall: ['tall window', 'tall windows'],
  square: ['window', 'windows'],
};

function windowsPhrase(ph, hasFixed) {
  const n = ph.windows.length;
  if (!n) return hasFixed ? 'no windows' : 'solid wall';
  // Group by type, biggest glass area first, so the caption leads with the
  // window that defines the design (the same one idea() keys on).
  const groups = new Map();
  for (const w of ph.windows) {
    const k = kind(w, ph.h);
    const g = groups.get(k) || { k, count: 0, area: 0 };
    g.count++;
    g.area += (w.u1 - w.u0) * (w.v1 - w.v0);
    groups.set(k, g);
  }
  const list = [...groups.values()].sort((a, b) => b.area - a.area);
  if (list.length === 1) {
    const { k, count } = list[0];
    if (k === 'clerestory' && count === 1) return 'a clerestory band';
    return `${NUM[count]} ${LABEL[k][count > 1 ? 1 : 0]}`;
  }
  return list.map(({ k, count }) => (count > 1 ? `${NUM[count]} ${LABEL[k][1]}` : LABEL[k][0])).join(' + ');
}

/** "drywall finish", "CLT finish", "rammed earth finish". */
function finishPhrase(id) {
  const name = MATERIALS[id].name;
  return `${name === name.toUpperCase() ? name : name.toLowerCase()} finish`;
}

/**
 * The design idea in two words, e.g. "wall+/wide" or "ceiling/clerestory+tall":
 * which lever made the space (the wall, the ceiling, both, or neither) and
 * the window types used. Two options with the same idea read as the same
 * design to a person, however different their numbers are.
 *
 * `focus` keeps alternatives on the axis that was asked for: for "Brighter"
 * they differ in windows (not in a pointless reshape), for "Roomier" in how
 * the space is made.
 */
export function idea(spec, ph, focus = 'both') {
  const rw = Math.abs(ph.d) / spec.L0;
  const rh = spec.heightFree ? Math.abs(ph.h - spec.h0) / spec.h0 : 0;
  const wall = `wall${ph.d > 0 ? '+' : '-'}`;
  const lever = Math.max(rw, rh) < 0.04 ? 'same' : rw > 1.8 * rh ? wall : rh > 1.8 * rw ? 'ceiling' : `${wall}ceiling`;
  // The set of window types reads as the idea ("wide + clerestory"); how many
  // of each is a variation of it.
  const kinds = [...new Set(ph.windows.map((w) => kind(w, ph.h)))].sort().join('+') || 'none';
  // A new finish is an idea of its own: the same windows in a lighter (or
  // darker) wall read as a different answer, so the top 3 can offer one.
  const finish = ph.mat ? `|${finishRho(spec, ph.mat) > finishRho(spec, null) ? 'lighter' : 'darker'}` : '';
  if (focus === 'light') return kinds + finish;
  if (focus === 'space') return lever;
  return `${lever}/${kinds}${finish}`;
}

// Metres as a builder would say them: 0.15 -> "0.15", 0.6 -> "0.6", 1.05 -> "1.05"
// (toFixed(1) read 0.15 as "0.1", a smaller move than the one built).
const m2 = (x) => String(+x.toFixed(2));

export function caption(spec, ph) {
  const parts = [];
  if (ph.d >= 0.149) parts.push(`pushed out ${m2(ph.d)} m`);
  else if (ph.d <= -0.149) parts.push(`pulled in ${m2(-ph.d)} m`);
  const dh = ph.h - spec.h0;
  if (spec.heightFree && Math.abs(dh) >= 0.149) parts.push(`${dh > 0 ? 'higher' : 'lower'} ceiling ${m2(ph.h)} m`);
  parts.push(windowsPhrase(ph, spec.fixed.length > 0));
  if (ph.mat) parts.push(finishPhrase(ph.mat));
  const text = parts.join(' · ');
  return text[0].toUpperCase() + text.slice(1);
}
