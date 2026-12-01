import * as THREE from 'three';
import { LineSegments2 } from 'three/examples/jsm/lines/LineSegments2.js';
import { LineSegmentsGeometry } from 'three/examples/jsm/lines/LineSegmentsGeometry.js';
import { LineMaterial } from 'three/examples/jsm/lines/LineMaterial.js';
import { LINE, GLOW } from './ui/lines.js';

/**
 * Where you are facing: a small outlined 3D arrow in the feel dial's hollow,
 * a compass for your gaze inside the room.
 *
 *   looking level   it points forward, into the room (in perspective its tip
 *                   heads for the centre of the screen, where you look)
 *   tilting up      it tilts up with you, and stands straight up while the
 *                   dial targets the ceiling (same thresholds as feel.js)
 *   tilting down    it dips forward-down (never past side-on to the eye, so it
 *                   never turns end-on or flips to point back up)
 *   turning         it leans a little into the turn, then settles forward
 *
 * It is built from the camera's pitch and turn rate, not by aiming at the
 * raycast point: that point always lies on the centre ray, so from a dial
 * fixed low on screen the old aim pointed up-into-the-screen whatever you did
 * (looking at the floor tilted it *up*, like looking at the ceiling).
 *
 * Drawn like a technical sketch: only the visible edges of an extruded arrow
 * (front face + the sides that show its thickness), pure white hairlines with
 * a faint white bloom, and a whisper of fill. The fill writes depth into a freshly
 * cleared depth buffer, so the arrow's own hidden edges drop out (hidden-line
 * removal) while the room can never hide it.
 *
 * There is no beam to the centre any more; the projected reticle (laser.js)
 * is the only mark in the room. One raycast per frame (this.hit is kept for
 * anyone who wants the centre point); no per-frame allocations.
 */

const ORDER = { fill: 46, halo: 47, line: 48 }; // over the dial (41..44)

// ------------------------------------------------------------ gaze -> arrow
// The arrow's elevation in the camera's frame (rad, + = up the screen). 0 is
// straight into the screen: its tip heads for the screen centre.
const DEG = Math.PI / 180;
const UP_GAIN = 2.2; // tilting up reads stronger than the head's own pitch...
const UP_MAX = 50 * DEG; // ...until the dial switches to the ceiling
const UP_CEIL = 88 * DEG; // the ceiling: straight up (a hair back, so its depth still shows)
const DOWN_MAX = 15 * DEG; // dipping down, kept well clear of the line of sight
const LIFT = 0.05; // panel m in front of the hollow's centre, toward the eye
const DOWN_SOFT = 30 * DEG; // head pitch over which the dip eases in
// Mirrors LOOK_UP in feel.js: forward y above 0.35 targets the ceiling, below 0.25 leaves it.
const LOOK_UP = { enter: 0.35, leave: 0.25 };
const LEAD = 0.12; // s of turn the arrow leans into (heading)
const LEAD_MAX = 26 * DEG;
const EASE = 9; // 1/s, the arrow's own easing

// ------------------------------------------------------------ arrow
// Profile in the XY plane, +Y = forward (like the reference: a head with
// shoulders, a slightly tapering shaft), extruded along Z (its top faces you).
const S = 0.032;       // panel metres per profile unit
const DEPTH = 0.011;   // extrusion (panel metres)
const PROFILE = [
  [0, 1.0], [0.52, 0.4], [0.2, 0.4], [0.15, -0.9], [-0.15, -0.9], [-0.2, 0.4], [-0.52, 0.4],
];

function arrowGeometry() {
  const shape = new THREE.Shape(PROFILE.map(([x, y]) => new THREE.Vector2(x * S, (y - 0.05) * S)));
  const g = new THREE.ExtrudeGeometry(shape, { depth: DEPTH, bevelEnabled: false });
  g.translate(0, 0, -DEPTH / 2);
  return g;
}

