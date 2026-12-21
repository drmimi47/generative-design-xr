import * as THREE from 'three';
import { ROOM, EYE_HEIGHT, WALK_MARGIN } from './config.js';

/**
 * Laptop-friendly first-person controls.
 *   drag (mouse / trackpad)   look around
 *   two-finger scroll         look around
 *   WASD                      walk
 *   arrow keys                look
 * A click without drag is reported as a 'tap' event (used for mouse select).
 * Designed so the same yaw / pitch can later be driven by an XR headset pose.
 */
export class LookControls extends EventTarget {
  constructor(camera, dom) {
    super();
    this.camera = camera;
    this.dom = dom;
    this.yaw = 0;
    this.pitch = 0;
    this.targetYaw = 0;
    this.targetPitch = 0;
    this.velocity = new THREE.Vector3();
    this.keys = new Set();
    this.enabled = true;
    this.drag = null;
    // Walkable area; follows the room as walls move (set by main.js).
    this.bounds = { x0: -ROOM.width / 2, x1: ROOM.width / 2, z0: -ROOM.depth / 2, z1: ROOM.depth / 2 };
    // Optional (p, d, dt) => p: replaces the clamp to `bounds` (main.js wires the walkable world).
    this.walk = null;
    // Optional (dt) => { x, z } | null: a scripted walk (director.js). It may
    // set targetYaw / targetPitch too; the step it returns goes through the
    // same walk (collisions, doorways, switching rooms) as the keys'.
    this.steer = null;

    camera.position.set(0, EYE_HEIGHT, 1.2);
    camera.rotation.order = 'YXZ';

    dom.addEventListener('pointerdown', (e) => this.#down(e));
    window.addEventListener('pointermove', (e) => this.#move(e));
    window.addEventListener('pointerup', (e) => this.#up(e));
    dom.addEventListener('wheel', (e) => this.#wheel(e), { passive: false });
    dom.addEventListener('contextmenu', (e) => e.preventDefault());
    window.addEventListener('keydown', (e) => this.#key(e, true));
    window.addEventListener('keyup', (e) => this.#key(e, false));
    window.addEventListener('blur', () => this.keys.clear());
  }

  addYaw(rad) {
    this.targetYaw += rad;
  }

  addPitch(rad) {
    this.targetPitch += rad;
    this.#clampPitch();
  }

  /** Face north again, standing 1.2 m south of (cx, cz) (the room's centre; the origin by default). */
  reset(cx = 0, cz = 0) {
    this.targetYaw = 0;
    this.targetPitch = 0;
    this.camera.position.set(cx, EYE_HEIGHT, cz + 1.2);
  }

  #down(e) {
    if (!this.enabled) return;
    this.drag = { x: e.clientX, y: e.clientY, moved: 0, button: e.button };
    this.dom.setPointerCapture?.(e.pointerId);
  }

  #move(e) {
    if (!this.drag) return;
    const dx = e.clientX - this.drag.x;
    const dy = e.clientY - this.drag.y;
    this.drag.x = e.clientX;
    this.drag.y = e.clientY;
    this.drag.moved += Math.abs(dx) + Math.abs(dy);
    if (this.drag.moved > 4) {
      this.dom.classList.add('is-dragging');
      const s = 0.0032;
      this.targetYaw += dx * s;
      this.targetPitch += dy * s;
      this.#clampPitch();
    }
  }

  #up(e) {
    if (!this.drag) return;
    const tap = this.drag.moved <= 4 && this.drag.button === 0;
    this.drag = null;
    this.dom.classList.remove('is-dragging');
    if (tap) this.dispatchEvent(new CustomEvent('tap', { detail: { x: e.clientX, y: e.clientY } }));
  }

  #wheel(e) {
    if (!this.enabled) return;
    e.preventDefault();
    if (e.ctrlKey) return; // trackpad pinch-zoom: ignore
    this.targetYaw += e.deltaX * 0.0022;
    this.targetPitch += e.deltaY * 0.0016;
    this.#clampPitch();
  }

  #key(e, down) {
    if (e.target instanceof HTMLInputElement) return;
    const k = e.key.toLowerCase();
    if (['w', 'a', 's', 'd', 'arrowup', 'arrowdown', 'arrowleft', 'arrowright', 'shift'].includes(k)) {
      if (k.startsWith('arrow')) e.preventDefault();
      down ? this.keys.add(k) : this.keys.delete(k);
    }
  }

  #clampPitch() {
    const lim = THREE.MathUtils.degToRad(80);
    this.targetPitch = THREE.MathUtils.clamp(this.targetPitch, -lim, lim);
  }

  update(dt) {
    const k = this.keys;
    if (this.enabled) {
      const turn = 1.6 * dt;
      if (k.has('arrowleft')) this.targetYaw -= turn;
      if (k.has('arrowright')) this.targetYaw += turn;
      if (k.has('arrowup')) this.targetPitch -= turn * 0.7;
      if (k.has('arrowdown')) this.targetPitch += turn * 0.7;
      this.#clampPitch();
    }

    // Light easing: smooth, but responsive (~40 ms time constant).
    const ease = 1 - Math.exp(-dt * 24);
    this.yaw += (this.targetYaw - this.yaw) * ease;
    this.pitch += (this.targetPitch - this.pitch) * ease;
    this.camera.rotation.set(-this.pitch, -this.yaw, 0);

    // Walking (relative to yaw, on the floor plane).
    const input = new THREE.Vector3(
      (k.has('d') ? 1 : 0) - (k.has('a') ? 1 : 0),
      0,
      (k.has('s') ? 1 : 0) - (k.has('w') ? 1 : 0)
    );
    if (!this.enabled) input.set(0, 0, 0);
    if (input.lengthSq() > 0) input.normalize().applyAxisAngle(new THREE.Vector3(0, 1, 0), -this.yaw);
    const speed = k.has('shift') ? 3.2 : 1.8;
    const accel = 1 - Math.exp(-dt * 10);
    this.velocity.lerp(input.multiplyScalar(speed), accel);
    const steered = this.steer?.(dt);
    if (steered && dt > 0) this.velocity.set(steered.x / dt, 0, steered.z / dt);

    const p = this.camera.position;
    if (this.walk) {
      // The walkable world (world.js): collisions, doorways, switching rooms.
      const q = this.walk({ x: p.x, z: p.z }, { x: this.velocity.x * dt, z: this.velocity.z * dt }, dt);
      p.set(q.x, EYE_HEIGHT, q.z);
      return;
    }
    p.addScaledVector(this.velocity, dt);
    // Stay inside the room. If a wall moves in past you, glide back inside.
    const b = this.bounds;
    const cx = THREE.MathUtils.clamp(p.x, b.x0 + WALK_MARGIN, b.x1 - WALK_MARGIN);
    const cz = THREE.MathUtils.clamp(p.z, b.z0 + WALK_MARGIN, b.z1 - WALK_MARGIN);
    const glide = 1 - Math.exp(-dt * 12);
    p.x += (cx - p.x) * (Math.abs(cx - p.x) > 0.05 ? glide : 1);
    p.z += (cz - p.z) * (Math.abs(cz - p.z) > 0.05 ? glide : 1);
    p.y = EYE_HEIGHT;
  }
}
