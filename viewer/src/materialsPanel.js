import {
  MATERIALS, MATERIAL_IDS, QUALITIES, WALL_SURFACES, hasMaterials,
  CLIMATES, CLIMATE_IDS, climateFit, roomFit,
} from './generate/materials.js';

/**
 * The materials tray (bottom right, beside the dial). Point at a wall, the
 * floor or the ceiling, then pick what it is made of. Key M shows / hides it.
 *
 *   Arid / Humid / Mild / Cold   the site's climate (a setting, not a step)
 *   a button per material, faded by how poorly it suits the climate (its
 *   title says why). Pick the surface's own material again to take it off.
 *   a strip of four dots: the material's qualities (Cool – Warm, Raw –
 *   Refined, Light – Heavy, Industrial – Natural); hover a dot to read it
 *   caption       the material under the mouse, or the surface's own
 *   the room's daylight (it follows the materials: brighter surfaces bounce
 *   more light, metrics.js reflectances) and its climate fit
 *   All walls     the surface's material on all four walls
 *   Clear         take every material off (the neutral clay room)
 *
 * Every material change is a step: Backspace undoes it, and it goes to
 * Grasshopper with the design (exchange/design.json: materials, climate).
 */

const LABEL = {
  north: 'North wall', east: 'East wall', south: 'South wall', west: 'West wall',
  floor: 'Floor', ceiling: 'Ceiling',
};
// Shorter words for the tray only; the full names stay in titles, toasts and design.json.
const CLIMATE_SHORT = { hotDry: 'Arid', hotHumid: 'Humid', temperate: 'Mild', cold: 'Cold' };
const MATERIAL_SHORT = { earth: 'Earth' };
const SURFACE_KINDS = new Set(['wall', 'floor', 'ceiling']);

export class MaterialsPanel {
  constructor({ design, laser, pointer, feel, edge, toast, onClimate }) {
    Object.assign(this, { design, laser, pointer, feel, edge, toast, onClimate });
    const $ = (id) => document.getElementById(id);
    this.el = {
      card: $('mat-tray'), target: $('mat-target'), climate: $('mat-climate'), grid: $('mat-grid'),
      qualities: $('mat-qualities'), caption: $('mat-caption'), room: $('mat-room'),
      all: $('mat-all'), clear: $('mat-clear'),
    };
    this.surface = 'north'; // the surface you last pointed at
    this.hover = null;      // the material button under the mouse (its details show)
    this.hoverQuality = null; // the quality dot under the mouse (its words show)
    this.buttons = {};

    this.climateButtons = CLIMATE_IDS.map((id) => {
      const b = document.createElement('button');
      b.textContent = CLIMATE_SHORT[id] ?? CLIMATES[id].name;
      b.title = `${CLIMATES[id].name} · ${CLIMATES[id].note}`;
      b.addEventListener('click', () => this.setClimate(id));
      this.el.climate.appendChild(b);
      return { id, b };
    });

    for (const id of MATERIAL_IDS) this.el.grid.appendChild(this.#button(id));
    this.rows = QUALITIES.map(([id, lo, hi]) => {
      const col = document.createElement('span');
      col.title = `${lo} – ${hi}`;
      col.innerHTML = '<i></i><b class="g-dot"></b>';
      col.addEventListener('pointerenter', () => { this.hoverQuality = `${lo} – ${hi}`; this.render(); });
      col.addEventListener('pointerleave', () => { this.hoverQuality = null; this.render(); });
      this.el.qualities.appendChild(col);
      return { id, dot: col.querySelector('.g-dot') };
    });
    this.el.all.addEventListener('click', () => this.allWalls());
    this.el.clear.addEventListener('click', () => this.clear());
    this.shown = '';
    this.#renderFits();
    this.render();
  }

  #button(id) {
    const m = MATERIALS[id];
    const b = document.createElement('button');
    b.className = 'pill';
    b.textContent = MATERIAL_SHORT[id] ?? m.name;
    b.addEventListener('click', () => this.pick(id));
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

  /** The site's climate: a setting for the whole world, not an undoable step. */
  setClimate(id) {
    if (id === this.design.climate) return;
    this.design.climate = id;
    this.#renderFits();
    this.render();
    const c = CLIMATES[id], room = roomFit(this.design.state, id);
    const how = { Good: 'well', Fair: 'fairly', Poor: 'poorly' };
    this.toast(`${c.name} · ${c.note}${room ? ` · this room fits ${how[room.band]}` : ''}`);
    this.onClimate?.(id);
  }

  /** Each material's fit for the current climate: how faded its button is, and its title. */
  #renderFits() {
    const c = this.design.climate;
    for (const { id, b } of this.climateButtons) b.setAttribute('aria-pressed', String(id === c));
    for (const [id, b] of Object.entries(this.buttons)) {
      const f = climateFit(id, c), m = MATERIALS[id];
      b.dataset.fit = f.band;
      b.title = `${m.name} · ${m.note}\nReflects ${Math.round(m.rho * 100)} % of light\n${CLIMATES[c].name}: ${f.band.toLowerCase()} fit${f.good ? ` · ${f.good}` : ''}${f.poor ? ` · ${f.poor}` : ''}`;
    }
  }

