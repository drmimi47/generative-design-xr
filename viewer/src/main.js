// Styles + fonts are linked from index.html (render-blocking) so the page never
// paints unstyled while this module loads.
import * as THREE from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { GTAOPass } from 'three/examples/jsm/postprocessing/GTAOPass.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
import { CSS2DRenderer } from 'three/examples/jsm/renderers/CSS2DRenderer.js';

import { VISION_URL, toRhino, round, fieldOfView } from './config.js';
import { RoomView } from './room.js';
import { LookControls } from './look.js';
import { HandLink } from './handLink.js';
import { PointerInput } from './pointer.js';
import { Laser } from './laser.js';
import { Selection } from './selection.js';
import { EdgeEditor } from './edgeEdit.js';
import { Hud } from './hud.js';
import { Design } from './design.js';
import { FeelPanel } from './feelPanel.js';
import { FeelController } from './feel.js';
import { FacingPointer } from './facing.js';
import { centre, dims } from './generate/model.js';

// ------------------------------------------------------------- renderer
// Performance-first: render straight to the canvas (hardware MSAA, tone
// mapping in-shader). Corner shading is computed analytically in the surface
// shader, so no screen-space AO pass is needed. Press O for the heavier
// "cinematic" GTAO pipeline on a strong GPU.
const stage = document.getElementById('stage');
const renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
const MAX_PR = Math.min(window.devicePixelRatio, 1.25);
const MIN_PR = 0.6;
let pixelRatio = MAX_PR;
renderer.setPixelRatio(pixelRatio);
renderer.setSize(window.innerWidth, window.innerHeight);
// Khronos PBR Neutral: near-linear in the darks (a dark interior stays dark,
// not milky) and a soft shoulder for the sun patches and the bright outside.
renderer.toneMapping = THREE.NeutralToneMapping;
renderer.toneMappingExposure = 1.1;
stage.appendChild(renderer.domElement);

const labels = new CSS2DRenderer({ element: document.getElementById('labels') });
labels.setSize(window.innerWidth, window.innerHeight);

const scene = new THREE.Scene();
// The bright overcast outside (seen through openings and ghost walls). The
// room itself has no scene lights: daylight through its openings lights it
// (surfaceMaterial.js), so the openings glow against a dark interior.
scene.background = new THREE.Color('#eef0f2');

const aspect0 = window.innerWidth / window.innerHeight;
const camera = new THREE.PerspectiveCamera(fieldOfView(aspect0), aspect0, 0.03, 60);
scene.add(camera); // the feel instrument is docked to the camera, so it must be in the scene

// Optional cinematic pipeline (created lazily on first use).
let composer = null;
let ao = null;
function ensureComposer() {
  if (composer) return;
  const size = renderer.getDrawingBufferSize(new THREE.Vector2());
  composer = new EffectComposer(
    renderer,
    new THREE.WebGLRenderTarget(size.x, size.y, { samples: 4, type: THREE.HalfFloatType })
  );
  composer.addPass(new RenderPass(scene, camera));
  ao = new GTAOPass(scene, camera, size.x, size.y);
  ao.updateGtaoMaterial({ radius: 0.6, distanceExponent: 1.4, thickness: 1.5, scale: 1.1, samples: 12 });
  ao.blendIntensity = 0.9;
  // The AO prepass draws depth / normals of every visible object; only the
  // solid room (userData.aoSolid, set by RoomView) may occlude: never the
  // light volumes, dust, ghosts or the instrument.
  const aoRender = ao.render.bind(ao);
  ao.render = (...args) => {
    const hidden = [];
    scene.traverseVisible((o) => {
      if ((o.isMesh || o.isPoints || o.isLine || o.isSprite) && !o.userData.aoSolid) hidden.push(o);
    });
    for (const o of hidden) o.visible = false;
    aoRender(...args);
    for (const o of hidden) o.visible = true;
  };
  composer.addPass(ao);
  composer.addPass(new OutputPass());
}

// ---------------------------------------------------------------- world
// One design state drives everything: the room you see, the walls you can
// walk to, the HUD readouts, and what Grasshopper builds.
const design = new Design();
const room = new RoomView(scene);
room.update(design.state);
const look = new LookControls(camera, renderer.domElement);
look.bounds = { ...design.state.bounds };
const link = new HandLink(VISION_URL);
const pointer = new PointerInput(link, look, renderer.domElement);
const laser = new Laser(scene, camera, room.surfaces);
const selection = new Selection(scene);
const hud = new Hud(link, pointer);
const panel = new FeelPanel(camera);
const feel = new FeelController({ laser, room, design, hud, panel });
const facing = new FacingPointer(scene, camera, panel, room.surfaces); // outlined 3D arrow on the dial, aimed at the screen-centre point
const edge = new EdgeEditor({ scene, camera, laser, room, design, feel, hud }); // grab an edge, move, click to set

