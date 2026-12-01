import * as THREE from 'three';
import { CSS2DObject } from 'three/examples/jsm/renderers/CSS2DRenderer.js';
import { LINE, bloomBlur, diffuseBlur, fatSegments, setSegments, setFatOpacity, loopSegments, circleSegments } from './ui/lines.js';

// UI chrome is colourless: white hairlines and type over a soft dark shadow.
const WHITE = '#ffffff';

/**
 * SKETCH mode (K): drawing an opening on a wall by hand, in three pinches.
 * The feel-driven generative loop (feel.js) is the main way to shape the
 * room; this stays as the precise, manual fallback.
 *
 *   1. pinch   -> anchor one corner
 *      move    -> a live rectangle follows the laser (snapped to 5 cm), with
 *                 its size, sill height and offset from the nearest corner
 *   2. pinch   -> the outline is set; "Window" / "Doorway" options appear on
 *                 the wall beside it (hovering one previews it)
 *   3. pinch on an option -> committed into the design (onCommit), where it
 *                 becomes a real hole and counts toward daylight
 *
 * Everything here lives in the 3D scene (no DOM panels for the choice), so the
 * same interaction works unchanged in a headset later.
 */

const SNAP = 0.05;       // m
const MIN_SIZE = 0.3;    // m, smallest opening we accept
const clamp = THREE.MathUtils.clamp;
const snap = (x) => Math.round(x / SNAP) * SNAP;
const UNIT = new THREE.PlaneGeometry(1, 1); // shared, never disposed

const STYLE = {
  draft: { color: new THREE.Color(WHITE), opacity: 0.08 },
  window: { color: new THREE.Color(WHITE), opacity: 0.32 },
  doorway: { color: new THREE.Color('#000000'), opacity: 0.55 },
};

const flatMat = (color, opacity = 1, offset = -6) =>
  new THREE.MeshBasicMaterial({
    color, transparent: true, opacity, depthWrite: false, toneMapped: false,
    polygonOffset: true, polygonOffsetFactor: offset,
  });

/** A group whose local x/y axes are the wall's u/v, sitting just off the wall. */
function wallGroup(s, lift) {
  const g = new THREE.Group();
  g.quaternion.setFromRotationMatrix(new THREE.Matrix4().makeBasis(s.u, s.v, s.normal));
  g.position.copy(s.origin).addScaledVector(s.normal, lift);
  g.renderOrder = 12;
  return g;
}

export const wallPoint = (s, u, v) => s.origin.clone().addScaledVector(s.u, u).addScaledVector(s.v, v);

/**
 * Filled rectangle with a frame, in wall-local coordinates. The frame is a
 * screen-width line at the regular weight (ui/lines.js) with a faint bloom,
 * so it reads the same near or far, head-on or at a slant.
 */
class RectView {
  constructor({ color, opacity }) {
    this.group = new THREE.Group();
    this.fill = new THREE.Mesh(UNIT, flatMat(color, opacity));
    this.frame = fatSegments(4, LINE.regular, { renderOrder: 12 });
    this.group.add(this.fill, this.frame);
    this.fillOpacity = opacity;
    this.pts = new Float32Array(24);
  }

  set(u0, v0, u1, v1) {
    const w = Math.max(u1 - u0, 1e-4), h = Math.max(v1 - v0, 1e-4);
    const cx = (u0 + u1) / 2, cy = (v0 + v1) / 2;
    this.fill.position.set(cx, cy, 0);
    this.fill.scale.set(w, h, 1);
    const z = 0.0005;
    this.pts.set(loopSegments([[u0, v0, z], [u1, v0, z], [u1, v1, z], [u0, v1, z]]));
    setSegments(this.frame, this.pts);
  }

  setOpacity(k) {
    this.fill.material.opacity = this.fillOpacity * k;
    setFatOpacity(this.frame, k);
  }
}

