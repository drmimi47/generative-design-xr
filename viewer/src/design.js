import { ROOM, toRhino, round } from './config.js';
import { WALLS, createState, cloneState, wallFrame, openingUV, centre, dims, skylightsOf } from './generate/model.js';
import { daylight, reflectances } from './generate/metrics.js';
import {
  MATERIALS, SURFACES, withMaterial, CLIMATES, CLIMATE_DEFAULT, climateFit, roomFit, THICKNESS, srgb,
} from './generate/materials.js';

/**
 * The single source of truth for what has been built: the design state, an
 * undo stack, and the history of every approved generative step (what was
 * asked, what was searched, what was chosen). Grasshopper receives it through
 * the vision server (exchange/openings.json + exchange/design.json).
 */
export class Design {
  constructor() {
    this.state = createState(ROOM);
    this.undoStack = [];
    this.history = [];
    this.onChange = null; // (state, reason) => void
    // (next, previous) => the state to keep: the walkable world (world.js)
    // syncs shared walls with the neighbours here and sets state.env.
    this.prepare = null;
    // (state) => may the room go back to this state? (world.js: not into a neighbour)
    this.canRestore = null;
    // The site's climate (generate/materials.js CLIMATES): one for the whole
    // world, a setting rather than a step (it survives walking between rooms).
    this.climate = CLIMATE_DEFAULT;
  }

  commit(next, entry = null) {
    this.undoStack.push({ state: this.state, entry });
    const prev = this.state;
    this.state = this.prepare ? this.prepare(next, prev) : next;
    if (entry) this.history.push(entry);
    this.onChange?.(this.state, entry ? 'approve' : 'edit');
  }

  /**
   * Revert the last approval or edge edit. Returns what was undone (its
   * history entry), null if there is nothing to undo, or { blocked: true }
   * when the older room would run into a room built next to it since.
   */
  undo() {
    const last = this.undoStack.at(-1);
    if (!last) return null;
    if (this.canRestore && !this.canRestore(last.state)) return { blocked: true };
    this.undoStack.pop();
    const prev = this.state;
    this.state = this.prepare ? this.prepare(last.state, prev) : last.state;
    if (last.entry) this.history.pop();
    this.onChange?.(this.state, 'undo');
    return last.entry || { kind: 'edit' };
  }

  /**
   * Put material `mat` (generate/materials.js; null = none) on surfaces `ids`.
   * A step like any other: undoable, and in the history sent to Grasshopper.
   * Returns its history entry, or null when nothing would change.
   */
  setMaterial(ids, mat, title) {
    const from = Object.fromEntries(ids.map((id) => [id, this.state.materials?.[id] ?? null]));
    if (ids.every((id) => from[id] === (mat ?? null))) return null;
    const next = cloneState(this.state);
    next.materials = withMaterial(this.state.materials, ids, mat);
    if (!Object.keys(next.materials).length) delete next.materials;
    const entry = {
      at: new Date().toISOString(),
      kind: 'material', // by hand, like an edge edit (no `target` / `wall`: those count the feel steps)
      surfaces: [...ids],
      from,
      to: mat ?? null,
      title,
    };
    this.commit(next, entry);
    return entry;
  }

  /** The room's average daylight factor (%), cached per state (the materials card reads it every frame). */
  metrics() {
    if (this.dayFor !== this.state || this.dayScreens !== this.state.screens) {
      this.dayFor = this.state;
      this.dayScreens = this.state.screens;
      this.day = daylight(this.state).avg;
    }
    return this.day;
  }

  /**
   * How much sky each opening's system lets through (openings/layer.js
   * screens(); null = no systems). Not a step: the systems are a layer over
   * the design, so this goes on whatever state is current, and is read by
   * daylight() (metrics.js), the feel dial and the search. Returns true if it
   * changed anything.
   */
  setScreens(screens) {
    const same = (a, b) => a === b || (!!a && !!b && Object.keys(a).length === Object.keys(b).length && Object.keys(a).every((k) => Math.abs(a[k] - (b[k] ?? -1)) < 1e-4));
    if (same(this.state.screens ?? null, screens ?? null)) return false;
    if (screens) this.state.screens = screens;
    else delete this.state.screens;
    this.onChange?.(this.state, 'screens');
    return true;
  }

  /**
   * Work on another room of the world (world.js): its state, undo stack and
   * history come in, this room's go out (returned). No onChange: the caller
   * rebuilds the view.
   */
  swap(room) {
    const out = { state: this.state, undoStack: this.undoStack, history: this.history };
    this.state = room.state;
    this.undoStack = room.undoStack;
    this.history = room.history;
    return out;
  }

