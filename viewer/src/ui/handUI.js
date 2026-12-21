/**
 * The hand reaches the trays. The laser only hits 3D things (the room, the
 * dial and its chips), so the two DOM trays were mouse-only; with the camera
 * on, they were out of reach. This bridges them:
 *
 *   over a tray    the laser into the room stands down and a ring the same
 *                  as the reticle follows the hand instead (so a pinch over
 *                  a tray never also selects the wall behind it)
 *   over a button  it lights as it does under the mouse (.is-hand-hover,
 *                  plus pointerenter / pointerleave, so the trays' hover
 *                  captions and previews work as they do for the mouse)
 *   pinch          presses it
 *
 * The mouse needs none of this: it has the page's own hover and click. A
 * scripted pointer (director.js) does: it can't move the real cursor, so it
 * is shown and handled exactly as the hand is.
 */
const TARGETS = '.tray button:not(:disabled), .tray .strip > span';

export class HandUI {
  constructor(pointer) {
    this.pointer = pointer;
    this.tray = null; // the tray under the hand
    this.target = null; // the button (or strip dot) under the hand
    this.ring = document.createElement('div');
    this.ring.className = 'hand-ring';
    this.ring.setAttribute('aria-hidden', 'true');
    document.querySelector('.hud').appendChild(this.ring);
  }

  /** Every frame, after the pointer has moved. True while the hand is over a tray. */
  update(started) {
    const p = this.pointer;
    let tray = null, target = null;
    const driven = p.source === 'hand' || (p.scripted && p.source === 'mouse');
    if (started && driven && p.mode !== 'idle') {
      const x = p.x * window.innerWidth, y = p.y * window.innerHeight;
      const el = document.elementFromPoint(x, y);
      tray = el?.closest('.tray') ?? null;
      target = tray ? el.closest(TARGETS) : null;
      if (tray) this.ring.style.transform = `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px)`;
      this.ring.classList.toggle('is-press', p.mode === 'press');
    }
    if (target !== this.target) {
      if (this.target) {
        this.target.classList.remove('is-hand-hover');
        this.target.dispatchEvent(new PointerEvent('pointerleave'));
      }
      if (target) {
        target.classList.add('is-hand-hover');
        target.dispatchEvent(new PointerEvent('pointerenter'));
      }
      this.target = target;
    }
    if (tray !== this.tray) {
      this.tray = tray;
      this.ring.classList.toggle('is-visible', !!tray);
    }
    if (driven) p.overUI = !!tray; // (the mouse sets its own, from its events)
    return !!tray;
  }

  /** A pinch: over a tray, it is the tray's (pressing the button, if any). True if the tray took it. */
  press() {
    if (!this.tray) return false;
    if (this.target?.tagName === 'BUTTON') this.target.click();
    return true;
  }
}