  /** Not while a search plays or options are on show, or an edge is held: the room on screen is a preview. */
  #blocked() {
    if (this.feel.busy || this.edge.active) {
      this.toast('Finish the current step first (Esc cancels)');
      return true;
    }
    return false;
  }

  /** Put material `id` (null = none) on the surface you last pointed at; its own material again takes it off. */
  pick(id) {
    const current = this.design.state.materials?.[this.surface] ?? null;
    this.#apply([this.surface], id && id === current ? null : id, LABEL[this.surface]);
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
    const day = before != null && after != null ? ` · daylight ${before.toFixed(1)} → ${after.toFixed(1)} %` : '';
    this.toast(`${where} · ${name}${day}`);
    this.render();
  }

  #key() {
    const s = this.design.state;
    return `${this.surface}|${this.hover}|${this.hoverQuality}|${this.design.climate}|${JSON.stringify(s.materials ?? {})}|${(this.design.metrics?.() ?? 0).toFixed(2)}`;
  }

  /** Every frame: follow the surface you point at (in the room, not over a tray). */
  tick() {
    const hit = this.laser.hit;
    if (!this.pointer.overUI && hit && !hit.option && SURFACE_KINDS.has(hit.surface?.kind) && LABEL[hit.surface.id]) {
      if (hit.surface.id !== this.surface) this.surface = hit.surface.id;
    }
    if (this.#key() !== this.shown) this.render();
  }

  render() {
    const s = this.design.state, c = this.design.climate;
    const current = s.materials?.[this.surface] ?? null;
    const showId = this.hover ?? current;
    const m = showId ? MATERIALS[showId] : null;
    const df = this.design.metrics?.() ?? 0;
    this.shown = this.#key();

    this.el.target.textContent = LABEL[this.surface];
    for (const [id, b] of Object.entries(this.buttons)) b.setAttribute('aria-pressed', String(id === current));
    // The strip: the qualities of the material under the mouse, else the surface's own.
    this.el.qualities.classList.toggle('is-empty', !m); // fades; keeps its room (style.css .strip)
    if (m) for (const r of this.rows) r.dot.style.bottom = `calc(4px + ${(m.feel[r.id] * 100).toFixed(1)}% - ${(m.feel[r.id] * 8).toFixed(2)}px)`;
    const f = m ? climateFit(showId, c) : null;
    const caption = this.hoverQuality ?? (m
      ? `${m.name} · reflects ${Math.round(m.rho * 100)} % · ${f.band.toLowerCase()} fit`
      : 'Point at a surface, then pick');
    if (this.el.caption.textContent !== caption) this.el.caption.textContent = caption;
    const room = roomFit(s, c);
    this.el.room.textContent = `Daylight ${df.toFixed(1)} %${room ? ` · fit ${Math.round(room.score * 100)} %` : ''}`;
    this.el.all.disabled = !current;
    this.el.clear.disabled = !hasMaterials(s);
  }
}
