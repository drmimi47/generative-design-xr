// Styles + fonts are linked from index.html (render-blocking) so the page never
// paints unstyled while this module loads.
import * as THREE from 'three';
import { CSS2DRenderer } from 'three/examples/jsm/renderers/CSS2DRenderer.js';

import { VISION_URL, fieldOfView } from './config.js';
import { RoomView } from './room.js';
import { SUN, SUN_TIMES, setSun, onSun } from './sunlight.js';
import { LookControls } from './look.js';
import { HandLink } from './handLink.js';
import { PointerInput } from './pointer.js';
import { Laser } from './laser.js';
import { EdgeEditor } from './edgeEdit.js';
import { Hud } from './hud.js';
import { Design } from './design.js';
import { FeelPanel } from './feelPanel.js';
import { FeelController } from './feel.js';
import { FacingPointer } from './facing.js';
import { World } from './world.js';
import { WorldView } from './worldView.js';
import { WorldLight } from './worldLight.js';
import { surfaceUniforms } from './surfaceMaterial.js';
import { centre } from './generate/model.js';
import { demoRooms } from './generate/demo.js';
import savedRooms from './generate/saved-rooms.json';
import { OpeningsLayer } from './openings/layer.js';
import { OpeningsPanel } from './openings/panel.js';
import { feelReference } from './generate/feelField.js';
import { MaterialsPanel } from './materialsPanel.js';
import { TraySway } from './ui/sway.js';
import { HandUI } from './ui/handUI.js';
import { Director } from './director.js';
import { syncLines } from './ui/lines.js';

// ------------------------------------------------------------- renderer
// Performance-first: render straight to the canvas (hardware MSAA, tone
// mapping in-shader). Corner shading is computed analytically in the surface
// shader, so no screen-space AO pass is needed.
const stage = document.getElementById('stage');
const renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
// ?film (footage): full resolution, held (no adaptive drop mid-shot), and no
// fps chip or toasts (style.css .is-film). Otherwise capped and adaptive.
const FILM = new URLSearchParams(location.search).has('film');
if (FILM) document.body.classList.add('is-film');
// Footage is cut to 16:9 from the middle of a wider window: the trays move in
// by what the crop takes off each side, so they stay whole in the frame.
function filmInset() {
  if (!FILM) return;
  const x = Math.max(0, (window.innerWidth - (window.innerHeight * 16) / 9) / 2);
  document.documentElement.style.setProperty('--film-x', `${x.toFixed(1)}px`);
}
filmInset();
window.addEventListener('resize', filmInset);
const MAX_PR = FILM ? window.devicePixelRatio : Math.min(window.devicePixelRatio, 1.25);
const MIN_PR = FILM ? MAX_PR : 0.6;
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
const hud = new Hud(link, pointer);
const panel = new FeelPanel(camera);
const feel = new FeelController({ laser, room, design, hud, panel });
const facing = new FacingPointer(scene, camera, panel, room.surfaces); // outlined 3D arrow on the dial, aimed at the screen-centre point
const edge = new EdgeEditor({ scene, camera, laser, room, design, feel, hud }); // grab an edge, move, click to set

// The dial no longer prints the step (it floats with no text); keep the hook.

// ------------------------------------------------------- walkable world
// You can walk out of the room: through a doorway (any opening down to the
// floor and tall enough) or straight through an unbuilt (ghost) wall. Built
// walls block. Step into another room and it becomes the one you design;
// step into open ground and a fresh ghost room appears there, lined up with
// the wall you crossed (like chunks loading). Untouched ghost rooms vanish
// once you leave them; rooms you shaped stay. Everything (dial, edges, diff,
// daylight, undo, Grasshopper) works on the room you stand in. Key G: walk
// through on / off (off = the classic single room you can't leave).
const world = new World(design);
const worldView = new WorldView(scene, world);
const worldLight = new WorldLight(scene, world); // the rooms next to you, lit like yours (and the cells ahead)
let walkThrough = true;
world.rooms[0].ref = feel.ref;
look.walk = (p, d, dt) => world.walk(p, d, dt, { free: walkThrough && started && !feel.busy && !edge.active });
world.onSwitch = (rec, { spawned, from }) => {
  // A different room on screen: rebuild it at once (no fade from the last one's walls).
  room.diff.clear();
  room.setFocus(null);
  room.update(design.state, { steady: true }); // its light was already showing (worldLight.js): no pouring in again
  room.settle();
  look.bounds = { ...design.state.bounds };
  rec.ref ??= feelReference(design.state, camera.position, camera.rotation.y); // "neutral" = this room as you found it
  feel.ref = rec.ref;
  feel.facingId = null; // the dial re-reads the wall you face
  const n = world.rooms.indexOf(rec) + 1;
  const fromShaped = world.isKept(from) || Object.values(from.state.walls).some((w) => w.locked);
  if (!spawned) hud.toast(`Room ${n}`);
  else if (fromShaped) hud.toast('New room · shape it with the dial'); // not for every ghost chunk you cross
  // Grasshopper builds the room you are in; an untouched ghost room is not sent.
  if (world.isKept(rec)) design.send(link);
  link.send(world.worldMessage());
};

