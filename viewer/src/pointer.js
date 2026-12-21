/**
 * Unified pointer: merges the hand-tracking cursor and the mouse into one
 * stream. "Last input wins" — touch the mouse and it takes over; raise a
 * hand and the hand takes over again.
 *
 * state:
 *   source   'hand' | 'mouse' | 'none'
 *   x, y     normalised screen position [0..1] (render-rate smoothed)
 *   mode     'aim'    -> hand visible: palm drives the cursor, laser on
 *            'press'  -> pinching (select)
 *            'hover'  -> mouse
 *            'idle'   -> nothing to show
 *   handX    horizontal hand position, used to place the laser origin
 * select: poll takeSelect() once per frame
 */
const HAND_GRACE_MS = 300; // ride out brief tracking dropouts

export class PointerInput extends EventTarget {
  constructor(link, look, dom) {
    super();
    this.link = link;
    this.dom = dom;
    this.source = 'none';
    this.x = 0.5;
    this.y = 0.5;
    this.tx = 0.5;
    this.ty = 0.5;
    this.mode = 'idle';
    this.gesture = null;
    this.pinchStrength = 0;
    this.handX = 0.5;
    this.lastMouseAt = 0;
    this.lastClicks = null;
    this.mouseInside = false;
    // Driven by a script (director.js) as a mouse: it sets mx / my and keeps
    // lastMouseAt fresh; `pressing` shows the press the way a pinch does.
    this.scripted = false;
    this.pressing = false;

    // Track the mouse across the whole window (the canvas is full-screen), so
    // the screen edges and corners work even under the passive HUD panels.
    // `overUI` marks interactive controls, where edge-pan must not kick in.
    this.overUI = false;
    window.addEventListener('pointermove', (e) => {
      if (e.pointerType === 'mouse' || e.pointerType === 'pen' || e.pointerType === 'touch') {
        const r = dom.getBoundingClientRect();
        this.mx = (e.clientX - r.left) / r.width;
        this.my = (e.clientY - r.top) / r.height;
        this.lastMouseAt = performance.now();
        this.mouseInside = true;
        this.overUI = !!(e.target instanceof Element && e.target.closest('button, #intro, .tray'));
      }
    });
    document.documentElement.addEventListener('mouseleave', () => (this.mouseInside = false));
    window.addEventListener('blur', () => (this.mouseInside = false));

    look.addEventListener('tap', (e) => {
      const r = dom.getBoundingClientRect();
      this.mx = (e.detail.x - r.left) / r.width;
      this.my = (e.detail.y - r.top) / r.height;
      this.lastMouseAt = performance.now();
      this.source = 'mouse';
      this.x = this.tx = this.mx;
      this.y = this.ty = this.my;
      this.pendingSelect = true;
    });

    link.addEventListener('hand', (e) => this.#onHand(e.detail));
  }

  /**
   * True once per select request. Called by the render loop *after* the laser
   * has raycast at the snapped click position, so the selection lands exactly
   * where the press happened (not where the smoothed cursor had got to).
   */
  takeSelect() {
    const p = this.pendingSelect;
    this.pendingSelect = false;
    return p;
  }

  #onHand(h) {
    // Edge-detect pinches via the server's monotonic click counter.
    if (this.lastClicks === null) this.lastClicks = h.clicks;
    const clicked = h.clicks > this.lastClicks;
    this.lastClicks = h.clicks;

    // Missing frames are common (fast motion, fingers occluding each other).
    // Keep the last state through short gaps instead of dropping the hand.
    if (!h.present) return;

    this.lastPresentAt = performance.now();
    this.gesture = h.gesture;
    this.pinchStrength = h.pinchStrength;
    this.tx = h.cursor[0];
    this.ty = h.cursor[1];
    if (h.palm) this.handX = h.palm[0];

    // Any visible hand aims. The mouse wins only while it is being moved; a
    // pinch always hands control back to the hand.
    const mouseRecent = this.lastPresentAt - this.lastMouseAt < 1500;
    if (!mouseRecent || h.gesture === 'pinch') {
      if (this.source !== 'hand') {
        this.x = this.tx;
        this.y = this.ty;
      }
      this.source = 'hand';
    }
    if (clicked && this.source === 'hand') {
      // The server sends the press position (where the cursor was just before
      // the fingers closed): jump straight there for the click.
      this.x = this.tx;
      this.y = this.ty;
      this.pendingSelect = true;
    }
  }

  update(dt) {
    const now = performance.now();
    const handFresh = this.link.live && now - (this.lastPresentAt || 0) < HAND_GRACE_MS;
    if (!handFresh) {
      this.gesture = null;
      this.pinchStrength = 0;
    }
    const mouseMoving = now - this.lastMouseAt < 1500 && this.mouseInside && this.mx !== undefined;

    if (mouseMoving) {
      if (this.source !== 'mouse' && !(handFresh && this.gesture === 'pinch')) this.source = 'mouse';
    } else if (this.source === 'hand' && !handFresh) {
      // Hand gone: hide the pointer. Never fall back to a mouse that is just
      // resting over the window — that made the reticle "stick" to a wall.
      this.source = 'none';
    }

    if (this.source === 'mouse') {
      this.tx = this.mx;
      this.ty = this.my;
      this.x = this.tx;
      this.y = this.ty;
      this.mode = this.scripted && this.pressing ? 'press' : 'hover';
    } else if (this.source === 'hand') {
      // Camera runs at ~30 Hz; interpolate to the display rate.
      const k = 1 - Math.exp(-dt * 45);
      this.x += (this.tx - this.x) * k;
      this.y += (this.ty - this.y) * k;
      this.mode = this.gesture === 'pinch' ? 'press' : 'aim';
    } else {
      this.mode = 'idle';
    }
  }
}
