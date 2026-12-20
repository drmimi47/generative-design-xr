import * as THREE from 'three';

/**
 * The trays either side of the dial sway with it. The dial lags behind the
 * head like a gimbal as you turn (feelPanel.js `tilt`: x = pitch, y = yaw,
 * radians); each tray tilts about its own centre by the same angles, seen
 * through the room camera's own perspective (the .hud's `perspective` is the
 * camera's focal length in CSS px, from the screen centre), so the trays and
 * the dial read as parts of one instrument.
 *
 * Three.js (y up) to CSS (y down): rotateX flips sign, rotateY doesn't.
 * Writes styles only when they change, so it costs nothing while you're still.
 */
export class TraySway {
  constructor(camera, hud, trays) {
    this.camera = camera;
    this.hud = hud;
    this.trays = trays;
    this.transform = '';
    this.perspective = '';
  }

  update(tilt) {
    const focal = window.innerHeight / 2 / Math.tan(THREE.MathUtils.degToRad(this.camera.fov) / 2);
    const p = `${Math.round(focal)}px`;
    if (p !== this.perspective) this.hud.style.perspective = this.perspective = p;

    const x = Math.abs(tilt.x) < 2e-4 ? 0 : tilt.x;
    const y = Math.abs(tilt.y) < 2e-4 ? 0 : tilt.y;
    const t = x || y ? `rotateX(${(-x).toFixed(4)}rad) rotateY(${y.toFixed(4)}rad)` : '';
    if (t === this.transform) return;
    this.transform = t;
    for (const el of this.trays) el.style.transform = t;
  }
}