export class FacingPointer {
  /**
   * @param scene    the scene (unused now: nothing of this lives in the room)
   * @param camera   the camera (must be in the scene)
   * @param panel    the feel panel: the arrow sits on its dial and sways with it
   * @param surfaces the room's surface meshes (walls, floor, ceiling)
   */
  constructor(scene, camera, panel, surfaces) {
    this.camera = camera;
    this.panel = panel;
    this.surfaces = surfaces;
    this.raycaster = new THREE.Raycaster();
    this.hits = [];
    this.normal = new THREE.Vector3();
    this.info = { point: new THREE.Vector3(), normal: this.normal, surface: null, distance: 0 };
    this.hit = null; // what is at the centre of the screen (this.info, reused) or null

    // The arrow, floating just in front of the dial's hollow centre.
    const solid = arrowGeometry();
    const edges = new LineSegmentsGeometry().fromEdgesGeometry(new THREE.EdgesGeometry(solid, 20));
    this.arrow = new THREE.Group();
    this.arrow.position.set(0, 0, 0.05);

    // Faint fill: clears depth first (the room must never hide the arrow), then
    // writes it, so the lines below are hidden where the arrow hides them.
    const fill = new THREE.Mesh(
      solid,
      new THREE.MeshBasicMaterial({
        // a whisper of dark, like the panels' fill: separates it from a bright room
        color: 0x0e0e12, transparent: true, opacity: 0.1, depthTest: true, depthWrite: true, toneMapped: false,
        polygonOffset: true, polygonOffsetFactor: 2, polygonOffsetUnits: 2,
      })
    );
    fill.renderOrder = ORDER.fill;
    fill.onBeforeRender = (renderer) => renderer.clearDepth();

    const lineMat = (color, width, opacity) =>
      new LineMaterial({ color, linewidth: width, transparent: true, opacity, depthTest: true, depthWrite: false, toneMapped: false });
    // Pure white edges that read luminous: two soft white bloom passes (a
    // camera's halation on a bright line), then the crisp line at the regular
    // weight (ui/lines.js; LineMaterial widths are CSS px). The bloom passes
    // scale with the stroke: one and two bloom sigmas either side.
    const w = LINE.regular;
    const bloomWide = new LineSegments2(edges, lineMat(0xffffff, w * (1 + 4 * GLOW.bloom), 0.07));
    const bloom = new LineSegments2(edges, lineMat(0xffffff, w * (1 + 2 * GLOW.bloom), 0.2));
    bloomWide.renderOrder = bloom.renderOrder = ORDER.halo;
    const lines = new LineSegments2(edges, lineMat(0xffffff, w, 1));
    lines.renderOrder = ORDER.line;
    for (const o of [fill, bloomWide, bloom, lines]) o.frustumCulled = false;
    this.arrow.add(fill, bloomWide, bloom, lines);
    panel.dialGroup.add(this.arrow);

    // Scratch objects, reused every frame.
    this.ndc = new THREE.Vector2(0, 0);
    this.fwd = new THREE.Vector3();
    this.dir = new THREE.Vector3();
    this.toCam = new THREE.Vector3();
    this.ax = new THREE.Vector3();
    this.ay = new THREE.Vector3();
    this.az = new THREE.Vector3();
    this.basis = new THREE.Matrix4();
    this.inv = new THREE.Quaternion();
    // Gaze state: the eased elevation and lean the arrow shows.
    this.lookingUp = false;
    this.elev = null;
    this.lean = 0;
    this.lastHeading = null;
  }

  /** Call after the camera and the panel have been updated this frame. */
  update(dt) {
    const cam = this.camera;
    // The exact point at the centre of the screen (HUD meshes are not tested).
    this.raycaster.setFromCamera(this.ndc, cam);
    this.hits.length = 0;
    this.raycaster.intersectObjects(this.surfaces, false, this.hits);
    const h = this.hits[0];
    if (h) {
      const s = h.object.userData.surface;
      this.normal.copy(s ? s.normal : h.face.normal);
      this.info.point.copy(h.point);
      this.info.surface = s;
      this.info.distance = h.distance;
      this.hit = this.info;
    } else this.hit = null;

    // Gaze, from the camera's forward vector (world): pitch and heading.
    const f = cam.getWorldDirection(this.fwd);
    const y = THREE.MathUtils.clamp(f.y, -1, 1);
    const pitch = Math.asin(y);
    const heading = Math.atan2(-f.x, -f.z);
    this.lookingUp = y > (this.lookingUp ? LOOK_UP.leave : LOOK_UP.enter);

    // Elevation shown: up with gain, straight up on the ceiling; down eased
    // toward a limit that stays clear of the eye's line of sight.
    const goalElev = this.lookingUp ? UP_CEIL
      : pitch >= 0 ? Math.min(UP_MAX, pitch * UP_GAIN)
      : -DOWN_MAX * Math.tanh(-pitch / DOWN_SOFT);
    // Heading: lean into the turn (turn rate x LEAD), settle when still.
    let rate = 0;
    if (this.lastHeading !== null && dt > 0) {
      rate = Math.atan2(Math.sin(heading - this.lastHeading), Math.cos(heading - this.lastHeading)) / dt;
    }
    this.lastHeading = heading;
    const goalLean = THREE.MathUtils.clamp(rate * LEAD, -LEAD_MAX, LEAD_MAX);
    const k = 1 - Math.exp(-dt * EASE);
    if (this.elev === null) this.elev = goalElev;
    this.elev += (goalElev - this.elev) * k;
    this.lean += (goalLean - this.lean) * k;

    // The direction in the camera's frame (lean > 0 = turning left), then
    // into the dial's swaying frame, so the arrow holds still as the dial sways.
    const ce = Math.cos(this.elev);
    this.dir.set(-Math.sin(this.lean) * ce, Math.sin(this.elev), -Math.cos(this.lean) * ce);
    const g = this.panel.dialGroup;
    const a = this.arrow;
    this.dir.applyQuaternion(this.inv.copy(g.quaternion).invert());
    this.ay.copy(this.dir).normalize();

    // Float it in front of the hollow along the line to the eye, so it sits
    // dead centre on screen (straight out along z, perspective pushed it low).
    this.toCam.setFromMatrixPosition(cam.matrixWorld);
    g.worldToLocal(this.toCam);
    a.position.copy(this.toCam).normalize().multiplyScalar(LIFT);
    this.toCam.sub(a.position);

    // Roll: its top turned toward the eye so the outline always reads. The
    // eye is never along the arrow (elevation stays above the line of sight),
    // so this frame is stable; the fallback is only a guard.
    this.ax.crossVectors(this.ay, this.toCam);
    if (this.ax.lengthSq() < 1e-10) this.ax.set(1, 0, 0);
    this.ax.normalize();
    this.az.crossVectors(this.ax, this.ay);
    a.quaternion.setFromRotationMatrix(this.basis.makeBasis(this.ax, this.ay, this.az));
  }
}
