import * as THREE from 'three';

/**
 * The bottom of the view as one curved console: the trays either side of the
 * dial are angled in toward you (like panels wrapped round a headset view),
 * and as you turn they swing with the dial. The dial's group (dial and chips)
 * lags behind the head like a gimbal (feelPanel.js `tilt`: x = pitch, y =
 * yaw, radians); each tray turns by the same angles at the same moment,
 * hinged at its outer edge, seen through the room camera's own perspective
 * (the .hud's `perspective` is the camera's focal length in CSS px, from the
 * screen centre), so the DOM trays and the 3D dial move together.
 *
 * Hinged, not swung about the dial's centre: the trays sit ~600 px out from
 * it, so turning about that pivot slid them sideways (off the screen in a
 * quick turn). Hinged, the outer edge stays at the screen margin and only
 * the inner edge moves, toward you or away.
 *
 * Three.js (y up) to CSS (y down): rotateX flips sign, rotateY doesn't.
 * Writes styles only when they change, so it costs nothing while you're still.
 */

// How far round the trays turn to face you at rest: this share of the angle
// that would face the eye squarely (1 is a full wrap, far too steep at the
// screen's edges with the room's wide lens).
const CURVE = 0.16;
const MARGIN = 20; // style.css .tray: left / right

export class TraySway {
  constructor(camera, hud, trays) {
    this.camera = camera;
    this.hud = hud;
    this.trays = trays.map((el) => ({ el, left: el.classList.contains('tray-l'), w: el.offsetWidth, t: '' }));
    this.perspective = '';
    // Tray widths (for where the curve is measured from), without reading
    // layout every frame.
    this.ro = new ResizeObserver((entries) => {
      for (const e of entries) {
        const t = this.trays.find((x) => x.el === e.target);
        if (t) t.w = e.target.offsetWidth;
      }
    });
    for (const t of this.trays) this.ro.observe(t.el);
  }

  update(tilt) {
    const W = window.innerWidth, H = window.innerHeight;
    const f = H / 2 / Math.tan(THREE.MathUtils.degToRad(this.camera.fov) / 2);
    const p = `${Math.round(f)}px`;
    if (p !== this.perspective) this.hud.style.perspective = this.perspective = p;

    const tx = Math.abs(tilt.x) < 2e-4 ? 0 : tilt.x;
    const ty = Math.abs(tilt.y) < 2e-4 ? 0 : tilt.y;
    for (const t of this.trays) {
      if (!t.w) continue; // hidden (key M)
      const cx = t.left ? MARGIN + t.w / 2 : W - MARGIN - t.w / 2;
      const curve = CURVE * Math.atan((W / 2 - cx) / f); // left tray turns right, toward you
      const s = `${tx ? `rotateX(${(-tx).toFixed(4)}rad) ` : ''}rotateY(${(curve + ty).toFixed(4)}rad)`;
      if (s !== t.t) t.el.style.transform = t.t = s;
    }
  }
}