// ------------------------------------------------------------- openings
// Parametric systems in the openings (src/openings): screens, fins, louvers,
// kinetic panels, waffle grids. Evolve (the left tray): every 3 steps you walk,
// every opening's genes mutate and it morphs into its next generation.
const openings = new OpeningsLayer(scene, world, { renderer, room });
const openingsPanel = new OpeningsPanel(openings, { toast: (t) => hud.toast(t) });
design.openingSystems = () => openings.message(); // goes out with the design (exchange/design.json)
design.openingScreens = () => openings.screenMeshes(world.activeId); // ... and their meshes (exchange/openings.json)
// Grasshopper follows the systems too: when a generation settles, its measured
// openness changes the design (setScreens), which sends the room (onChange).
const screensSeen = { v: -1, state: null };

// ------------------------------------------------------------- sun
// The time of day (sunlight.js SUN_TIMES): only the direct sun moves (its
// patches, the shafts, the systems' shadows and blades); the daylight numbers
// are for an overcast sky. North is where the walls' names say.
const sunRow = document.getElementById('sun-times');
const sunLinks = Object.entries(SUN_TIMES).map(([id, t]) => {
  const b = document.createElement('button');
  b.className = 'link';
  b.textContent = t.label;
  b.title = t.title;
  b.addEventListener('click', () => {
    setSun(t);
    for (const [, x] of sunLinks) x.setAttribute('aria-pressed', String(x === b));
    hud.toast(`${t.label} sun`);
  });
  b.setAttribute('aria-pressed', String(t.azimuth === SUN.azimuth && t.elevation === SUN.elevation));
  sunRow.appendChild(b);
  return [id, b];
});
onSun(() => {
  room.update(room.state ?? design.state, { steady: true }); // its sun patches, worked out again
  worldLight.resun(); // and the rooms next door
});

// ------------------------------------------------------------ materials
// What each surface is made of (generate/materials.js): point at a wall, the
// floor or the ceiling and pick one on the tray (bottom right). A material's reflectance
// changes the daylight score; it shows as a clay-toned colour with thin joint
// lines. Key M shows / hides the tray.
// The site's climate (on the same tray) scores each material's fit; it goes
// to Grasshopper with the design.
const materials = new MaterialsPanel({
  design, laser, pointer, feel, edge,
  toast: (t) => hud.toast(t),
  onClimate: () => design.send(link),
});

// The two trays (openings, materials) are angled in toward you and swing
// with the dial as you turn: the bottom of the view is one curved console
// (ui/sway.js).
// The hand reaches the trays too (the laser only hits 3D things): ui/handUI.js.
const handUI = new HandUI(pointer);
// A script can drive the viewer through these same inputs (footage, walkthroughs): director.js.
const director = new Director({ camera, look, pointer, panel, feel, design, enter: () => enter(), started: () => started, still: (o) => renderStill(o) });
window.director = director;
const traySway = new TraySway(camera, document.querySelector('.hud'), [
  document.getElementById('gen-tray'), document.getElementById('mat-tray'),
]);

// Rooms · New: replace the world with three new connected rooms, every wall
// and ceiling built, with doorways, windows and skylights (generate/demo.js),
// and stand in the middle of the first.
document.getElementById('demo-rooms').addEventListener('click', () => {
  if (feel.busy) feel.cancel();
  if (edge.active) edge.cancel();
  world.load(demoRooms());
  const [cx, cz] = centre(design.state);
  look.reset(cx, cz);
  hud.toast('New rooms · random sizes and openings');
});

// Rooms · Preset: the three rooms you kept (generate/saved-rooms.json), the same every time.
document.getElementById('saved-rooms').addEventListener('click', () => {
  if (feel.busy) feel.cancel();
  if (edge.active) edge.cancel();
  world.load(structuredClone(savedRooms));
  const [cx, cz] = centre(design.state);
  look.reset(cx, cz);
  hud.toast('Preset rooms');
});

