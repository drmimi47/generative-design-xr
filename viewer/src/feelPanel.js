import * as THREE from 'three';
import { CELLS } from './generate/targets.js';
import { cellAngle, amountAt, ghostReach } from './generate/feelField.js';
import { FeelDial, LAYER, KIND, R_IN, RMAX, R_RIM } from './feelDial.js';
import { LINE as LW, bloomBlur, diffuseBlur, syncLines } from './ui/lines.js';

/**
 * The feel instrument: the dial alone, floating at the bottom centre of the
 * view, straight over the room (no card, no numbers).
 *
 *                Much roomier, taller
 *              More space, same daylight
 *   [ Taller  ]                   [ A  92 % ]
 *   [ Deeper  ]   ( feel dial )   [ B  88 % ]
 *   [ Again   ]                   [ C  81 % ]
 *   [ Discard ]
 *
 * The dial is a live spider diagram of how the room feels from where you
 * stand (feelDial.js). The same dial is the feel pad: after pinching a wall,
 * its eight directions and its centre are the nine feels; its four axis words
 * are always on, so the shape can be read.
 * The last step adds small floating chips beside it: the options, and the
 * optional "how" of the pick (search.refinementsFor) above Again / Discard.
 *
 * Parented to the camera so it is always in view; drawn on top of the room;
 * hit by the same laser as the walls (the hand can't click web page elements).
 * The facing marker at its centre lives in facing.js.
 */

const PX = 1600; // canvas px per panel metre
const K = 660; // CSS px per panel metre on screen (upper bound)
const DIST = 1.2; // camera-space distance (m)
const BOTTOM_PX = 22; // gap between the dial and the bottom of the screen
const SIDE_PX = 280; // keep clear of the trays either side (style.css .tray: 20 + 236 px, plus air)
// One Helvetica-like family (see style.css), two weights, three sizes. Sizes
// are panel metres chosen to land on the DOM scale (11 / 12.5 / 15 CSS px) at
// the dial's usual on-screen scale (K px per metre).
export const FONT = '"Helvetica Neue", Helvetica, Arimo, Arial, sans-serif';
const TYPE = { s: 11 / K, m: 12.5 / K, l: 15 / K };
const W = { regular: 400, medium: 500 };
// No colour in the chrome: pure white hairlines and white type at full
// strength. They read as luminous through a faint halation (the same white,
// blurred ~2 px) and separate from a bright room through a very wide, very
// faint unoffset dark diffusion. Never an offset or crisp drop shadow.
const C = {
  ink: '#ffffff',
  text2: 'rgba(255, 255, 255, 0.86)',
  chip: 'rgba(14, 14, 18, 0.14)', // a whisper of translucency, so a chip holds over a bright room
  chipOn: 'rgba(255, 255, 255, 0.1)', // ...and a whisper of light on the highlighted one
  bloom: 'rgba(255, 255, 255, 0.4)',
  diffuse: 'rgba(0, 0, 0, 0.16)',
};
// Strokes come from the shared line system (ui/lines.js, CSS px on screen).
// The textures are drawn for the dial's current on-screen scale SK (CSS px
// per panel metre, set by #place; K unless the window is small).
let SK = K;
const m = (css) => css / SK; // a CSS px width in panel metres
/** Option identity, shared by the chips and their contours on the dial: 0 solid, 1 dashed, 2 dotted. */
export const STYLES = { A: 0, B: 1, C: 2 };
// Line-style samples in CSS px: dashed, and dotted as round dots one stroke
// across (a near-zero dash with round caps), so the dots stay apart.
const DASH = [[], [3.3, 2.3], [0.01, 3.2]];

