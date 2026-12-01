import * as THREE from 'three';
import { CSS2DObject } from 'three/examples/jsm/renderers/CSS2DRenderer.js';
import { surfaceUniforms } from './surfaceMaterial.js';
import { LINE, LINE_GLSL, lineUniforms, syncLines } from './ui/lines.js';

// The beam is a unit cylinder along y; its radius is set here in screen
// space (uWidth CSS px at every depth), so it is a true hairline end to end.
const beamVert = /* glsl */ `
  uniform float uWidth;   // CSS px
  uniform float uMppZ;    // metres per CSS px per metre of depth
  varying float vT;
  void main() {
    vT = position.y; // 0 at origin, 1 at hit
    vec4 axis = modelViewMatrix * vec4(0.0, position.y, 0.0, 1.0);
    vec3 radial = (modelViewMatrix * vec4(position.x, 0.0, position.z, 0.0)).xyz;
    float r = 0.5 * uWidth * uMppZ * max(-axis.z, 0.01);
    gl_Position = projectionMatrix * vec4(axis.xyz + radial * r, 1.0);
  }`;
const beamFrag = /* glsl */ `
  uniform vec3 uColor; uniform float uOpacity;
  varying float vT;
  void main() {
    float a = uOpacity * smoothstep(0.0, 0.3, vT) * (1.0 - 0.35 * vT);
    gl_FragColor = vec4(uColor, a);
  }`;

function beamMesh(color, opacity) {
  const geo = new THREE.CylinderGeometry(1, 1, 1, 8, 1, true);
  geo.translate(0, 0.5, 0);
  const mat = new THREE.ShaderMaterial({
    uniforms: { uColor: { value: new THREE.Color(color) }, uOpacity: { value: opacity }, uWidth: { value: LINE.hair }, uMppZ: { value: 0.002 } },
    vertexShader: beamVert,
    fragmentShader: beamFrag,
    transparent: true,
    depthWrite: false,
    toneMapped: false,
  });
  const m = new THREE.Mesh(geo, mat);
  m.renderOrder = 10;
  m.frustumCulled = false;
  return m;
}

const FLAT_SPAN = 1.4; // the flat ring's quad, in ring radii (room for the diffusion)
const flatVert = /* glsl */ `
  varying vec2 vP;
  void main() {
    vP = position.xy; // ring radius = 1
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }`;
const flatFrag = /* glsl */ `
  uniform float uOpacity;
  uniform float uLinePR;
  varying vec2 vP;
  ${LINE_GLSL}
  void main() {
    float d = lineDist(length(vP) - 1.0); // buffer px from the ring
    float core = lineCore(d, LINE_REGULAR);
    float bloom = 0.3 * lineBloom(d, LINE_REGULAR);
    float diffuse = 0.12 * lineDiffuse(d, LINE_REGULAR);
    float lit = max(core, bloom);
    float a = (lit + diffuse * (1.0 - lit)) * uOpacity;
    gl_FragColor = vec4(vec3(lit / max(lit + diffuse * (1.0 - lit), 1e-4)), a);
  }`;

// The reticle: a plain white circle, ~3x the old orange one (angular radius).
export const RING_ANG = 0.05; // rad
const PULSE_TIME = 0.45; // s
// Where the ring is cast from in mouse mode (camera space): a little below and
// to the right of the eye, like a hand-held projector, so it wraps visibly.
const MOUSE_PROJECTOR = new THREE.Vector3(0.16, -0.24, -0.05);

/**
 * The "laser pointer": a ray from the eye through the cursor and a reticle.
 *
 * On the room the reticle is PROJECTED: the surface shader (surfaceMaterial.js)
 * draws every point whose angle off the projector -> hit axis is RING_ANG, so
 * the ring bends over corners, into window reveals and down onto the floor as
 * if a projector in your hand cast it. Its line is the regular weight
 * (ui/lines.js), a constant on-screen width.
 * On the dial and on in-world buttons (not room surfaces) a flat ring of the
 * same size stands in. In hand mode a thin white beam runs from the hand.
 */