// The dial no longer prints the step (it floats with no text); keep the hook.
hud.onStep = (text) => panel.setHint(text);
hud.setStep('Aim at a wall · pinch');

// Every change (approval, edge edit, undo) is rebuilt and sent to the
// vision server, which writes exchange/openings.json + exchange/design.json.
design.onChange = (state) => {
  room.update(state, { steady: edge.committing }); // an edge edit's light was already there
  look.bounds = { ...state.bounds };
  design.send(link);
};

// Sync on every (re)connect. A freshly loaded page is the empty ghost room, so
// this also clears Grasshopper / Rhino back to it.
link.addEventListener('connection', () => {
  if (link.connected) design.send(link);
});

function select() {
  if (!started) return;
  // An edge is held: this click sets it where it is.
  if (edge.active) {
    edge.commit();
    laser.pulse();
    return;
  }
  // While the search plays back, any pinch skips to the results.
  if (feel.state === 'searching') return feel.skip();
  // Pointing at an editable edge (it is highlighted): grab it.
  if (!feel.busy && edge.grab()) {
    selection.clear();
    laser.pulse();
    return;
  }
  const hit = laser.hit;
  if (!hit) return;
  // The dial is always a feel pad (for the wall you face).
  if (hit.surface.kind === 'panel' && !feel.busy) {
    if (feel.press(hit)) laser.pulse();
    return;
  }
  laser.pulse();
  if (feel.busy) return feel.press(hit);

  if (hit.surface.kind === 'wall' || hit.surface.kind === 'ceiling') {
    // A wall or the ceiling opens the feel pad, locked to it.
    selection.clear();
    return feel.open(hit);
  }

  // Floor: area of interest.
  selection.set(hit);
  hud.toast(`${hit.surface.label} · area of interest`);
  const s = hit.surface;
  const [cx, cz] = centre(design.state);
  const P = (v) => toRhino({ x: v.x - cx, y: v.y, z: v.z - cz }); // Grasshopper's room is centred
  const d = dims(design.state);
  link.send({
    type: 'select',
    surface: s.id,
    kind: s.kind,
    uv: [round(hit.u), round(hit.v)],
    surfaceSize: s.size,
    point: P(hit.point),
    normal: toRhino(hit.normal),
    origin: P(s.origin),
    axisU: toRhino(s.u),
    axisV: toRhino(s.v),
    room: { width: round(d.width), depth: round(d.depth), height: round(d.height) },
    units: 'm',
    frame: 'rhino-z-up',
  });
}
function clearSelection() {
  selection.clear();
}

/** Edges light up only when nothing else owns the pointer. */
function edgeHoverAllowed() {
  if (!started || feel.busy || pointer.mode === 'idle' || pointer.overUI) return false;
  if (laser.hit && (laser.hit.surface.kind === 'panel' || laser.hit.option)) return false; // on the dial
  return !(look.drag && look.drag.moved > 4); // turning the view
}

// ------------------------------------------------------------ keyboard
let cinematic = false;
window.addEventListener('keydown', (e) => {
  if (!started) return;
  const k = e.key.toLowerCase();
  if (k === 'escape') {
    if (edge.active) edge.cancel();
    else if (feel.busy) feel.cancel();
    else clearSelection();
  }
  if (k === 'backspace' || k === 'delete') {
    e.preventDefault();
    if (edge.active) edge.cancel();
    else if (feel.busy) feel.cancel();
    else {
      const undone = design.undo();
      hud.toast(
        !undone ? 'Nothing to undo' :
        undone.kind === 'edit' ? `Undid · ${undone.title}` :
        undone.title ? `Undid · ${undone.title} on the ${undone.target === 'ceiling' ? 'ceiling' : `${undone.wall} wall`}` :
        'Undid the last change'
      );
    }
  }
  if (k === 'c') {
    link.setEnabled(!link.enabled);
    hud.toast(link.enabled ? (link.connected ? 'Camera on · raise your hand to point' : 'Camera on · vision server not running') : 'Camera off · mouse mode');
  }
  if (k === 'l') hud.toast(room.toggleDaylightMap() ? 'Daylight map · lines at 2 % and 5 %' : 'Daylight map off');
  if (k === 'r') look.reset();
  // Experiments (on by default): compare with and without.
  if (k === '1') {
    room.light.setEnabled(!room.light.enabled);
    room.light.update(room.state);
    hud.toast(room.light.enabled ? 'Light shafts on · sun from the south-southwest' : 'Light shafts off');
  }
  if (k === '2') {
    room.diff.enabled = !room.diff.enabled;
    hud.toast(room.diff.enabled ? 'Before / after diff on' : 'Before / after diff off');
  }
  if (k === '3') {
    feel.buildable = !feel.buildable;
    hud.toast(feel.buildable ? 'Buildable rules on · standard sizes, 15 cm module' : 'Buildable rules off · free sizes');
  }
  if (k === 'o') {
    cinematic = !cinematic;
    if (cinematic) ensureComposer();
    hud.toast(cinematic ? 'Cinematic mode (GTAO) — needs a strong GPU' : 'Performance mode');
  }
  if (k === ' ' && pointer.source === 'mouse') {
    e.preventDefault();
    pointer.pendingSelect = true;
  }
});