// Layout in panel metres, from the dial's centre. The span is the same in
// every step, so the dial never changes size or position.
export const DIAL = 0.42;
const OPT = { w: 0.124, h: 0.046, gap: 0.012 }; // A / B / C
const BTN = { w: 0.112, h: 0.04, gap: 0.012 }; // Again / Discard
const SIDE_GAP = 0.036; // between the dial's rim and a chip
const SPAN = DIAL + 2 * (SIDE_GAP + OPT.w);
const SHADOW = 0.014; // canvas margin around a chip for its bloom / diffusion
const WORD_PAD = 0.02; // margin around the axis words' texture, for their diffusion

const sectorOf = (c) => Math.round((cellAngle(c) / (Math.PI / 4) + 8) % 8);
const CELL_AT = {}; // sector index (0 = Brighter, counter-clockwise) -> cell
for (const c of CELLS) if (c.light || c.space) CELL_AT[sectorOf(c)] = c;

// ------------------------------------------------------------ canvas helpers
function canvasTexture(wm, hm, draw) {
  const c = document.createElement('canvas');
  c.width = Math.round(wm * PX);
  c.height = Math.round(hm * PX);
  const g = c.getContext('2d');
  draw?.(g, PX);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 4;
  return { tex: t, canvas: c, g };
}

function text(g, k, str, x, y, { size = TYPE.m, weight = W.medium, color = C.ink, align = 'left' } = {}) {
  g.font = `${weight} ${Math.round(size * k)}px ${FONT}`;
  g.fontVariantNumeric = 'tabular-nums';
  g.fillStyle = color;
  g.textAlign = align;
  g.textBaseline = 'middle';
  g.fillText(str, x * k, y * k);
  return g.measureText(str).width / k;
}

function box(g, k, x, y, w, h, r, fill, stroke, css = LW.regular) {
  g.beginPath();
  g.roundRect(x * k, y * k, w * k, h * k, r * k);
  if (fill) { g.fillStyle = fill; g.fill(); }
  if (stroke) { g.lineWidth = m(css) * k; g.strokeStyle = stroke; g.stroke(); }
}

/**
 * The white "glow without glowing": a very wide, very faint dark diffusion
 * (no offset), then a faint white halation, then the crisp white on top.
 * For strokes pass `stroke` (its CSS px width): the glow scales with it (see
 * ui/lines.js). Type keeps its own fixed halo (diffuse / bloom, panel metres).
 * `layers` stacks the dark diffusion (still unoffset) where white must hold
 * over white (the axis words over a sunlit floor); each further pass is wider.
 */
function luminous(g, k, draw, { stroke = null, diffuse = 0.012, bloom = 2 / K, dark = C.diffuse, layers = 1 } = {}) {
  const cpc = k / SK; // canvas px per CSS px on screen
  g.save();
  g.shadowOffsetX = g.shadowOffsetY = 0;
  if (diffuse) {
    g.shadowColor = dark;
    const blur = stroke ? diffuseBlur(stroke, cpc) : diffuse * k;
    for (let i = 0; i < layers; i++) {
      g.shadowBlur = blur * (1 + 0.6 * i);
      draw();
    }
  }
  g.shadowColor = C.bloom;
  g.shadowBlur = stroke ? bloomBlur(stroke, cpc) : bloom * k;
  draw();
  g.restore();
  draw();
}

const CHIP_R = 0.012; // moderately rounded, like the reference panels

/** A floating chip: a pure white hairline outline, no fill, then its content. */
function chipTexture(w, h, on, content) {
  return canvasTexture(w + 2 * SHADOW, h + 2 * SHADOW, (g, k) => {
    box(g, k, SHADOW, SHADOW, w, h, CHIP_R, on ? C.chipOn : C.chip);
    const css = on ? LW.emphasis : LW.regular;
    luminous(g, k, () => box(g, k, SHADOW, SHADOW, w, h, CHIP_R, null, '#fff', css), { stroke: css });
    g.translate(SHADOW * k, SHADOW * k);
    content(g, k);
  }).tex;
}

