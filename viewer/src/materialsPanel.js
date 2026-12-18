import { MATERIALS, MATERIAL_IDS, QUALITIES, WALL_SURFACES, hasMaterials } from './generate/materials.js';
import { band } from './generate/metrics.js';

/**
 * The materials card (top right). Point at a wall, the floor or the ceiling,
 * then pick what it is made of. Key M shows / hides the card.
 *
 *   the surface you last pointed at, and its material
 *   a button per material (hover one to read its qualities before you pick)
 *   its reflectance, and four qualities as dots between two words
 *   the room's daylight, which follows the materials (brighter surfaces
 *   bounce more light: metrics.js reflectances)
 *   All walls     the surface's material on all four walls
 *   Clear         take every material off (the neutral clay room)
 *
 * Every change is a step: Backspace undoes it, and it goes to Grasshopper
 * with the design (exchange/design.json: state.materials).
 */

const LABEL = {
  north: 'North wall', east: 'East wall', south: 'South wall', west: 'West wall',
  floor: 'Floor', ceiling: 'Ceiling',
};
const SURFACE_KINDS = new Set(['wall', 'floor', 'ceiling']);

export class MaterialsPanel {
  constructor({ design, laser, pointer, feel, edge, toast }) {
    Object.assign(this, { design, laser, pointer, feel, edge, toast });
    const $ = (id) => document.getElementById(id);
    this.el = {
      card: $('mat-card'), target: $('mat-target'), grid: $('mat-grid'), name: $('mat-name'),
      rho: $('mat-rho'), qualities: $('mat-qualities'), day: $('mat-day'), all: $('mat-all'), clear: $('mat-clear'),
    };
    this.surface = 'north'; // the surface you last pointed at
    this.hover = null;      // the material button under the mouse (its qualities show)
    this.buttons = {};

    const none = this.#button('none', 'None', 'The neutral clay surface');
    this.el.grid.appendChild(none);
    for (const id of MATERIAL_IDS) {
      const m = MATERIALS[id];
      this.el.grid.appendChild(this.#button(id, m.name, `${m.note} · reflects ${Math.round(m.rho * 100)} % of light`));
    }
    this.rows = QUALITIES.map(([id, lo, hi]) => {
      const row = document.createElement('div');
      row.className = 'gene';
      row.innerHTML = `<span class="g-lo">${lo}</span><i class="g-track"><b class="g-dot"></b></i><span class="g-hi">${hi}</span>`;
      this.el.qualities.appendChild(row);
      return { id, row, dot: row.querySelector('.g-dot') };
    });
    this.el.all.addEventListener('click', () => this.allWalls());
    this.el.clear.addEventListener('click', () => this.clear());
    this.shown = '';
    this.render();
  }

  #button(id, text, title) {
    const b = document.createElement('button');
    b.className = 'pill pill-s';
    b.textContent = text;
    b.title = title;
    b.addEventListener('click', () => this.pick(id === 'none' ? null : id));
    b.addEventListener('pointerenter', () => { this.hover = id; this.render(); });
    b.addEventListener('pointerleave', () => { if (this.hover === id) { this.hover = null; this.render(); } });
    this.buttons[id] = b;
    return b;
  }

  toggle() {
    const on = this.el.card.classList.toggle('is-visible');
    this.el.card.hidden = !on;
    return on;
  }

  /** Not while a search plays or options are on show, or an edge is held: the room on screen is a preview. */
  #blocked() {
    if (this.feel.busy || this.edge.active) {
      this.toast('Finish the current step first (Esc cancels)');
      return true;
    }
    return false;
  }

  /** Put material `id` (null = none) on the surface you last pointed at. */
  pick(id) {
    this.#apply([this.surface], id, LABEL[this.surface]);
  }

  allWalls() {
    const id = this.design.state.materials?.[this.surface] ?? null;
    this.#apply(WALL_SURFACES, id, 'All walls');
  }

  clear() {
    if (!hasMaterials(this.design.state)) return this.toast('No materials to clear');
    const all = Object.keys(this.design.state.materials);
    this.#apply(all, null, 'Every surface');
  }

  #apply(ids, id, where) {
    if (this.#blocked()) return;
    const before = this.design.metrics?.() ?? null;
    const name = id ? MATERIALS[id].name : 'no material';
    const entry = this.design.setMaterial(ids, id, `${where} · ${name}`);
    if (!entry) return this.toast(`${where} is already ${name}`);
    const after = this.design.metrics?.() ?? null;
    const day = before && after ? ` · daylight ${before.toFixed(1)} → ${after.toFixed(1)} %` : '';
    this.toast(`${where} · ${name}${day}`);
    this.render();
  }

  /** Every frame: follow the surface you point at (in the room, not over a card). */
  tick() {
    const hit = this.laser.hit;
    if (!this.pointer.overUI && hit && !hit.option && SURFACE_KINDS.has(hit.surface?.kind) && LABEL[hit.surface.id]) {
      if (hit.surface.id !== this.surface) this.surface = hit.surface.id;
    }
    const s = this.design.state;
    const key = `${this.surface}|${this.hover}|${JSON.stringify(s.materials ?? {})}|${(this.design.metrics?.() ?? 0).toFixed(2)}`;
    if (key !== this.shown) this.render();
  }

  render() {
    const s = this.design.state;
    const current = s.materials?.[this.surface] ?? null;
    const showId = this.hover && this.hover !== 'none' ? this.hover : this.hover === 'none' ? null : current;
    const m = showId ? MATERIALS[showId] : null;
    const df = this.design.metrics?.() ?? 0;
    this.shown = `${this.surface}|${this.hover}|${JSON.stringify(s.materials ?? {})}|${df.toFixed(2)}`;

    this.el.target.textContent = LABEL[this.surface];
    for (const [id, b] of Object.entries(this.buttons)) b.setAttribute('aria-pressed', String((id === 'none' ? null : id) === current));
    this.el.name.textContent = m ? `${m.name} · ${m.note}` : 'None · neutral clay';
    this.el.rho.textContent = m ? `Reflects ${Math.round(m.rho * 100)} % of light` : 'Original neutral surface';
    this.el.qualities.hidden = !m;
    if (m) for (const r of this.rows) r.dot.style.left = `${(m.feel[r.id] * 100).toFixed(1)}%`;
    this.el.day.textContent = `Room daylight ${df.toFixed(1)} % · ${band(df)}`;
    this.el.all.disabled = !current && !hasMaterials(s);
  }
}