export class Laser {
  constructor(scene, camera, targets) {
    this.camera = camera;
    this.targets = targets;
    this.raycaster = new THREE.Raycaster();
    this.hit = null;
    this.pressAnim = 0;
    this.pulseT = 1;
    this.visibleAmt = 0;
    // Set by the feel controller (lockSurface: free for a tool that needs it):
    this.lockSurface = null; // slide along this surface's plane (clamped to it)
    this.extraTargets = [];  // in-world buttons (userData.option)
    this.exclusive = false;  // hit ONLY extraTargets (floating panels drawn on top)
    this.overlay = [];       // always tested first (the feel instrument's card)
    this.showLabel = true;
    // --- edge editing (edgeEdit.js) ---
    this.labelOverride = null; // text beside the ring instead of the surface readout ('' = none)
    // --- end edge editing ---
    this.plane = new THREE.Plane();

    // Beam from the hand: one white hairline (regular while pressing).
    this.beam = new THREE.Group();
    this.core = beamMesh('#ffffff', 0.55);
    this.beam.add(this.core);
    scene.add(this.beam);

    // Flat ring (dial, buttons): the same look as the projected one (crisp
    // white, ~1.5 px bloom, very wide faint dark diffusion), drawn on a quad.
    this.reticle = new THREE.Group();
    this.ring = new THREE.Mesh(
      new THREE.PlaneGeometry(2 * FLAT_SPAN, 2 * FLAT_SPAN),
      new THREE.ShaderMaterial({
        uniforms: { uOpacity: { value: 1 }, uLinePR: lineUniforms.uLinePR },
        vertexShader: flatVert,
        fragmentShader: flatFrag,
        transparent: true,
        depthWrite: false,
        polygonOffset: true,
        polygonOffsetFactor: -4,
      })
    );
    this.reticle.add(this.ring);
    scene.add(this.reticle);
    this.reticleMeshes = [this.ring];
    this.onPanel = null;

    // Surface readout next to the ring: white type, no box.
    this.labelEl = document.createElement('div');
    this.labelEl.className = 'reticle-label';
    this.label = new CSS2DObject(this.labelEl);
    this.label.center.set(0, 0.5);
    scene.add(this.label);
    this.lastLabel = '';

    this.proj = new THREE.Vector3();
    this.look = new THREE.Vector3();
  }

  pulse() {
    this.pressAnim = 1;
    this.pulseT = 0;
  }

