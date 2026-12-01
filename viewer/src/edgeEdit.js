import * as THREE from 'three';
import { listEdges, edgeKey, edgeValue, snapEdge, applyEdge } from './generate/edit.js';
import { wallFrame, openingUV, skylightsOf } from './generate/model.js';
import { LINE, fatSegments, setSegments, setFatOpacity } from './ui/lines.js';
import { feetInches, signedFtIn, labelTexture, dimensionSegments } from './diffOverlay.js';

/**
 * Direct edge editing: point at an edge, click (or pinch) to grab it, move,
 * click again to set it. Not press-and-hold, so a pinch never has to be held.
 *
 *   window / doorway   its left and right sides slide along the wall, its sill
 *                      and head up and down (a doorway's bottom stays on the floor)
 *   skylight           each side slides across the ceiling
 *   wall               its floor line pushes the whole wall in or out along
 *                      its normal (the room gets wider or deeper)
 *   ceiling            any wall / ceiling junction raises or lowers it
 *
 * Hover: within a few px of an edge it thickens to the emphasis weight with
 * a faint bloom, 45° ticks at its ends and two small chevrons showing the one
 * way it moves; the readout beside the ring names it and its size.
 * Drag: the pointer ray is projected onto the surface the edge slides on (or
 * onto its axis, for the ceiling), the value snaps to the buildable rules
 * (key 3) or to whole inches, the room follows live (eased) and a dimension
 * string shows the new size. Click commits one history entry (Backspace
 * undoes it); Esc cancels.
 *
 * The rules (ranges, snapping) are pure and live in generate/edit.js.
 */

const TOL = { mouse: 10, hand: 16 }; // CSS px from the pointer to an edge
const PRIORITY = 3; // px: an opening's or skylight's own edge wins over the room line it sits on
const EASE = 22;    // 1/s: the drawn edge glides to the snapped value
const V = (a) => new THREE.Vector3(a[0], a[1], a[2]);
const cap = (s) => s[0].toUpperCase() + s.slice(1);

function dimLabel() {
  const mat = new THREE.SpriteMaterial({ sizeAttenuation: false, depthTest: false, depthWrite: false, transparent: true, opacity: 0 });
  const s = new THREE.Sprite(mat);
  s.center.set(0.5, 0.5);
  s.renderOrder = 30;
  s.visible = false;
  s.userData = { text: '', tex: null };
  // Constant on-screen size (the same rule as the diff overlay's labels).
  s.onBeforeRender = (renderer, scene, cam) => {
    const t = s.userData.tex;
    if (!t) return;
    const px = renderer.domElement.clientHeight || window.innerHeight;
    const h = (t.px * 2 * Math.tan(THREE.MathUtils.degToRad(cam.fov) / 2)) / px;
    s.scale.set(h * t.aspect, h, 1);
    s.updateMatrixWorld();
  };
  return s;
}

export class EdgeEditor {
  constructor({ scene, camera, laser, room, design, feel, hud }) {
    Object.assign(this, { camera, laser, room, design, feel, hud });
    this.group = new THREE.Group();
    this.group.name = 'edge-edit';
    this.group.visible = false;
    this.line = fatSegments(1, LINE.emphasis, { depthTest: false, renderOrder: 20 });
    // A very faint, wide, unoffset dark diffusion under it (two soft bands), so
    // the white line still separates from a pale ghost wall.
    this.shade = [5, 12].map((w) => {
      const g = fatSegments(1, LINE.emphasis * w, { depthTest: false, bloom: false, renderOrder: 19 });
      for (const p of g.userData.fat.parts) p.line.material.color.set(0x000000);
      return g;
    });
    this.marks = fatSegments(6, LINE.hair, { depthTest: false, bloom: false, renderOrder: 20 });
    this.dims = fatSegments(10, LINE.hair, { depthTest: false, bloom: false, renderOrder: 20 });
    this.labels = [dimLabel(), dimLabel()];
    this.group.add(...this.shade, this.line, this.marks, this.dims, ...this.labels);
    scene.add(this.group);
    this.amt = 0;      // highlight
    this.dimAmt = 0;   // live dimension
    this.hover = null; // { item, t }: the edge under the pointer, t along it
    this.drag = null;
    this.edges = [];
    this.edgesFor = null;
    this.committing = false; // main.js: the room rebuild of a commit keeps the light shafts steady
    this.tmp = new THREE.Vector3();
  }

  get active() {
    return !!this.drag;
  }