/** A thin ink dimension line with a label at its midpoint (wall-local). */
class Dim {
  constructor(parent, className = 'dim-label') {
    // A hairline (ui/lines.js), at a true 1 CSS px.
    this.line = fatSegments(1, LINE.hair, { opacity: 0.9, bloom: false, renderOrder: 12 });
    this.pts = new Float32Array(6);
    this.el = document.createElement('div');
    this.el.className = className;
    this.label = new CSS2DObject(this.el);
    parent.add(this.line, this.label);
    this.text = '';
  }

  set(x0, y0, x1, y1, value, visible = true) {
    const show = visible && value >= 0.05;
    this.line.visible = show;
    this.label.visible = show;
    if (!show) return;
    this.pts.set([x0, y0, 0.002, x1, y1, 0.002]);
    setSegments(this.line, this.pts);
    this.label.position.set((x0 + x1) / 2, (y0 + y1) / 2, 0.002);
    const text = `${value.toFixed(2)} m`;
    if (text !== this.text) this.el.textContent = this.text = text;
  }
}

// --------------------------------------------------------------- buttons
const ICONS = {
  window: (g) => {
    g.strokeRect(8, 8, 64, 64);
    g.beginPath(); g.moveTo(40, 8); g.lineTo(40, 72); g.moveTo(8, 40); g.lineTo(72, 40); g.stroke();
  },
  doorway: (g) => {
    g.beginPath(); g.moveTo(16, 74); g.lineTo(16, 8); g.lineTo(64, 8); g.lineTo(64, 74);
    g.moveTo(4, 74); g.lineTo(76, 74); g.stroke();
    g.beginPath(); g.arc(54, 44, 4, 0, Math.PI * 2); g.fill();
  },
  cancel: (g) => {
    g.beginPath(); g.moveTo(22, 22); g.lineTo(58, 58); g.moveTo(58, 22); g.lineTo(22, 58); g.stroke();
  },
};

/** cpc: canvas px per CSS px at the button's on-screen size (for the line weights). */
function buttonTexture(W, H, label, icon, hover, ghost, cpc) {
  const c = document.createElement('canvas');
  c.width = W; c.height = H;
  const g = c.getContext('2d');
  const pad = 26, x = pad, y = pad, w = W - pad * 2, h = H - pad * 2;
  const pill = () => { g.beginPath(); g.roundRect(x, y, w, h, h * 0.22); };
  // Pure white, luminous: a very wide, very faint unoffset dark diffusion, a
  // faint white bloom, then the crisp white; the glow scales with the stroke
  // (ui/lines.js), converted to canvas px at the button's on-screen size.
  const stroke = hover ? LINE.emphasis : LINE.regular;
  const luminous = (draw) => {
    g.save();
    g.shadowOffsetX = g.shadowOffsetY = 0;
    g.shadowColor = 'rgba(0, 0, 0, 0.16)'; g.shadowBlur = diffuseBlur(stroke, cpc); draw();
    g.shadowColor = 'rgba(255, 255, 255, 0.4)'; g.shadowBlur = bloomBlur(stroke, cpc); draw();
    g.restore();
    draw();
  };

  // A pure white outline, regular (emphasis and a whisper of light on hover).
  // (A whisper of dark translucency so it holds over a bright, unbuilt wall.)
  pill(); g.fillStyle = hover ? 'rgba(255, 255, 255, 0.1)' : 'rgba(14, 14, 18, 0.16)'; g.fill();
  luminous(() => {
    pill();
    g.lineWidth = stroke * cpc;
    g.strokeStyle = '#ffffff';
    g.stroke();
  });

  const fg = ghost && !hover ? 'rgba(255, 255, 255, 0.86)' : '#ffffff';
  const s = h / 168; // icon/text scale relative to the main button
  luminous(() => {
    g.save();
    g.translate(x + h * 0.36, y + h / 2 - 40 * s);
    g.scale(s, s);
    g.strokeStyle = fg; g.fillStyle = fg;
    g.lineWidth = (LINE.regular * cpc) / s; g.lineCap = 'round'; g.lineJoin = 'round'; // icon strokes: regular
    ICONS[icon](g);
    g.restore();
    g.fillStyle = fg;
    // The UI's one family, medium (sentence case labels: Window / Doorway / Cancel).
    g.font = `${hover ? 500 : 400} ${Math.round(64 * s)}px "Helvetica Neue", Helvetica, Arimo, Arial, sans-serif`;
    g.textBaseline = 'middle';
    g.fillText(label, x + h * 0.36 + 104 * s, y + h / 2 + 3 * s);
  });

  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 4;
  return t;
}