  // ------------------------------------------------------------ exchange
  /**
   * The existing `openings` message, unchanged in shape. Grasshopper builds a
   * room CENTRED on the origin, so every coordinate is shifted by the room
   * centre here; walls that moved still line up with their openings.
   *
   * Skylights go in a separate `skylights` array (the Grasshopper reader
   * iterates `openings` and expects wall openings only). Each one is a
   * rectangle in the ceiling plane, in the same frame convention as the
   * ceiling surface (origin at its x0 / z0 corner, axisU = +x east, axisV =
   * +z south in the viewer, normal pointing down into the room).
   */
  openingsMessage() {
    const s = this.state;
    const [cx, cz] = centre(s);
    const P = (x, y, z) => toRhino({ x: x - cx, y, z: z - cz });
    const D = (x, y, z) => toRhino({ x, y, z });
    const openings = [];
    for (const id of WALLS) {
      const f = wallFrame(s, id);
      for (const o of s.walls[id].openings) {
        const [u0, v0, u1, v1] = openingUV(f, o);
        const at = (u, v) => P(f.origin[0] + f.u[0] * u, v, f.origin[2] + f.u[2] * u);
        openings.push({
          id: openings.length + 1,
          type: o.type,
          surface: id,
          uv: [round(u0), round(v0)],
          width: round(u1 - u0),
          height: round(v1 - v0),
          sill: round(v0),
          center: at((u0 + u1) / 2, (v0 + v1) / 2),
          origin: P(...f.origin),
          axisU: D(...f.u),
          axisV: D(0, 1, 0),
          normal: D(...f.normal),
          surfaceSize: [round(f.length), round(s.height)],
        });
      }
    }
    const skylights = skylightsOf(s).map((o, i) => ({
      id: i + 1,
      type: o.type || 'skylight',
      surface: 'ceiling',
      width: round(o.x1 - o.x0), // along axisU
      depth: round(o.z1 - o.z0), // along axisV
      center: P((o.x0 + o.x1) / 2, s.height, (o.z0 + o.z1) / 2),
      origin: P(o.x0, s.height, o.z0),
      axisU: D(1, 0, 0),
      axisV: D(0, 0, 1),
      normal: D(0, -1, 0),
      corners: [P(o.x0, s.height, o.z0), P(o.x1, s.height, o.z0), P(o.x1, s.height, o.z1), P(o.x0, s.height, o.z1)],
    }));
    const d = dims(s);
    return {
      type: 'openings',
      room: { width: round(d.width), depth: round(d.depth), height: round(d.height) },
      units: 'm',
      frame: 'rhino-z-up',
      openings,
      skylights,
      // Added for materials (readers that don't know them ignore them):
      // each surface's material for Grasshopper to build (null = none: the
      // definition's own wall thickness and layer), and the site's climate.
      materials: this.#materialsForRhino(),
      climate: { id: this.climate, name: CLIMATES[this.climate].name },
      // Added for the opening systems: the screen in each window as a mesh
      // (vertices x, y, z, ... and triangles a, b, c, ...), in this frame, so
      // Rhino shows the very pattern the viewer shows. Empty when they're off.
      screens: (this.openingScreens?.() ?? []).map((m) => {
        const vertices = [];
        for (let i = 0; i < m.v.length; i += 3) vertices.push(...P(m.v[i], m.v[i + 1], m.v[i + 2]));
        return {
          key: m.key, system: m.system, open: m.open == null ? null : round(m.open),
          center: P(m.centre.x, m.centre.y, m.centre.z), vertices, faces: m.f,
        };
      }),
    };
  }

  /** Per surface: { id, name, reflectance, thickness (m), color (sRGB 0..255), fit } or null. */
  #materialsForRhino() {
    return Object.fromEntries(SURFACES.map((id) => {
      const m = this.state.materials?.[id];
      const mat = m && MATERIALS[m];
      if (!mat) return [id, null];
      const f = climateFit(m, this.climate);
      return [id, {
        id: m, name: mat.name, reflectance: mat.rho, thickness: THICKNESS[m], color: srgb(mat),
        fit: { score: round(f.score), band: f.band },
      }];
    }));
  }

  /** Full state + generative history, for documentation and later merges. */
  designMessage() {
    const d = dims(this.state);
    return {
      type: 'design',
      units: 'm',
      room: { width: round(d.width), depth: round(d.depth), height: round(d.height) },
      // The ceiling: whether a step built it, who set its height, and its
      // skylights (world x / z, viewer frame; also inside `state.ceiling`).
      ceiling: {
        height: round(d.height),
        locked: !!this.state.ceilingLocked,
        by: this.state.ceilingBy ?? null,
        skylights: skylightsOf(this.state).map((o) => ({
          x0: round(o.x0), x1: round(o.x1), z0: round(o.z0), z1: round(o.z1),
          width: round(o.x1 - o.x0), depth: round(o.z1 - o.z0), type: o.type || 'skylight',
        })),
      },
      state: withoutEnv(this.state),
      // What each surface is made of (null = none, the neutral surface), with
      // its reflectance, and the room reflectances the daylight score used.
      materials: {
        surfaces: Object.fromEntries(SURFACES.map((id) => {
          const m = this.state.materials?.[id] ?? null;
          return [id, m && MATERIALS[m] ? { id: m, name: MATERIALS[m].name, reflectance: MATERIALS[m].rho } : null];
        })),
        reflectance: Object.fromEntries(Object.entries(reflectances(this.state)).map(([k, v]) => [k, round(v)])),
      },
      // The site's climate, and how well each surface's material suits it (0..1).
      climate: (() => {
        const c = this.climate, room = roomFit(this.state, c);
        return {
          id: c,
          name: CLIMATES[c].name,
          roomFit: room ? { score: round(room.score), band: room.band } : null,
          surfaces: Object.fromEntries(SURFACES.map((id) => {
            const m = this.state.materials?.[id];
            const f = m ? climateFit(m, c) : null;
            return [id, f ? { score: round(f.score), band: f.band, good: f.good, poor: f.poor } : null];
          })),
        };
      })(),
      history: this.history,
      // The parametric systems in the openings (src/openings), if on, with how
      // much sky each lets through (`open`, measured: it scales that opening's daylight).
      openingSystems: this.openingSystems?.() ?? null,
    };
  }

  send(link) {
    link.send(this.openingsMessage());
    link.send(this.designMessage());
  }
}

/** The state as it always was (no world neighbours), for the exchange files. */
function withoutEnv(state) {
  if (!state.env) return state;
  const { env, ...rest } = state; // eslint-disable-line no-unused-vars
  return rest;
}