  // ------------------------------------------------------------ per frame
  /** After the laser has raycast. `allow` = nothing else owns the pointer (no search, not on the dial). */
  update(dt, pointer, allow) {
    if (this.drag) this.#dragUpdate(dt, pointer);
    else {
      const st = this.design.state;
      if (this.edgesFor !== st) { this.edges = listEdges(st); this.edgesFor = st; }
      this.hover = allow ? this.#pick(pointer, pointer.source === 'hand' ? TOL.hand : TOL.mouse) : null;
      this.laser.labelOverride = this.hover ? describe(st, this.hover.item.edge) : null;
    }
    const k = 1 - Math.exp(-dt * 14);
    this.amt += ((this.drag || this.hover ? 1 : 0) - this.amt) * k;
    this.dimAmt += ((this.drag ? 1 : 0) - this.dimAmt) * k;
    const it = this.drag ? this.drag.live : this.hover?.item;
    if (it) this.#drawEdge(it, this.drag ? this.drag.t : this.hover.t);
    setFatOpacity(this.line, this.amt * (this.drag ? 1 : 0.85));
    for (const g of this.shade) setFatOpacity(g, this.amt * 0.06);
    setFatOpacity(this.marks, this.amt * 0.75);
    setFatOpacity(this.dims, this.dimAmt * 0.95);
    for (const l of this.labels) l.material.opacity = this.dimAmt;
    this.dims.visible = this.dimAmt > 0.01;
    this.group.visible = this.amt > 0.01 || this.dimAmt > 0.01;
  }

  // ------------------------------------------------------------ actions
  /** Grab the hovered edge. Returns true when one was grabbed. */
  grab() {
    if (!this.hover || this.drag) return false;
    const { item, t } = this.hover;
    const base = this.design.state;
    const value = edgeValue(base, item.edge);
    const pl = item.plane;
    this.drag = {
      edge: item.edge, key: edgeKey(item.edge), base, value,
      target: value, disp: value, shown: value, state: base, live: item, t,
      anchor: V(item.a).lerp(V(item.b), t),
      axis: V(item.axis),
      plane: pl ? new THREE.Plane().setFromNormalAndCoplanarPoint(V(pl.normal), V(pl.point)) : null,
    };
    // Measured from where the pointer is now, so grabbing never jumps.
    this.drag.p0 = this.#project(this.laser.raycaster.ray) ?? this.drag.anchor.clone();
    this.hover = null;
    this.room.diff.clear(); // the live dimension speaks while dragging; the diff follows the commit
    this.feel.setArmed(false); // passing over the dial mid-drag doesn't wake it
    this.laser.labelOverride = '';
    this.#layoutDims();
    return true;
  }

  /** Set the grabbed edge where it is (one history entry). */
  commit() {
    const d = this.drag;
    if (!d) return false;
    this.#end();
    if (Math.abs(d.target - d.value) < 1e-6) {
      this.room.update(this.design.state, { steady: true });
      this.hud.toast('No change');
      return true;
    }
    const next = applyEdge(d.base, d.edge, d.target);
    // A hand-set height on a built ceiling: walls leave it alone from now on.
    if (d.edge.kind === 'height' && next.ceilingLocked) next.ceilingBy = 'ceiling';
    const title = titleOf(d.base, d.edge, d.target);
    const entry = {
      at: new Date().toISOString(),
      kind: 'edit', // by hand (no `target` / `wall`: those count the feel steps)
      surface: d.edge.kind === 'opening' || d.edge.kind === 'wall' ? d.edge.wall : 'ceiling',
      edge: { ...d.edge },
      from: Math.round(d.value * 1e4) / 1e4,
      to: Math.round(d.target * 1e4) / 1e4,
      units: 'm',
      title,
    };
    this.room.diff.setBase(d.base);
    this.committing = true;
    try {
      this.design.commit(next, entry); // -> room.update + exchange
    } finally {
      this.committing = false;
    }
    this.room.diff.release(); // the before / after lingers, then fades
    this.hud.toast(title);
    return true;
  }

  cancel() {
    if (!this.drag) return false;
    this.#end();
    this.room.update(this.design.state, { steady: true });
    this.hud.toast('Edit cancelled');
    return true;
  }