  update(pointer, dt, time) {
    syncLines(); // shader strokes follow the renderer's adaptive pixel ratio
    const ndc = new THREE.Vector2(pointer.x * 2 - 1, -(pointer.y * 2 - 1));
    this.raycaster.setFromCamera(ndc, this.camera);
    const idle = pointer.mode === 'idle';
    const ls = this.lockSurface;
    if (ls) {
      // Sizing an opening: intersect the wall's plane and clamp to the wall,
      // so pointing past a corner still drags the outline to the edge.
      const p = idle ? null : this.raycaster.ray.intersectPlane(this.plane.setFromNormalAndCoplanarPoint(ls.normal, ls.origin), new THREE.Vector3());
      if (p) {
        const rel = p.sub(ls.origin);
        const u = THREE.MathUtils.clamp(rel.dot(ls.u), 0, ls.size[0]);
        const v = THREE.MathUtils.clamp(rel.dot(ls.v), 0, ls.size[1]);
        const point = ls.origin.clone().addScaledVector(ls.u, u).addScaledVector(ls.v, v);
        this.hit = { surface: ls, point, normal: ls.normal.clone(), u, v, distance: point.distanceTo(this.raycaster.ray.origin) };
      } else if (idle) {
        this.hit = null;
      } // else: pointing away from the wall, keep the last hit
    } else {
      const pool = this.exclusive ? this.extraTargets : [...this.targets, ...this.extraTargets];
      // The instrument is drawn on top of the room, so it wins over anything behind it.
      const top = idle || !this.overlay.length ? null : this.raycaster.intersectObjects(this.exclusive ? pool : this.overlay, false)[0];
      const h = idle ? null : top || this.raycaster.intersectObjects(pool, false)[0];
      if (h) {
        const s = h.object.userData.surface;
        const rel = h.point.clone().sub(s.origin);
        this.hit = {
          surface: s,
          option: h.object.userData.option || null,
          point: h.point.clone(),
          normal: s.normal.clone(),
          u: rel.dot(s.u),
          v: rel.dot(s.v),
          distance: h.distance,
        };
      } else {
        this.hit = null;
      }
    }

    const hand = pointer.source === 'hand';
    const showBeam = hand && (pointer.mode === 'aim' || pointer.mode === 'press') && this.hit;
    this.visibleAmt += ((this.hit ? 1 : 0) - this.visibleAmt) * (1 - Math.exp(-dt * 12));
    this.pressAnim = Math.max(0, this.pressAnim - dt * 2.5);
    this.pulseT = Math.min(1, this.pulseT + dt / PULSE_TIME);

    // Surface grid reveal follows the hit point.
    const u = surfaceUniforms;
    const wantGrid = this.hit && pointer.mode !== 'idle' ? 1 : 0;
    u.uHoverAmt.value += (wantGrid - u.uHoverAmt.value) * (1 - Math.exp(-dt * 8));
    if (this.hit) u.uHover.value.lerp(this.hit.point, this.reticle.visible || u.uRingAmt.value > 0.01 ? 1 - Math.exp(-dt * 30) : 1);

    // Where the ring is cast from: the hand, or a virtual projector near the eye.
    if (hand) {
      const hx = (pointer.handX - 0.5) * 0.5;
      this.proj.set(0.16 + hx, -0.26, -0.3);
    } else this.proj.copy(MOUSE_PROJECTOR);
    this.proj.applyMatrix4(this.camera.matrixWorld);

    // Anticipation: the ring tightens as the fingers close, so you can see a
    // pinch coming before it registers; a press pops it.
    const closing = hand ? Math.max(0, (pointer.pinchStrength || 0) - 0.3) / 0.7 : 0;
    const press = pointer.mode === 'press' ? 0.78 : 1 - 0.18 * closing;
    const ang = RING_ANG * press * (1 + this.pressAnim * 0.25);

    // Projected on the room; flat on the dial and on in-world buttons.
    const flat = !!this.hit && (this.hit.surface.kind === 'panel' || !!this.hit.option);
    const onRoom = !!this.hit && !flat;
    u.uRingAmt.value = onRoom ? this.visibleAmt : 0;
    if (this.hit) {
      u.uRingEye.value.copy(this.proj);
      u.uRingDir.value.subVectors(this.hit.point, this.proj).normalize();
      u.uRingAng.value = ang;
    }
    // Select pulse: a second white ring expanding and fading.
    const pe = 1 - (1 - this.pulseT) ** 2;
    u.uPulseAng.value = RING_ANG * (1 + 1.4 * pe);
    u.uPulseAmt.value = onRoom ? (1 - this.pulseT) * 0.9 : 0;

    // The flat ring. On the dial (drawn on top of everything) it must be too.
    this.reticle.visible = flat;
    const onPanel = this.hit?.surface.kind === 'panel';
    if (onPanel !== this.onPanel) {
      this.onPanel = onPanel;
      for (const m of this.reticleMeshes) {
        m.material.depthTest = !onPanel;
        m.renderOrder = onPanel ? 90 : 11;
      }
    }
    const pxPerRad = window.innerHeight / 2 / Math.tan(THREE.MathUtils.degToRad(this.camera.fov) / 2);
    if (this.hit) {
      const { point, normal, distance } = this.hit;
      if (flat) {
        this.reticle.position.copy(point).addScaledVector(normal, 0.002);
        this.look.copy(point).add(normal);
        this.reticle.lookAt(this.look);
        const r = Math.tan(ang) * distance;
        this.reticle.scale.setScalar(r);
        this.ring.material.uniforms.uOpacity.value = this.visibleAmt;
      }

      const text = this.labelOverride ?? `${this.hit.surface.label} · u ${this.hit.u.toFixed(2)} · v ${this.hit.v.toFixed(2)}`; // (edge editing: labelOverride)
      // Beside the ring, on whichever side has room.
      const left = pointer.x > 0.72;
      this.label.position.copy(point);
      this.label.center.set(left ? 1 : 0, 0.5);
      // (The projected ring can sit a little off the point on a slanted surface.)
      this.labelEl.style.marginLeft = `${(left ? -1 : 1) * Math.round(ang * pxPerRad * 1.4 + 14)}px`;
      if (text !== this.lastLabel) {
        this.labelEl.textContent = text;
        this.lastLabel = text;
      }
    }
    this.labelEl.style.opacity = this.hit && pointer.mode !== 'idle' && this.showLabel && !onPanel ? '1' : '0';

    // Beam from the hand to the hit point
    this.beam.visible = !!showBeam;
    if (showBeam) {
      const origin = this.proj;
      const dir = this.hit.point.clone().sub(origin);
      const len = dir.length();
      dir.normalize();
      const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir);
      const m = this.core;
      m.position.copy(origin);
      m.quaternion.copy(q);
      const bu = m.material.uniforms;
      bu.uWidth.value = pointer.mode === 'press' ? LINE.regular : LINE.hair;
      bu.uMppZ.value = (2 * Math.tan(THREE.MathUtils.degToRad(this.camera.fov) / 2)) / window.innerHeight;
      // Stop just short of the ring's centre, so the ring reads on its own.
      m.scale.set(1, len * 0.985, 1);
    }
  }
}