/** A / B / C: the letter in an outlined badge, its contour's line style, the match. */
function optionTexture(o, on) {
  const { w, h } = OPT;
  return chipTexture(w, h, on, (g, k) => {
    const r = 0.0135, cx = 0.008 + r, cy = h / 2;
    const css = on ? LW.emphasis : LW.regular;
    luminous(g, k, () => {
      g.beginPath();
      g.arc(cx * k, cy * k, r * k, 0, Math.PI * 2);
      g.lineWidth = m(css) * k;
      g.strokeStyle = '#fff';
      g.stroke();
      // The line style of this option's contour on the dial (regular, like the contour).
      g.beginPath();
      g.setLineDash(DASH[STYLES[o.id]].map((d) => m(d) * k));
      g.lineCap = STYLES[o.id] === 2 ? 'round' : 'butt';
      g.moveTo((cx + r + 0.005) * k, cy * k);
      g.lineTo((cx + r + 0.016) * k, cy * k);
      g.lineWidth = m(LW.regular) * k;
      g.stroke();
      g.setLineDash([]);
    }, { stroke: css });
    luminous(g, k, () => {
      text(g, k, o.id, cx, cy + 0.0006, { size: TYPE.s, align: 'center' });
      text(g, k, `${Math.round(o.match * 100)} %`, w - 0.01, cy + 0.0006, { size: TYPE.m, align: 'right' });
    }, { diffuse: 0.008 });
  });
}

function buttonTexture(label, on) {
  const { w, h } = BTN;
  return chipTexture(w, h, on, (g, k) => {
    luminous(g, k, () => text(g, k, label, w / 2, h / 2 + 0.0006, { size: TYPE.m, weight: on ? W.medium : W.regular, color: on ? C.ink : C.text2, align: 'center' }), { diffuse: 0.008 });
  });
}

