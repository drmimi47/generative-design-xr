import * as THREE from 'three';
import { LineSegments2 } from 'three/examples/jsm/lines/LineSegments2.js';
import { LineSegmentsGeometry } from 'three/examples/jsm/lines/LineSegmentsGeometry.js';
import { LineMaterial } from 'three/examples/jsm/lines/LineMaterial.js';
import { LINE, GLOW } from './ui/lines.js';

/**
 * Where you are facing: a small outlined 3D arrow in the feel dial's hollow
 * that aims at the exact point in the room at the centre of the screen.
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

const FAR = 14; // m, when the centre of the screen looks out at nothing
const ORDER = { fill: 46, halo: 47, line: 48 }; // over the dial (41..44)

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
    this.depth = -1;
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
    this.target = new THREE.Vector3();
    this.local = new THREE.Vector3();
    this.toCam = new THREE.Vector3();
    this.ax = new THREE.Vector3();
    this.ay = new THREE.Vector3();
    this.az = new THREE.Vector3();
    this.basis = new THREE.Matrix4();
  }

  /** Call after the camera and the panel have been updated this frame. */
  update(dt) {
    const cam = this.camera;
    // The exact point at the centre of the screen (HUD meshes are not tested).
    this.raycaster.setFromCamera(this.ndc, cam);
    this.hits.length = 0;
    this.raycaster.intersectObjects(this.surfaces, false, this.hits);
    const h = this.hits[0];
    const goal = h ? h.distance : FAR;
    // Ease the depth only across jumps (a corner, a window): every depth along
    // the centre ray still lands on the centre of the screen.
    this.depth = this.depth < 0 ? goal : this.depth + (goal - this.depth) * (1 - Math.exp(-dt * 22));
    const ray = this.raycaster.ray;
    this.target.copy(ray.origin).addScaledVector(ray.direction, this.depth);
    if (h) {
      const s = h.object.userData.surface;
      this.normal.copy(s ? s.normal : h.face.normal);
      this.info.point.copy(h.point);
      this.info.surface = s;
      this.info.distance = h.distance;
      this.hit = this.info;
    } else this.hit = null;

    // Aim the arrow (in the dial's swaying frame) at the target, its top
    // turned toward the eye so its outline reads.
    const g = this.panel.dialGroup;
    const a = this.arrow;
    this.local.copy(this.target);
    g.worldToLocal(this.local).sub(a.position);
    this.ay.copy(this.local).normalize();
    this.toCam.setFromMatrixPosition(cam.matrixWorld);
    g.worldToLocal(this.toCam).sub(a.position);
    this.ax.crossVectors(this.ay, this.toCam);
    if (this.ax.lengthSq() < 1e-10) this.ax.set(1, 0, 0);
    this.ax.normalize();
    this.az.crossVectors(this.ax, this.ay);
    a.quaternion.setFromRotationMatrix(this.basis.makeBasis(this.ax, this.ay, this.az));
  }
}
