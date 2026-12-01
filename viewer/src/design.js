import { ROOM, toRhino, round } from './config.js';
import { WALLS, createState, cloneState, wallFrame, openingUV, openingFromUV, centre, dims, skylightsOf } from './generate/model.js';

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
  }

  commit(next, entry = null) {
    this.undoStack.push({ state: this.state, entry });
    this.state = next;
    if (entry) this.history.push(entry);
    this.onChange?.(this.state, entry ? 'approve' : 'edit');
  }

  /** Revert the last approval or sketched opening. Returns what was undone. */
  undo() {
    const last = this.undoStack.pop();
    if (!last) return null;
    this.state = last.state;
    if (last.entry) this.history.pop();
    this.onChange?.(this.state, 'undo');
    return last.entry || { kind: 'edit' };
  }

  /** An opening drawn by hand in Sketch mode (wall-local u / v). */
  addOpening(wallId, type, u0, v0, u1, v1) {
    const next = cloneState(this.state);
    const f = wallFrame(next, wallId);
    next.walls[wallId].openings.push(openingFromUV(f, u0, v0, u1, v1, type));
    this.commit(next);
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
    };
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
      state: this.state,
      history: this.history,
    };
  }

  send(link) {
    link.send(this.openingsMessage());
    link.send(this.designMessage());
  }
}