const BUTTONS = [
  { id: 'window', label: 'Window', W: 620, H: 220 },
  { id: 'doorway', label: 'Doorway', W: 620, H: 220 },
  { id: 'cancel', label: 'Cancel', W: 440, H: 180, ghost: true },
];

// ------------------------------------------------------------------ tool
export class OpeningTool {
  constructor(scene, camera, laser, hud) {
    this.scene = scene;
    this.camera = camera;
    this.laser = laser;
    this.hud = hud;
    this.state = 'idle'; // 'idle' | 'drawing' | 'choosing'
    this.draft = null;
    this.buttons = [];
    this.hovered = null;
    this.active = false; // Sketch mode on?
    this.onCommit = null; // (type, wallId, u0, v0, u1, v1) => void
  }

  setActive(on) {
    if (!on) this.cancel(true);
    this.active = on;
    if (on) this.#step();
  }

  get busy() {
    return this.state !== 'idle';
  }

  /** A pinch / click. Returns true when the opening tool consumed it. */
  press(hit) {
    if (this.state === 'idle') {
      if (hit.surface.kind !== 'wall') return false;
      this.#start(hit);
      return true;
    }
    if (this.state === 'drawing') {
      if (hit.surface === this.draft.surface) this.#track(hit);
      const [u0, v0, u1, v1] = this.draft.rect;
      if (u1 - u0 < MIN_SIZE || v1 - v0 < MIN_SIZE) {
        this.hud.toast('Move further to size the opening (min 30 cm)');
      } else {
        this.#choose();
      }
      return true;
    }
    // choosing
    if (hit.option === 'cancel') this.cancel();
    else if (hit.option) this.#commit(hit.option);
    else this.hud.toast('Point at Window or Doorway, then pinch');
    return true;
  }

  cancel(quiet = false) {
    if (!this.busy) return;
    this.#clearDraft();
    if (!quiet) this.hud.toast('Opening cancelled');
  }