// ------------------------------------------------------------ the instrument
export class FeelPanel {
  constructor(camera) {
    this.camera = camera; // must be in the scene
    this.group = new THREE.Group(); // origin = the dial's centre
    camera.add(this.group);

    this.mode = 'idle';
    this.showWords = true; // (kept for the controller; the axis words now always show, see update)
    this.info = { choices: null }; // the A / B / C options on show
    this.hoverKey = '';
    this.items = []; // interactive meshes for the current step
    this.fade = 0;
    this.tilt = new THREE.Vector2();
    this.lastYaw = null;
    this.lastPitch = 0;

    // Invisible hit disc, exactly the dial: pointing at the dial never pans
    // the view or selects the room behind it; around it, the room is free.
    this.hit = new THREE.Mesh(
      new THREE.CircleGeometry(DIAL / 2, 48),
      new THREE.MeshBasicMaterial({ transparent: true, opacity: 0, depthTest: false, depthWrite: false })
    );
    this.hit.userData.option = 'plate';
    this.hit.renderOrder = 39;

    // The dial lives in its own group (the facing arrow sits in it).
    this.dialGroup = new THREE.Group();
    this.dial = new FeelDial(DIAL);
    this.dial.mesh.renderOrder = 41;
    // Rim + hollow ring (regular weight), so the dial reads against any room.
    this.guides = new THREE.Mesh(new THREE.PlaneGeometry(DIAL, DIAL), this.#material(this.#guides()));
    this.guides.renderOrder = 40;
    // The axis words: always on, so the gradient's shape can be read at a glance.
    // (A margin around the dial, so the words' wide diffusion isn't clipped.)
    this.words = new THREE.Mesh(new THREE.PlaneGeometry(DIAL + 2 * WORD_PAD, DIAL + 2 * WORD_PAD), this.#material(null));
    this.words.material.opacity = 0;
    this.words.renderOrder = 43;
    this.words.position.z = 0.003;
    this.#drawWords();
    this.dialGroup.add(this.guides, this.dial.mesh, this.words);
    this.hoverR = 0; // eased radius of the amount under the hand (dial units)
    this.hoverRGoal = 0;
    this.hoverCell = null; // the direction under the hand (its ghost follows hoverR)
    this.ghost = null; // the ghost row as last drawn (the request under the pointer)
    this.activeHow = null; // the refinement chip of the search on show (stays lit)
    this.local = new THREE.Vector3();
    this.group.add(this.hit, this.dialGroup);
    this.overlayTargets = [this.hit]; // the laser tests these before the room

    this.surface = {
      id: 'panel', label: 'Panel', kind: 'panel',
      origin: new THREE.Vector3(), u: new THREE.Vector3(1, 0, 0), v: new THREE.Vector3(0, 1, 0),
      normal: new THREE.Vector3(0, 0, 1), size: [DIAL, DIAL],
    };
    this.hit.userData.surface = this.surface;

    this.idle();
    // Canvas text needs the web fonts; redraw once they are in.
    // (Arimo is only fetched once something asks for it, so ask explicitly.)
    const fonts = document.fonts;
    if (fonts) Promise.all([fonts.ready, fonts.load(`400 16px Arimo`), fonts.load(`500 16px Arimo`)]).catch(() => {}).then(() => {
      this.#drawWords();
    });
  }

  /** The dial's diameter (m, at the panel's distance). */
  get dialSize() {
    return DIAL;
  }

  /** Meshes the laser should hit while a step is open (the dial disc too). */
  get targets() {
    return [...this.items.map((i) => i.mesh), this.hit];
  }

  // ------------------------------------------------------------ steps
  idle() {
    this.info.choices = null;
    this.dial.clearExtras();
    this.dial.layer(LAYER.LIVE, 1, 1);
    this.dial.uniforms.uProgress.value = -1;
    this.dial.uniforms.uHover.value = -1;
    this.hoverRGoal = this.hoverR = 0;
    this.hoverCell = null;
    this.#step('idle');
  }

  pad() {
    this.dial.clearExtras();
    this.dial.layer(LAYER.LIVE, 1, 1);
    this.#step('pad');
    // Nine targets: eight directions around the dial and its centre.
    const r0 = (R_IN * DIAL) / 2, r1 = (0.99 * DIAL) / 2;
    for (let i = 0; i < 8; i++) {
      const geo = new THREE.RingGeometry(r0, r1, 6, 1, (i - 0.5) * (Math.PI / 4), Math.PI / 4);
      this.#target(geo, `cell:${CELL_AT[i].id}`, this.dialGroup);
    }
    this.#target(new THREE.CircleGeometry(r0, 24), 'cell:same', this.dialGroup);
  }

  /**
   * Where a laser hit point (world) lies on the dial: its radius in dial units
   * (1 = the dial's edge) and the amount it stands for (null in the hollow).
   */
  amountAt(point) {
    this.local.copy(point);
    this.dialGroup.worldToLocal(this.local);
    const rho = Math.hypot(this.local.x, this.local.y) / (DIAL / 2);
    return { rho, amount: amountAt(rho) };
  }

  /**
   * The feel under the hand on the pad (null = none) and how far out it is
   * (`rho`, dial units). The amount arc sits at that radius, and the dashed
   * ghost (the request) runs along the arc across the sector and eases back
   * into the current contour past it; both follow the same eased radius, so
   * they meet exactly (see update).
   */
  padHover(cell, amount = null, rho = 0) {
    const u = this.dial.uniforms.uHover;
    const sector = !cell ? -1 : !cell.light && !cell.space ? 8 : sectorOf(cell);
    if (sector >= 0 && sector < 8 && !(u.value >= 0 && u.value < 8)) this.hoverR = Math.min(Math.max(rho, R_IN), RMAX); // entering: no sweep from 0
    u.value = sector;
    // The arc sits where the amount is (amount 10 = the outer ring, RMAX).
    const on = sector >= 0 && sector < 8 && amount != null;
    this.hoverRGoal = on ? Math.min(Math.max(rho, R_IN), RMAX) : 0;
    this.hoverCell = on ? cell : null;
    // Dashes are laid out from the pointed direction (kept through the search
    // and the choice), so they sit symmetric about the arc.
    if (on) this.dial.setAnchor(sector * (Math.PI / 4));
    if (!on) this.dial.layer(LAYER.GHOST, KIND.GHOST, 0);
  }

  search({ ghost } = {}) {
    this.dial.uniforms.uHover.value = -1;
    this.hoverRGoal = this.hoverR = 0;
    this.hoverCell = null;
    this.dial.uniforms.uProgress.value = 0;
    this.dial.clearExtras();
    if (ghost) {
      this.dial.set(LAYER.GHOST, ghost);
      this.dial.layer(LAYER.GHOST, KIND.GHOST, 0.9);
    }
    this.#step('search');
  }

  searchProgress(progress) {
    this.dial.uniforms.uProgress.value = progress;
  }

  /** The sampled options of the current generation, as translucent petals. */
  setPetals(reaches) {
    for (let i = 0; i < 8; i++) {
      const row = LAYER.EXTRA + i;
      if (i < reaches.length) {
        this.dial.set(row, reaches[i], { speed: 16 });
        this.dial.layer(row, KIND.PETAL, 0.13);
      } else this.dial.layer(row, KIND.PETAL, 0);
    }
  }

  /**
   * The options on show, plus the optional "how" of the pick: `how` lists
   * the refinements on offer ({ id, label }, search.refinementsFor), `active`
   * the one this search was asked with. They stack above Again / Discard.
   */
  choices(options, { how = [], active = null } = {}) {
    this.info.choices = { options };
    this.hoverCell = null;
    this.dial.uniforms.uProgress.value = -1;
    this.dial.clearExtras();
    this.dial.layer(LAYER.LIVE, 1, 0.3);
    this.#step('choices');
    // A / B / C on the right, stacked about the dial's centre line.
    const x = DIAL / 2 + SIDE_GAP + OPT.w / 2;
    const top = ((options.length - 1) * (OPT.h + OPT.gap)) / 2;
    options.forEach((o, i) => {
      this.#chip(optionTexture(o, false), optionTexture(o, true), o.id, x, top - i * (OPT.h + OPT.gap), OPT);
    });
    // On the left: the "how" refinements (if any), then Again / Discard,
    // stacked about the dial's centre line, with a little more air between the groups.
    const bx = -(DIAL / 2 + SIDE_GAP + BTN.w / 2);
    const rows = [...how.map((r) => [r.label, `how:${r.id}`]), ['Again', 'again'], ['Discard', 'discard']];
    const split = how.length ? 0.012 : 0;
    let y = ((rows.length - 1) * (BTN.h + BTN.gap) + split) / 2;
    rows.forEach(([label, id], i) => {
      if (i === how.length && i > 0) y -= split;
      this.#chip(buttonTexture(label, false), buttonTexture(label, true), id, bx, y, BTN);
      y -= BTN.h + BTN.gap;
    });
    this.activeHow = active ? `how:${active}` : null;
    this.hoverKey = null; // re-apply highlights (the active refinement)
    this.setHover();
  }

  /** The top 3 as white contours (A solid, B dashed, C dotted); the previewed one is heavier. */
  setOptions(reaches, previewed) {
    const opts = this.info.choices?.options || [];
    for (let i = 0; i < 8; i++) {
      const row = LAYER.EXTRA + i;
      const o = opts[i];
      if (o && reaches[i]) {
        this.dial.set(row, reaches[i], { speed: 12 });
        this.dial.layer(row, KIND.OPTION, o.id === previewed ? 0.95 : 0.4, STYLES[o.id] ?? 0);
      } else this.dial.layer(row, KIND.OFF, 0);
    }
  }

  // ------------------------------------------------------------ live input
  setLive(field) {
    this.dial.set(LAYER.LIVE, field.reach);
  }

  /** Highlight chips (e.g. the previewed option + the one under the hand). */
  setHover(...ids) {
    const on = [...ids, this.activeHow].filter(Boolean); // the refinement in use stays lit
    const key = on.join('|');
    if (key === this.hoverKey) return;
    this.hoverKey = key;
    for (const it of this.items) if (it.on) it.mesh.material.map = on.includes(it.option) ? it.on : it.off;
  }

  // ------------------------------------------------------------ building
  #material(map = null) {
    return new THREE.MeshBasicMaterial({ map, transparent: true, depthTest: false, depthWrite: false, toneMapped: false });
  }

  /**
   * The dial's only chrome: a white hairline at its rim and around the small
   * hollow (where the facing arrow sits); the axis words mark the axes.
   * No spokes, no web: just the gradient inside.
   */
  #guides() {
    return canvasTexture(DIAL, DIAL, (g, k) => {
      const c = (DIAL / 2) * k;
      g.strokeStyle = '#fff';
      g.lineWidth = m(LW.regular) * k;
      luminous(g, k, () => {
        for (const r of [R_IN, R_RIM]) { g.beginPath(); g.arc(c, c, r * c, 0, Math.PI * 2); g.stroke(); }
      }, { stroke: LW.regular });
    }).tex;
  }

