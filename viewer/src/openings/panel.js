import { SYSTEMS } from './systems.js';

/**
 * The openings tray (bottom left, beside the dial). Keys do the same:
 * T evolve on / off, N next generation, B back a generation.
 *
 *   ‹  Evolve  ›   a new generation every 3 steps you walk; step by hand
 *   the opening you face: its genome as a strip of dots (they glide as it
 *   morphs, a ring marks the last generation); hover a dot to read it
 *   caption       the system, or what to do next
 *   Plain         take the systems away
 */
export class OpeningsPanel {
  constructor(layer, { toast }) {
    this.layer = layer;
    this.toast = toast;
    const $ = (id) => document.getElementById(id);
    this.el = { now: $('gen-now'), live: $('gen-live'), back: $('gen-back'), next: $('gen-next'), genes: $('genes'), caption: $('gen-caption'), off: $('gen-off') };
    this.el.live.addEventListener('click', () => this.toggleLive());
    this.el.next.addEventListener('click', () => this.next());
    this.el.back.addEventListener('click', () => this.back());
    this.el.off.addEventListener('click', () => this.plain());
    this.shown = null;
    this.hoverGene = null; // the strip dot under the mouse: its words show on the caption
    layer.onChange = () => this.render();
    this.render();
  }

  toggleLive() {
    this.layer.setLive(!this.layer.live);
    this.toast(this.layer.live ? 'Evolving · a new generation every 3 steps' : `Paused · generation ${this.layer.generation}`);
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

  /** Rebuild the strip for the opening you face (when it or its system changes). */
  render() {
    const L = this.layer, el = this.el, r = L.focused;
    el.now.textContent = L.on ? `Gen ${L.generation}` : '';
    el.live.setAttribute('aria-pressed', String(L.live));
    el.back.disabled = !L.history.length;
    el.off.disabled = !L.on;
    const sys = this.#system();
    const key = sys ? `${r.o.key}:${r.genome.system}` : '';
    if (key !== this.shown) {
      this.shown = key;
      this.hoverGene = null;
      el.genes.innerHTML = '';
      this.rows = (sys?.genes ?? []).map(([id, lo, hi]) => {
        const col = document.createElement('span');
        col.title = `${lo} – ${hi}`;
        col.innerHTML = '<i></i><b class="g-prev"></b><b class="g-dot"></b>';
        col.addEventListener('pointerenter', () => { this.hoverGene = `${lo} – ${hi}`; this.#caption(); });
        col.addEventListener('pointerleave', () => { this.hoverGene = null; this.#caption(); });
        el.genes.appendChild(col);
        return { id, dot: col.querySelector('.g-dot'), prev: col.querySelector('.g-prev') };
      });
    }
    el.genes.classList.toggle('is-empty', !sys); // fades; keeps its room (style.css .strip)
    this.#dots();
    this.#caption();
  }

  #system() {
    const L = this.layer, r = L.focused;
    return L.on && r ? SYSTEMS[r.genome.system] : null;
  }

  // A dot's height is its value: low at the bottom of the hairline, high at the top.
  #dots() {
    const r = this.layer.focused;
    if (!r || !this.rows) return;
    const from = r.from?.g;
    const at = (v) => `calc(4px + ${(v * 100).toFixed(1)}% - ${(v * 8).toFixed(2)}px)`;
    for (const row of this.rows) {
      row.dot.style.bottom = at(r.genome.g[row.id]);
      row.prev.style.bottom = at(from?.[row.id] ?? r.genome.g[row.id]);
      row.prev.style.opacity = from ? 1 : 0;
    }
  }

  tick() {
    this.#caption();
  }

  /** One line: the hovered gene's words, else the system you face (and how open it is), else what to do. */
  #caption() {
    const L = this.layer, sys = this.#system();
    const steps = L.live ? ` · ${L.stepsLeft} step${L.stepsLeft === 1 ? '' : 's'}` : '';
    // How much sky it lets through (measured: openness.js), the number the daylight uses.
    const open = sys && L.focused.open !== undefined ? ` · ${Math.round(L.focused.open * 100)} % open` : '';
    const text = this.hoverGene ?? (!L.on ? 'Evolve, then walk' : `${sys ? sys.name : 'Face a window'}${open}${steps}`);
    if (this.el.caption.textContent !== text) this.el.caption.textContent = text;
  }
}