  update(dt) {
    const d = this.draft;
    if (d) {
      let target = d.rect;
      let style = STYLE.draft;
      if (this.state === 'drawing') {
        const h = this.laser.hit;
        if (h && h.surface === d.surface) this.#track(h);
      } else if (this.state === 'choosing') {
        const opt = this.laser.hit?.option || null;
        if (opt !== this.hovered) {
          this.hovered = opt;
          for (const b of this.buttons) b.mesh.material.map = b.id === opt ? b.hover : b.normal;
        }
        // Preview: a doorway always runs down to the floor.
        if (opt === 'doorway') target = [d.rect[0], 0, d.rect[2], d.rect[3]];
        if (opt === 'window' || opt === 'doorway') style = STYLE[opt];
      }

      // Ease the drawn rectangle toward its target (smooths the 5 cm snaps).
      const k = 1 - Math.exp(-dt * (this.state === 'drawing' ? 30 : 14));
      for (let i = 0; i < 4; i++) d.shown[i] += (target[i] - d.shown[i]) * k;
      const [u0, v0, u1, v1] = d.shown;
      d.view.set(u0, v0, u1, v1);
      const fill = d.view.fill.material;
      fill.color.lerp(style.color, 1 - Math.exp(-dt * 12));
      fill.opacity += (style.opacity * (this.state === 'choosing' ? 0.7 : 1) - fill.opacity) * (1 - Math.exp(-dt * 12));

      // Live measurements
      const [W] = d.surface.size;
      const cx = (u0 + u1) / 2, cy = (v0 + v1) / 2;
      d.size.position.set(cx, cy, 0.003);
      const sizeText = `${(u1 - u0).toFixed(2)} × ${(v1 - v0).toFixed(2)}`;
      if (sizeText !== d.sizeText) d.sizeEl.textContent = d.sizeText = sizeText;
      d.size.visible = u1 - u0 > 0.04 || v1 - v0 > 0.04;
      d.sill.set(cx, 0, cx, v0, v0);
      const leftGap = u0, rightGap = W - u1;
      if (leftGap <= rightGap) d.offset.set(0, cy, u0, cy, leftGap, this.state === 'drawing');
      else d.offset.set(u1, cy, W, cy, rightGap, this.state === 'drawing');
    }

    // Option buttons: staggered entrance + hover lift.
    for (const [i, b] of this.buttons.entries()) {
      b.t += dt;
      const e = 1 - Math.pow(1 - clamp((b.t - i * 0.06) / 0.35, 0, 1), 3);
      b.lift += ((b.id === this.hovered ? 1 : 0) - b.lift) * (1 - Math.exp(-dt * 16));
      b.mesh.material.opacity = e;
      b.mesh.scale.setScalar((0.9 + 0.1 * e) * (1 + 0.06 * b.lift));
    }
  }

  // ------------------------------------------------------------ states
  #start(hit) {
    const s = hit.surface;
    const [W, H] = s.size;
    const a = [clamp(snap(hit.u), 0, W), clamp(snap(hit.v), 0, H)];
    const group = wallGroup(s, 0.006);
    const view = new RectView({ color: STYLE.draft.color, opacity: STYLE.draft.opacity });
    group.add(view.group);
    // The anchored corner: a small ring at the regular weight.
    const anchor = fatSegments(40, LINE.regular, { renderOrder: 12 });
    setSegments(anchor, circleSegments(0.025, 40));
    anchor.position.set(a[0], a[1], 0.002);
    group.add(anchor);

    const sizeEl = document.createElement('div');
    sizeEl.className = 'dim-label is-size';
    const size = new CSS2DObject(sizeEl);
    group.add(size);

    this.draft = {
      surface: s, a, group, view, size, sizeEl, sizeText: '',
      rect: [a[0], a[1], a[0], a[1]],
      shown: [a[0], a[1], a[0], a[1]],
      sill: new Dim(group),
      offset: new Dim(group),
    };
    this.scene.add(group);