// Every change (approval, edge edit, undo) is rebuilt and sent to the
// vision server, which writes exchange/openings.json + exchange/design.json
// (and exchange/world.json: every room).
design.onChange = (state) => {
  room.update(state, { steady: edge.committing }); // an edge edit's light was already there
  look.bounds = { ...state.bounds };
  world.checkInside(camera.position); // a wall moved past you: glide back in
  design.send(link);
  link.send(world.worldMessage());
};

// Sync on every (re)connect. A freshly loaded page is the empty ghost room, so
// this also clears Grasshopper / Rhino back to it.
link.addEventListener('connection', () => {
  if (link.connected) {
    design.send(link);
    link.send(world.worldMessage());
  }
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
    return feel.open(hit);
  }
  // The floor does nothing on a click.
}

/** Edges light up only when nothing else owns the pointer. */
function edgeHoverAllowed() {
  if (!started || feel.busy || pointer.mode === 'idle' || pointer.overUI) return false;
  if (laser.hit && (laser.hit.surface.kind === 'panel' || laser.hit.option)) return false; // on the dial
  return !(look.drag && look.drag.moved > 4); // turning the view
}

// ------------------------------------------------------------ keyboard
window.addEventListener('keydown', (e) => {
  if (!started) return;
  const k = e.key.toLowerCase();
  if (k === 'escape') {
    if (edge.active) edge.cancel();
    else if (feel.busy) feel.cancel();
  }
  if (k === 'backspace' || k === 'delete') {
    e.preventDefault();
    if (edge.active) edge.cancel();
    else if (feel.busy) feel.cancel();
    else {
      const undone = design.undo();
      hud.toast(
        !undone ? 'Nothing to undo' :
        undone.blocked ? "Can't undo · the room next door is in the way" :
        undone.kind === 'edit' || undone.kind === 'material' ? `Undid · ${undone.title}` :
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
  if (k === 'r') {
    const [cx, cz] = centre(design.state);
    look.reset(cx, cz); // back to the middle of the room you are in
  }
  if (k === 'g') {
    walkThrough = !walkThrough;
    hud.toast(walkThrough ? 'Walk through on · doorways and unbuilt walls' : 'Walk through off · stay in this room');
  }
  if (k === 'm') hud.toast(materials.toggle() ? 'Materials · point at a surface, then pick' : 'Materials hidden · M shows them');
  if (k === 't') openingsPanel.toggleLive();
  if (k === 'n') openingsPanel.next();
  if (k === 'b') openingsPanel.back();
  if (k === '3') {
    feel.buildable = !feel.buildable;
    hud.toast(feel.buildable ? 'Buildable rules on · standard sizes, 15 cm module' : 'Buildable rules off · free sizes');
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
    } else if (pointer.mouseInside && !pointer.overUI && !look.drag && pointer.mx !== undefined && !pointer.scripted) {
      // (a scripted cursor never pans by passing an edge: director.js turns the view itself)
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

  director.update(dt); // a script driving the viewer, if any (before the inputs it drives)
  look.update(dt);
  pointer.update(dt);

  updateEdgePan(dt);

  camera.updateMatrixWorld();
  const overTray = handUI.update(started); // hand over a tray: it takes the pinch, not the room
  laser.update(started && !overTray ? pointer : { ...pointer, mode: 'idle' }, dt, t);
  edge.update(dt, pointer, edgeHoverAllowed()); // hover / drag, from this frame's ray
  room.diff.pointer = started && laser.hit && !laser.hit.option ? laser.hit.point : null; // pointed-at dimensions light up
  if (pointer.takeSelect() && !handUI.press()) select(); // raycast above used the exact press position
  // In mouse mode the reticle *is* the cursor.
  renderer.domElement.classList.toggle('reticle-cursor', started && pointer.source === 'mouse' && !!laser.hit);
  feel.update(dt);
  facing.update(dt); // after the panel has placed the dial this frame
  traySway.update(panel.tilt); // the trays swing with the dial (ui/sway.js)
  room.tick(dt);
  room.ground.position.set(camera.position.x, room.ground.position.y, camera.position.z); // the plane never ends
  // The rooms next to you (lit like yours) and the cells ahead, then the rest as massing.
  const free = walkThrough && started;
  const lit = worldLight.update(camera.position, { phantoms: free, dt });
  if (worldLight.applyCells(room)) room.update(room.state, { steady: true }); // walls next to a phantom: shared-wall reveals
  worldLight.tick(dt, camera.position);
  worldView.update(camera.position, lit); // the other rooms (only the ones near you are drawn)
  openings.update(dt, camera.position, camera);
  // The systems' measured openness goes on the room you are in (it dims the
  // daylight it scores; see openings/layer.js screens()).
  if (screensSeen.v !== openings.screensVersion || screensSeen.state !== design.state) {
    screensSeen.v = openings.screensVersion;
    design.setScreens(openings.screens(world.activeId));
    screensSeen.state = design.state;
  }
  openingsPanel.tick();
  materials.tick();
  // Walls clear softly as you walk up to them (not while designing one, or when you can't leave).
  const see = surfaceUniforms.uSeeOn;
  see.value += ((free && !feel.busy && !edge.active ? 1 : 0) - see.value) * (1 - Math.exp(-dt * 4));
  hud.update();

  // Exposure follows the daylight of the room on screen, gently: the surfaces
  // already brighten with the real daylight, so "Brighter" feels brighter
  // without washing out the dark, light-sculpted interior.
  const df = room.metrics?.day.avg ?? 0;
  const exposure = 1 + 0.22 * THREE.MathUtils.smoothstep(df, 0, 5);
  renderer.toneMappingExposure += (exposure - renderer.toneMappingExposure) * (1 - Math.exp(-dt * 3));

  renderer.render(scene, camera);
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

/**
 * ?film&shot=<name> (dev server only): play scripts/shots/<name>.js on its
 * own, with no automation attached to the tab. The page first fills with a
 * calibration colour for 8 s (time to bring the window forward; its end marks
 * where and when the footage starts), and each
 * event is logged by the dev server (vite.config.js /__shot).
 */
const SHOT = import.meta.env.DEV ? new URLSearchParams(location.search).get('shot') : null;
if (SHOT) {
  const send = (event) => fetch('/__shot', {
    method: 'POST',
    body: JSON.stringify({ shot: SHOT, event, t: Date.now(), w: innerWidth, h: innerHeight, dpr: devicePixelRatio }),
  }).catch(() => {});
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  (async () => {
    const mark = document.createElement('div');
    mark.style.cssText = 'position:fixed;inset:0;background:#ff00ff;z-index:99999';
    document.body.appendChild(mark);
    await sleep(8000); // time to bring the window forward
    send('mark-off');
    mark.remove();
    await sleep(600);
    const { default: shot } = await import(/* @vite-ignore */ `/scripts/shots/${SHOT.replace(/[^\w-]/g, '')}.js`);
    send('start');
    try {
      await shot(director);
      send('end');
    } catch (e) {
      send(`error: ${e.message}`);
    }
  })();
}

/**
 * One frame at `height` device pixels (the archive wants >= 3000 on the short
 * side), as a PNG blob: what the canvas shows (the room, the dial and its
 * chips; not the DOM trays). `pose` ({ position, target, fov }) renders from a
 * free camera instead (aerials), without what is attached to your view (the
 * dial). `cursor: false` leaves out the cursor (its ring and the grid it
 * lights). The screen's own resolution comes back afterwards.
 */
async function renderStill({ height = 3000, pose = null, cursor = true } = {}) {
  const prev = pixelRatio;
  renderer.setPixelRatio(height / window.innerHeight);
  renderer.setSize(window.innerWidth, window.innerHeight);
  syncLines(); // strokes keep their proportions at the new resolution
  let cam = camera;
  const attached = camera.children.map((c) => [c, c.visible]);
  if (pose) {
    cam = new THREE.PerspectiveCamera(pose.fov ?? camera.fov, camera.aspect, 0.05, 500);
    cam.position.set(pose.position.x, pose.position.y, pose.position.z);
    cam.lookAt(pose.target.x, pose.target.y, pose.target.z);
    for (const [c] of attached) c.visible = false;
  }
  const hide = cursor ? [] : [
    [laser.reticle, 'visible', false], [surfaceUniforms.uRingAmt, 'value', 0], [surfaceUniforms.uHoverAmt, 'value', 0],
  ].map(([o, k, v]) => { const was = o[k]; o[k] = v; return [o, k, was]; });
  renderer.render(scene, cam);
  for (const [o, k, was] of hide) o[k] = was;
  const blob = await new Promise((r) => renderer.domElement.toBlob(r, 'image/png')); // (a snapshot taken at the call)
  for (const [c, v] of attached) c.visible = v;
  setPixelRatio(prev);
  syncLines();
  return blob;
}

// Debug handle for the console.
window.aai = { scene, camera, link, pointer, laser, design, room, feel, facing, edge, look, world, worldView, worldLight, openings, openingsPanel, materials, renderer, labels, perf };