  /** Roomier / Cozier / Dimmer / Brighter just inside the rim: pure white, luminous. */
  #drawWords() {
    const old = this.words.material.map;
    this.words.material.map = canvasTexture(DIAL + 2 * WORD_PAD, DIAL + 2 * WORD_PAD, (g, k) => {
      const c = DIAL / 2 + WORD_PAD, e = DIAL / 2 - 0.025;
      const o = { size: TYPE.s, weight: W.medium, align: 'center' };
      const put = (t, x, y, rot) => {
        g.save();
        g.translate(x * k, y * k);
        g.rotate(rot);
        // Always on, the words also sit over the gradient's brightest colours
        // and over sunlit floor, so their unoffset dark diffusion is stacked
        // (four passes, each wider): white type that holds on white, with
        // no box, pill or offset shadow.
        luminous(g, k, () => text(g, k, t, 0, 0, o), { diffuse: 0.004, dark: 'rgba(0, 0, 0, 0.5)', layers: 4 });
        g.restore();
      };
      put('Roomier', c, c - e, 0);
      put('Cozier', c, c + e, 0);
      put('Dimmer', c - e, c, -Math.PI / 2);
      put('Brighter', c + e, c, Math.PI / 2);
    }).tex;
    this.words.material.needsUpdate = true;
    old?.dispose();
  }

  #clearItems() {
    for (const it of this.items) {
      it.off?.dispose();
      it.on?.dispose();
      it.mesh.geometry.dispose();
      it.mesh.material.dispose();
      it.mesh.parent?.remove(it.mesh);
    }
    this.items = [];
    this.hoverKey = '';
    this.activeHow = null;
  }

  /** An invisible hit target (the dial's sectors). */
  #target(geo, option, parent) {
    const mesh = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ transparent: true, opacity: 0, depthTest: false, depthWrite: false }));
    mesh.position.z = 0.004;
    mesh.userData.option = option;
    mesh.userData.surface = this.surface;
    parent.add(mesh);
    this.items.push({ mesh, option });
  }

  /** A floating chip centred at (x, y) from the dial's centre. */
  #chip(off, on, option, x, y, { w, h }) {
    const mesh = new THREE.Mesh(new THREE.PlaneGeometry(w + 2 * SHADOW, h + 2 * SHADOW), this.#material(off));
    mesh.position.set(x, y, 0.004);
    mesh.renderOrder = 44 + this.items.length;
    mesh.material.opacity = 0;
    mesh.userData.option = option;
    mesh.userData.surface = this.surface;
    this.group.add(mesh);
    this.items.push({ mesh, option, off, on });
  }

  #step(mode) {
    this.#clearItems();
    this.mode = mode;
    this.fade = 0;
  }

  /** Dock at the bottom centre with a constant on-screen size (same in every step). */
  #place() {
    const cam = this.camera;
    const halfH = DIST * Math.tan(THREE.MathUtils.degToRad(cam.fov) / 2);
    const mpp = (2 * halfH) / window.innerHeight; // metres per CSS px at DIST
    const avail = Math.max(window.innerWidth - 2 * SIDE_PX, window.innerWidth * 0.62);
    const k = Math.min(K, avail / SPAN, (window.innerHeight * 0.4) / DIAL);
    if (Math.abs(k - SK) / SK > 0.05) {
      // Strokes are drawn for an on-screen scale: redraw the rim and hollow
      // ring when it changes, so they stay at the regular weight.
      SK = k;
      const old = this.guides.material.map;
      this.guides.material.map = this.#guides();
      this.guides.material.needsUpdate = true;
      old?.dispose();
    }
    const s = k * mpp;
    this.group.scale.setScalar(s);
    this.group.position.set(0, -halfH + BOTTOM_PX * mpp + (DIAL / 2) * s, -DIST);
  }

  #syncSurface() {
    const m = this.hit.matrixWorld, s = this.surface;
    s.origin.setFromMatrixPosition(m);
    s.u.setFromMatrixColumn(m, 0).normalize();
    s.v.setFromMatrixColumn(m, 1).normalize();
    s.normal.setFromMatrixColumn(m, 2).normalize();
  }

  // ------------------------------------------------------------ frame
  update(dt, time) {
    syncLines(); // shader strokes follow the renderer's adaptive pixel ratio
    this.#place();

    // A little sway as you turn: the instrument lags behind the head, like a
    // gimbal. The whole group swings about the dial's centre (dial and chips
    // together), and the trays either side swing with it, hinged at their
    // outer edges (ui/sway.js), so the bottom of the view moves as one console.
    const yaw = this.camera.rotation.y, pitch = this.camera.rotation.x;
    if (this.lastYaw !== null && dt > 0) {
      const dy = Math.atan2(Math.sin(yaw - this.lastYaw), Math.cos(yaw - this.lastYaw)) / dt;
      const dp = (pitch - this.lastPitch) / dt;
      const k = 1 - Math.exp(-dt * 5);
      this.tilt.x += (THREE.MathUtils.clamp(dp * 0.05, -0.12, 0.12) - this.tilt.x) * k;
      this.tilt.y += (THREE.MathUtils.clamp(-dy * 0.07, -0.16, 0.16) - this.tilt.y) * k;
    }
    this.lastYaw = yaw;
    this.lastPitch = pitch;
    this.group.rotation.set(this.tilt.x, this.tilt.y, 0);

    this.group.updateMatrixWorld(true);
    this.#syncSurface();
    // The amount arc follows the hand in and out, smoothly; the ghost is
    // rebuilt from the same eased radius every frame, so its run across the
    // sector is the arc itself (no lag between the two).
    this.hoverR += (this.hoverRGoal - this.hoverR) * (1 - Math.exp(-dt * 18));
    this.dial.uniforms.uHoverR.value = this.hoverRGoal > 0 ? this.hoverR : 0;
    if (this.hoverCell && this.hoverRGoal > 0) {
      this.ghost = ghostReach(this.dial.cur[LAYER.LIVE], this.hoverCell, null, this.hoverR);
      this.dial.set(LAYER.GHOST, this.ghost, { snap: true });
      this.dial.layer(LAYER.GHOST, KIND.GHOST, 1);
    }
    this.dial.update(dt, time);

    // Fade the step's chips in; the axis words live only on the pad.
    this.fade = Math.min(1, this.fade + dt / 0.25);
    const e = 1 - (1 - this.fade) ** 3;
    for (const it of this.items) if (it.off) it.mesh.material.opacity = e;
    const wo = this.words.material;
    // Always shown (idle, searching, choosing): they're the axes the gradient is read against.
    wo.opacity += (1 - wo.opacity) * (1 - Math.exp(-dt * 8));
    this.words.visible = wo.opacity > 0.004;
  }
}
