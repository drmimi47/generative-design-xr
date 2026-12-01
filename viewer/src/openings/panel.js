import { SYSTEMS } from './systems.js';

/**
 * The openings card (top left). Keys do the same: T transform on / off,
 * N next generation, B back a generation.
 *
 *   Transform        a new generation every 3 steps you walk
 *   Back / Next      step through the generations by hand
 *   the opening you face: its system, and each of its genes as a dot
 *   between two qualities (the dots glide as it morphs)
 *   Plain openings   take the systems away
 */
export class OpeningsPanel {
  constructor(layer, { toast }) {
    this.layer = layer;
    this.toast = toast;
    const $ = (id) => document.getElementById(id);
    this.el = { now: $('gen-now'), live: $('gen-live'), back: $('gen-back'), next: $('gen-next'), sys: $('gen-system'), genes: $('genes'), hint: $('gen-hint'), off: $('gen-off') };
    this.el.live.addEventListener('click', () => this.toggleLive());
    this.el.next.addEventListener('click', () => this.next());
    this.el.back.addEventListener('click', () => this.back());
    this.el.off.addEventListener('click', () => this.plain());
    this.shown = null;
    layer.onChange = () => this.render();
    this.render();
  }

  toggleLive() {
    this.layer.setLive(!this.layer.live);
    this.toast(this.layer.live ? 'Transform · every opening evolves every 3 steps you walk' : `Transform off · generation ${this.layer.generation} stays`);
  }

  next() {
    this.layer.next();
    this.toast(`Generation ${this.layer.generation}`);
  }

  back() {
    this.toast(this.layer.back() ? `Back to generation ${this.layer.generation}` : 'No earlier generation');
  }

  plain() {
    if (!this.layer.on) return;
    this.layer.clear();
    this.toast('Plain openings');
  }

  /** Rebuild the gene rows for the opening you face (when it or its system changes). */
  render() {
    const L = this.layer, el = this.el, r = L.focused;
    el.now.textContent = L.on ? `Generation ${L.generation}` : '';
    el.live.setAttribute('aria-pressed', String(L.live));
    el.back.disabled = !L.history.length;
    const sys = L.on && r ? SYSTEMS[r.genome.system] : null;
    el.sys.textContent = !L.on ? '' : sys ? `${sys.name} · ${r.o.sky ? 'skylight' : 'window'}` : 'Face a window or skylight';
    const key = sys ? `${r.o.key}:${r.genome.system}` : '';
    if (key !== this.shown) {
      this.shown = key;
      el.genes.innerHTML = '';
      this.rows = (sys?.genes ?? []).map(([id, lo, hi]) => {
        const row = document.createElement('div');
        row.className = 'gene';
        row.innerHTML = `<span class="g-lo">${lo}</span><i class="g-track"><b class="g-prev"></b><b class="g-dot"></b></i><span class="g-hi">${hi}</span>`;
        el.genes.appendChild(row);
        return { id, dot: row.querySelector('.g-dot'), prev: row.querySelector('.g-prev') };
      });
    }
    el.genes.hidden = !sys;
    this.#dots();
    this.#hint();
  }

  #dots() {
    const r = this.layer.focused;
    if (!r || !this.rows) return;
    const from = r.from?.g;
    for (const row of this.rows) {
      row.dot.style.left = `${(r.genome.g[row.id] * 100).toFixed(1)}%`;
      row.prev.style.left = `${((from?.[row.id] ?? r.genome.g[row.id]) * 100).toFixed(1)}%`;
      row.prev.style.opacity = from ? 1 : 0;
    }
  }

  tick() {
    this.#hint();
  }

  #hint() {
    const L = this.layer;
    const text = !L.on ? 'Press Transform, then walk' : L.live
      ? `Next generation in ${L.stepsLeft} step${L.stepsLeft === 1 ? '' : 's'}`
      : 'Transform is off · T N B keys';
    if (this.el.hint.textContent !== text) this.el.hint.textContent = text;
  }
}