  #end() {
    this.drag = null;
    this.edgesFor = null;
    this.feel.setArmed(true);
    this.laser.labelOverride = null;
  }

  // ------------------------------------------------------------ dragging
  #dragUpdate(dt, pointer) {
    const d = this.drag;
    if (pointer.mode !== 'idle') {
      const p = this.#project(this.laser.raycaster.ray);
      if (p) {
        const raw = d.value + p.sub(d.p0).dot(d.axis);
        d.target = snapEdge(d.base, d.edge, raw, { buildable: this.feel.buildable });
      }
    }
    // Ease the drawing, snap the value.
    d.disp += (d.target - d.disp) * (1 - Math.exp(-dt * EASE));
    if (Math.abs(d.target - d.disp) < 1e-4) d.disp = d.target;
    if (d.disp !== d.shown) {
      d.shown = d.disp;
      d.state = applyEdge(d.base, d.edge, d.disp);
      this.room.update(d.state, { steady: true, quiet: true });
      d.live = listEdges(d.state).find((e) => edgeKey(e.edge) === d.key) ?? d.live;
    }
    this.#layoutDims();
  }

  /** The pointer ray on the surface the edge slides on, else the nearest point on its axis. */
  #project(ray) {
    const d = this.drag;
    if (d.plane && Math.abs(d.plane.normal.dot(ray.direction)) > 0.08) {
      const p = ray.intersectPlane(d.plane, this.tmp);
      if (p && p.distanceTo(ray.origin) < 60) return p.clone();
    }
    const A = d.axis, w = d.anchor.clone().sub(ray.origin);
    const b = A.dot(ray.direction), den = 1 - b * b;
    if (den < 1e-4) return null; // looking straight down the axis
    const s = (b * ray.direction.dot(w) - A.dot(w)) / den;
    return d.anchor.clone().addScaledVector(A, s);
  }

  // ------------------------------------------------------------ hover
  #pick(pointer, tol) {
    const W = window.innerWidth, H = window.innerHeight;
    const px = pointer.x * W, py = pointer.y * H;
    let best = null, bs = Infinity;
    for (const item of this.edges) {
      const s = this.#screen(item.a, item.b, W, H);
      if (!s) continue;
      const dx = s.x1 - s.x0, dy = s.y1 - s.y0, L2 = dx * dx + dy * dy;
      const f = L2 > 1e-6 ? Math.min(1, Math.max(0, ((px - s.x0) * dx + (py - s.y0) * dy) / L2)) : 0;
      const dist = Math.hypot(s.x0 + f * dx - px, s.y0 + f * dy - py);
      if (dist > tol) continue;
      const own = item.edge.kind === 'opening' || item.edge.kind === 'skylight';
      const score = dist - (own ? PRIORITY : 0);
      if (score < bs) {
        bs = score;
        // Back to a fraction along the 3D edge (perspective-correct enough for placing marks).
        best = { item, t: Math.min(0.98, Math.max(0.02, s.t0 + f * (s.t1 - s.t0))) };
      }
    }
    return best;
  }

  /** A 3D segment on screen (CSS px), clipped to the near plane; t0 / t1 = its fractions of the edge. */
  #screen(a, b, W, H) {
    const cam = this.camera;
    const A = this.tmp.set(a[0], a[1], a[2]).applyMatrix4(cam.matrixWorldInverse).clone();
    const B = this.tmp.set(b[0], b[1], b[2]).applyMatrix4(cam.matrixWorldInverse).clone();
    const zn = -cam.near * 1.5;
    if (A.z > zn && B.z > zn) return null; // behind you
    let t0 = 0, t1 = 1;
    if (A.z > zn) { t0 = (zn - A.z) / (B.z - A.z); A.lerp(B, t0); }
    else if (B.z > zn) { t1 = (zn - A.z) / (B.z - A.z); B.lerp(A, 1 - t1); }
    A.applyMatrix4(cam.projectionMatrix);
    B.applyMatrix4(cam.projectionMatrix);
    return {
      x0: (A.x + 1) / 2 * W, y0: (1 - A.y) / 2 * H,
      x1: (B.x + 1) / 2 * W, y1: (1 - B.y) / 2 * H,
      t0, t1,
    };
  }

  /** Metres per CSS px at a world point. */
  #perPx(p) {
    const depth = Math.max(0.05, -this.tmp.copy(p).applyMatrix4(this.camera.matrixWorldInverse).z);
    return (depth * 2 * Math.tan(THREE.MathUtils.degToRad(this.camera.fov) / 2)) / window.innerHeight;
  }

  // ------------------------------------------------------------ drawing
  #drawEdge(item, t) {
    const a = V(item.a), b = V(item.b), axis = V(item.axis);
    const seg0 = [a.x, a.y, a.z, b.x, b.y, b.z];
    setSegments(this.line, seg0);
    for (const g of this.shade) setSegments(g, seg0);
    const dir = b.clone().sub(a).normalize();
    const pts = [];
    const seg = (p, q) => pts.push(p.x, p.y, p.z, q.x, q.y, q.z);
    // 45° ticks at both ends, like a dimension line: "this can be measured, and moved".
    for (const P of [a, b]) {
      const k = this.#perPx(P) * 5;
      const tk = dir.clone().add(axis).normalize().multiplyScalar(k);
      seg(P.clone().sub(tk), P.clone().add(tk));
    }
    // Two small chevrons beside the pointer, pointing the two ways it moves.
    const m = a.clone().lerp(b, t);
    const k = this.#perPx(m);
    for (const s of [1, -1]) {
      const tip = m.clone().addScaledVector(axis, s * 11 * k);
      const back = m.clone().addScaledVector(axis, s * 7.5 * k);
      seg(tip, back.clone().addScaledVector(dir, 3.5 * k));
      seg(tip, back.clone().addScaledVector(dir, -3.5 * k));
    }
    setSegments(this.marks, pts);
  }

  /** The live dimension(s) of the edge being dragged, in the diff overlay's style. */
  #layoutDims() {
    const d = this.drag;
    const specs = dimsFor(d, this.room.state ?? d.state, this.#perPx(d.anchor));
    const pts = [];
    specs.forEach((sp, i) => {
      const dim = dimensionSegments(sp.P0, sp.P1, sp.n, sp.off);
      const l = this.labels[i];
      if (dim) pts.push(...dim.pts);
      l.position.copy(dim ? dim.mid : sp.P1);
      if (l.userData.text !== sp.text) {
        const tex = labelTexture(sp.text, 'dim');
        l.material.map = tex.tex;
        l.material.needsUpdate = true;
        l.userData = { text: sp.text, tex };
      }
      l.visible = true;
    });
    for (let i = specs.length; i < this.labels.length; i++) this.labels[i].visible = false;
    if (!pts.length) pts.push(0, -50, 0, 0, -50, 0); // nothing to draw (kept off-screen)
    setSegments(this.dims, pts);
  }
}