    this.state = 'drawing';
    this.laser.lockSurface = s; // the laser slides along this wall while sizing
    this.laser.showLabel = false;
    this.#step();
  }

  #track(hit) {
    const d = this.draft;
    const [W, H] = d.surface.size;
    const c = [clamp(snap(hit.u), 0, W), clamp(snap(hit.v), 0, H)];
    d.rect = [Math.min(d.a[0], c[0]), Math.min(d.a[1], c[1]), Math.max(d.a[0], c[0]), Math.max(d.a[1], c[1])];
  }

  #choose() {
    const d = this.draft;
    const s = d.surface;
    const [W, H] = s.size;
    const [u0, v0, u1, v1] = d.rect;

    // Buttons keep a constant on-screen size, whatever the viewing distance.
    const dist = wallPoint(s, (u0 + u1) / 2, (v0 + v1) / 2).distanceTo(this.camera.position);
    const h = clamp(dist * 0.085, 0.18, 0.46);
    const w = (h * 620) / 220;
    const hc = h * 0.8;
    const gap = h * 0.24;
    const total = 2 * h + hc + 2 * gap;

    // Beside the opening (right if there is room, else left, else on top).
    let x = u1 + gap * 1.6 + w / 2;
    if (x + w / 2 > W - 0.05) x = u0 - gap * 1.6 - w / 2;
    if (x - w / 2 < 0.05) x = (u0 + u1) / 2;
    const cy = clamp((v0 + v1) / 2, total / 2 + 0.05, H - total / 2 - 0.05);
    const top = cy + total / 2;
    const ys = [top - h / 2, top - h - gap - h / 2, top - 2 * h - 2 * gap - hc / 2];

    const group = wallGroup(s, 0.03);
    // Metres per CSS px at the buttons' distance: their strokes are drawn in
    // CSS px on screen (ui/lines.js), whatever the size clamp above does.
    const mpp = (dist * 2 * Math.tan(THREE.MathUtils.degToRad(this.camera.fov) / 2)) / window.innerHeight;
    BUTTONS.forEach((def, i) => {
      const bh = def.ghost ? hc : h;
      const bw = (bh * def.W) / def.H;
      const cpc = def.H / (bh / mpp); // canvas px per CSS px
      const normal = buttonTexture(def.W, def.H, def.label, def.id, false, def.ghost, cpc);
      const hover = buttonTexture(def.W, def.H, def.label, def.id, true, def.ghost, cpc);
      const mesh = new THREE.Mesh(
        new THREE.PlaneGeometry(bw, bh),
        new THREE.MeshBasicMaterial({ map: normal, transparent: true, opacity: 0, depthWrite: false, toneMapped: false })
      );
      mesh.position.set(x, ys[i], 0);
      mesh.renderOrder = 14;
      mesh.userData.option = def.id;
      mesh.userData.surface = s;
      group.add(mesh);
      this.buttons.push({ id: def.id, mesh, normal, hover, t: 0, lift: 0 });
    });
    this.scene.add(group);
    group.updateMatrixWorld(true); // raycastable on this very frame
    this.buttonGroup = group;

    this.state = 'choosing';
    this.hovered = null;
    this.laser.lockSurface = null;
    this.laser.extraTargets = this.buttons.map((b) => b.mesh);
    this.#step();
  }

  #commit(type) {
    const d = this.draft;
    const s = d.surface;
    let [u0, v0, u1, v1] = d.rect;
    if (type === 'doorway') v0 = 0;
    this.#clearDraft();
    this.laser.pulse();
    // The design owns openings: it rebuilds the wall with a real hole.
    this.onCommit?.(type, s.id, u0, v0, u1, v1);
    const label = type === 'window' ? 'Window' : 'Doorway';
    this.hud.toast(`${label} ${(u1 - u0).toFixed(2)} × ${(v1 - v0).toFixed(2)} m · sill ${v0.toFixed(2)} m`);
  }

  #clearDraft() {
    if (this.draft) this.#dispose(this.draft.group);
    if (this.buttonGroup) {
      for (const b of this.buttons) { b.normal.dispose(); b.hover.dispose(); }
      this.#dispose(this.buttonGroup);
    }
    this.draft = null;
    this.buttons = [];
    this.buttonGroup = null;
    this.hovered = null;
    this.state = 'idle';
    this.laser.lockSurface = null;
    this.laser.extraTargets = [];
    this.laser.showLabel = true;
    this.#step();
  }

  #dispose(group) {
    group.traverse((o) => {
      if (o.isCSS2DObject) o.element.remove();
      if (o.geometry && o.geometry !== UNIT) o.geometry.dispose();
      o.material?.dispose?.();
    });
    this.scene.remove(group);
  }

  #step() {
    if (!this.active) return;
    this.hud.setStep(
      {
        idle: 'Sketch · pinch a wall to draw an opening',
        drawing: 'Move to size · pinch to set',
        choosing: 'Point at Window or Doorway · pinch',
      }[this.state]
    );
  }
}