// --------------------------------------------------------------- intro
// The live room starts blurred behind a single "Enter". Clicking anywhere (or
// pressing Enter / Space) brings it into focus; the blur is removed entirely
// afterwards so it costs nothing while you work.
let started = false;
const intro = document.getElementById('intro');
function enter() {
  if (started) return;
  started = true;
  document.body.classList.replace('is-intro', 'is-entering');
  intro.classList.add('is-leaving');
  setTimeout(() => {
    document.body.classList.remove('is-entering');
    intro.remove();
  }, 1500);
}
intro.addEventListener('click', enter);
window.addEventListener('keydown', (e) => {
  if (!started && (e.key === 'Enter' || e.key === ' ')) {
    e.preventDefault();
    enter();
  }
});
look.enabled = false;
const introSpin = { t: 0 };

// ------------------------------------------------- adaptive resolution
// High-refresh laptop panels (120–165 Hz) would make the GPU draw the room
// 2–3x more often than needed, so on those we render every Nth refresh
// (~55–60 fps, evenly paced). Resolution then adapts to hold that rate.
const perf = { last: 0, raf: 16.7, tick: 0, skip: 1, acc: 0, n: 0, fps: 60, slow: 0, fast: 0, warm: 0 };
const perfEl = document.getElementById('perf');

function setPixelRatio(pr) {
  pixelRatio = Math.round(THREE.MathUtils.clamp(pr, MIN_PR, MAX_PR) * 100) / 100;
  renderer.setPixelRatio(pixelRatio);
  renderer.setSize(window.innerWidth, window.innerHeight);
  if (composer) {
    composer.setPixelRatio(pixelRatio);
    composer.setSize(window.innerWidth, window.innerHeight);
  }
}

function trackPerformance(interval) {
  if (interval > 250) { perf.acc = 0; perf.n = 0; perf.warm = 0; return; } // stall (tab switch, capture): ignore
  perf.acc += interval;
  perf.n += 1;
  if (perf.acc < 1000) return;
  perf.fps = (perf.n * 1000) / perf.acc;
  perf.acc = 0;
  perf.n = 0;
  const target = 1000 / (perf.raf * perf.skip); // best rate this display allows
  if (++perf.warm > 2) {
    if (perf.fps < target * 0.8) { perf.slow++; perf.fast = 0; }
    else if (perf.fps > target * 0.93) { perf.fast++; perf.slow = 0; }
    else { perf.slow = 0; perf.fast = 0; }
    if (perf.slow >= 2 && pixelRatio > MIN_PR) { setPixelRatio(pixelRatio * 0.85); perf.slow = 0; }
    if (perf.fast >= 3 && pixelRatio < MAX_PR) { setPixelRatio(pixelRatio + 0.1); perf.fast = 0; }
  }
  if (perfEl) perfEl.textContent = `${Math.round(perf.fps)} fps · ${pixelRatio.toFixed(2)}×`;
}
document.addEventListener('visibilitychange', () => { perf.warm = 0; perf.last = 0; });

// ------------------------------------------------------------- edge-pan
// Aim at a screen edge — with the pointing finger or the mouse — to turn
// (left / right) or tilt (top / bottom); corners do both. The whole room can
// be explored without walking. Speed ramps up with depth into the edge zone,
// and the active edge glows so viewers can see what's happening.
const EDGE_HAND = 0.1;   // fraction of the screen
const EDGE_MOUSE = 0.06; // tighter for the mouse, so aiming near edges stays easy
const edgeEls = {
  l: document.querySelector('.edge-l'), r: document.querySelector('.edge-r'),
  t: document.querySelector('.edge-t'), b: document.querySelector('.edge-b'),
};
const edgeAmt = { l: 0, r: 0, t: 0, b: 0 };
const NONE = { l: 0, r: 0, t: 0, b: 0 };
// The hand must rest in an edge zone briefly before panning starts, so a hand
// sweeping into or out of the camera frame doesn't jolt the view.
const HAND_DWELL = 0.25; // seconds
let handEdgeTime = 0;