// ------------------------------------------------------------ words
const SIDE_WORD = { left: 'width', right: 'width', sill: 'sill', head: 'height' };

/** What an edge sets, measured in `state` at value x. */
function measure(state, e, x) {
  if (e.kind === 'opening') {
    const f = wallFrame(state, e.wall);
    const [u0, v0, u1] = openingUV(f, state.walls[e.wall].openings[e.index]);
    if (e.side === 'left') return u1 - x;
    if (e.side === 'right') return x - u0;
    if (e.side === 'head') return x - v0; // the opening's height
    return x; // the sill's height above the floor
  }
  if (e.kind === 'skylight') {
    const o = skylightsOf(state)[e.index];
    const k = e.side[0];
    return e.side.endsWith('0') ? o[`${k}1`] - x : x - o[`${k}0`];
  }
  return x;
}

/** The readout beside the ring while hovering: what this edge is, and its size now. */
function describe(state, e) {
  const x = edgeValue(state, e);
  if (e.kind === 'opening') {
    const o = state.walls[e.wall].openings[e.index];
    return `${cap(e.wall)} wall · ${o.type} ${SIDE_WORD[e.side]} ${feetInches(measure(state, e, x))}`;
  }
  if (e.kind === 'skylight') return `Ceiling · skylight ${e.side[0] === 'x' ? 'width' : 'depth'} ${feetInches(measure(state, e, x))}`;
  if (e.kind === 'wall') {
    const f = wallFrame(state, e.wall);
    const { x0, x1, z0, z1 } = state.bounds;
    return `${cap(e.wall)} wall · room ${f.bound[0] === 'z' ? 'depth' : 'width'} ${feetInches(f.bound[0] === 'z' ? z1 - z0 : x1 - x0)}`;
  }
  return `Ceiling height ${feetInches(state.height)}`;
}

/** The history title of a committed edit, e.g. Edited north wall window width 5'-11". */
function titleOf(state, e, x) {
  if (e.kind === 'opening') {
    const o = state.walls[e.wall].openings[e.index];
    return `Edited ${e.wall} wall ${o.type} ${SIDE_WORD[e.side]} ${feetInches(measure(state, e, x))}`;
  }
  if (e.kind === 'skylight') return `Edited skylight ${e.side[0] === 'x' ? 'width' : 'depth'} ${feetInches(measure(state, e, x))}`;
  if (e.kind === 'wall') return `Moved ${e.wall} wall ${signedFtIn(x)}`;
  return `Set ceiling height ${feetInches(x)}`;
}

/**
 * Dimension strings for a drag: geometry from the room on screen (eased),
 * values from the snapped target, so the number is always the one you get.
 *   P0, P1, n, off   as dimensionSegments (diffOverlay.js); text
 * A wall's move and the ceiling height are drawn ~44 px to the side of
 * where the edge was grabbed, so the value never sits under the ring.
 */
function dimsFor(d, state, perPx) {
  const e = d.edge, x = d.target;
  const OFF = 0.25, V3 = (a, b, c) => new THREE.Vector3(a, b, c);
  if (e.kind === 'opening') {
    const f = wallFrame(state, e.wall);
    const op = state.walls[e.wall].openings[e.index];
    if (!op) return [];
    const [u0, v0, u1, v1] = openingUV(f, op);
    const O = V(f.origin).addScaledVector(V(f.normal), 0.012), U = V(f.u);
    const at = (u, v) => O.clone().addScaledVector(U, u).setY(v);
    const H = state.height, L = f.length;
    if (e.side === 'left' || e.side === 'right') {
      // Width below the sill (above the head for a low sill or a doorway).
      const below = v0 >= OFF + 0.1;
      const y = below ? v0 : v1;
      return [{ P0: at(u0, y), P1: at(u1, y), n: V3(0, below ? -1 : 1, 0), off: Math.min(OFF, below ? v0 - 0.05 : H - v1 - 0.05), text: feetInches(measure(d.base, e, x)) }];
    }
    // Height on the side with more wall; dragging the sill also chains its height above the floor.
    const right = L - u1 >= u0;
    const hu = right ? u1 : u0, n = U.clone().multiplyScalar(right ? 1 : -1), off = Math.min(OFF, (right ? L - u1 : u0) - 0.05);
    const [b0, b1] = openingUV(wallFrame(d.base, e.wall), d.base.walls[e.wall].openings[e.index]).filter((_, i) => i % 2);
    const tall = e.side === 'sill' ? b1 - x : x - b0;
    const out = [{ P0: at(hu, v0), P1: at(hu, v1), n, off, text: feetInches(tall) }];
    if (e.side === 'sill' && v0 > 0.05) out.push({ P0: at(hu, 0), P1: at(hu, v0), n, off, text: feetInches(x) });
    return out;
  }
  if (e.kind === 'skylight') {
    const o = skylightsOf(state)[e.index];
    if (!o) return [];
    const y = state.height - 0.012, bb = state.bounds;
    if (e.side[0] === 'x') {
      const sz = o.z0 - bb.z0 > bb.z1 - o.z1 ? -1 : 1, ez = sz < 0 ? o.z0 : o.z1;
      return [{ P0: V3(o.x0, y, ez), P1: V3(o.x1, y, ez), n: V3(0, 0, sz), off: OFF, text: feetInches(measure(d.base, e, x)) }];
    }
    const sx = o.x0 - bb.x0 > bb.x1 - o.x1 ? -1 : 1, ex = sx < 0 ? o.x0 : o.x1;
    return [{ P0: V3(ex, y, o.z0), P1: V3(ex, y, o.z1), n: V3(sx, 0, 0), off: OFF, text: feetInches(measure(d.base, e, x)) }];
  }
  if (e.kind === 'wall') {
    // From where the wall stood to where it is, on the floor beside the pointer.
    const P0 = d.anchor.clone().setY(0.012);
    const P1 = P0.clone().addScaledVector(d.axis, d.disp);
    const f = wallFrame(d.base, e.wall);
    return [{ P0, P1, n: V(f.u), off: 44 * perPx, text: x ? signedFtIn(x) : '0"' }];
  }
  // Ceiling: floor to ceiling, on the wall where it was grabbed.
  const f = wallFrame(d.base, e.wall);
  const P0 = d.anchor.clone().setY(0).addScaledVector(V(f.normal), 0.012);
  const dh = x - d.value;
  return [{ P0, P1: P0.clone().setY(state.height), n: V(f.u), off: 44 * perPx, text: `${feetInches(x)}${Math.abs(dh) > 1e-6 ? ` · ${signedFtIn(dh)}` : ''}` }];
}