function edgeWant(x, y, edge) {
  const ramp = (d) => (d > 0 ? Math.min(1, d / edge) ** 2 : 0);
  return { l: ramp(edge - x), r: ramp(x - (1 - edge)), t: ramp(edge - y), b: ramp(y - (1 - edge)) };
}

function updateEdgePan(dt) {
  let want = NONE;
  // Never pan while pointing at the feel instrument (the dial, its chips).
  if (started && !laser.hit?.option) {
    const handAiming = pointer.source === 'hand' && (pointer.mode === 'aim' || pointer.mode === 'press');
    if (handAiming) {
      const w = pointer.mode === 'aim' ? edgeWant(pointer.x, pointer.y, EDGE_HAND) : NONE;
      const inZone = w.l + w.r + w.t + w.b > 0;
      handEdgeTime = inZone ? handEdgeTime + dt : 0;
      const gate = THREE.MathUtils.smoothstep(handEdgeTime, HAND_DWELL, HAND_DWELL + 0.25);
      want = { l: w.l * gate, r: w.r * gate, t: w.t * gate, b: w.b * gate };
    } else if (pointer.mouseInside && !pointer.overUI && !look.drag && pointer.mx !== undefined) {
      want = edgeWant(pointer.mx, pointer.my, EDGE_MOUSE);
    }
  }
  const k = 1 - Math.exp(-dt * 10);
  for (const side in edgeAmt) {
    edgeAmt[side] += (want[side] - edgeAmt[side]) * k;
    edgeEls[side].style.opacity = edgeAmt[side].toFixed(3);
  }
  look.addYaw((edgeAmt.r - edgeAmt.l) * 1.5 * dt);
  look.addPitch((edgeAmt.b - edgeAmt.t) * 1.0 * dt);
}

// ---------------------------------------------------------------- loop
const timer = new THREE.Timer();
timer.connect(document); // pauses cleanly when the tab is hidden
let lastRender = 0;
function frame(now) {
  requestAnimationFrame(frame);
  // Estimate the display refresh interval, then render every Nth refresh.
  if (perf.last) {
    const d = now - perf.last;
    if (d > 2 && d < 50) perf.raf += (d - perf.raf) * 0.05;
  }
  perf.last = now;
  perf.skip = perf.raf < 10 ? Math.max(1, Math.round(16.67 / perf.raf)) : 1;
  if (++perf.tick % perf.skip !== 0) return;
  if (lastRender) trackPerformance(now - lastRender);
  lastRender = now;

  timer.update(now);
  const dt = Math.min(timer.getDelta(), 0.05);
  const t = timer.getElapsed();

  if (!started) {
    // Slow drift of the gaze behind the blurred intro.
    introSpin.t += dt;
    look.targetYaw = Math.sin(introSpin.t * 0.12) * 0.6;
    look.targetPitch = -0.05;
  } else if (!look.enabled) {
    look.enabled = true;
  }

  look.update(dt);
  pointer.update(dt);

  updateEdgePan(dt);

  camera.updateMatrixWorld();
  laser.update(started ? pointer : { ...pointer, mode: 'idle' }, dt, t);
  edge.update(dt, pointer, edgeHoverAllowed()); // hover / drag, from this frame's ray
  if (pointer.takeSelect()) select(); // raycast above used the exact press position
  // In mouse mode the reticle *is* the cursor.
  renderer.domElement.classList.toggle('reticle-cursor', started && pointer.source === 'mouse' && !!laser.hit);
  selection.update(dt);
  feel.update(dt);
  facing.update(dt); // after the panel has placed the dial this frame
  room.tick(dt);
  hud.update();

  // Exposure follows the daylight of the room on screen, gently: the surfaces
  // already brighten with the real daylight, so "Brighter" feels brighter
  // without washing out the dark, light-sculpted interior. Without the sun
  // (experiment 1 off) the eye adapts a little more.
  const df = room.metrics?.day.avg ?? 0;
  const dim = room.light.enabled ? 1.0 : 1.5;
  const exposure = dim * (1 + 0.22 * THREE.MathUtils.smoothstep(df, 0, 5));
  renderer.toneMappingExposure += (exposure - renderer.toneMappingExposure) * (1 - Math.exp(-dt * 3));

  if (cinematic && composer) composer.render();
  else renderer.render(scene, camera);
  labels.render(scene, camera);
}
requestAnimationFrame(frame);

// -------------------------------------------------------------- resize
window.addEventListener('resize', () => {
  const w = window.innerWidth, h = window.innerHeight;
  camera.aspect = w / h;
  camera.fov = fieldOfView(camera.aspect);
  camera.updateProjectionMatrix();
  setPixelRatio(pixelRatio);
  labels.setSize(w, h);
});

// Debug handle for the console.
window.aai = { scene, camera, link, pointer, laser, selection, design, room, feel, facing, edge, look, renderer, labels, perf, get composer() { return composer; } };
