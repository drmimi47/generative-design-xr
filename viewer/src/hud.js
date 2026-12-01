
const CONNECTIONS = [
  [0, 1], [1, 2], [2, 3], [3, 4],
  [0, 5], [5, 6], [6, 7], [7, 8],
  [5, 9], [9, 10], [10, 11], [11, 12],
  [9, 13], [13, 14], [14, 15], [15, 16],
  [13, 17], [17, 18], [18, 19], [19, 20], [0, 17],
];

const GESTURE_COPY = {
  aim: { name: 'Aiming', hint: 'Pinch to select' },
  pinch: { name: 'Pinch', hint: 'Selected' },
};

const $ = (sel) => document.querySelector(sel);

export class Hud {
  constructor(link, pointer) {
    this.link = link;
    this.pointer = pointer;
    this.cam = $('#cam');
    this.ctx = this.cam.getContext('2d');
    this.el = {
      gesture: $('#gesture-name'),
      gestureHint: $('#gesture-hint'),
      meter: $('#pinch-meter > i'),
      fps: $('#vision-fps'),
      camEmpty: $('#cam-empty'),
      camEmptyTitle: $('#cam-empty-title'),
      toast: $('#toast'),
      mode: $('#mode'),
      vision: $('.vision'),
    };
    this.lastVision = '';
    this.lastGesture = '';

    link.addEventListener('frame', () => this.#drawCamera());
    link.addEventListener('hand', () => {
      if (!link.frame) this.#drawCamera();
    });
  }

  // ------------------------------------------------------------- camera
  #drawCamera() {
    const { ctx, cam, link } = this;
    const W = cam.width, H = cam.height;
    ctx.clearRect(0, 0, W, H);
    if (link.frame) {
      ctx.filter = 'grayscale(0.85) contrast(1.05) brightness(0.8)';
      ctx.drawImage(link.frame, 0, 0, W, H);
      ctx.filter = 'none';
    }
    ctx.fillStyle = 'rgba(12,12,14,0.35)';
    ctx.fillRect(0, 0, W, H);

    const h = link.state;
    // Reach region: the part of the frame mapped to the full screen.
    const region = h?.region || [0.22, 0.36, 0.78, 0.88];
    ctx.save();
    ctx.setLineDash([4, 4]);
    ctx.strokeStyle = 'rgba(255,255,255,0.35)';
    ctx.lineWidth = 1;
    ctx.strokeRect(region[0] * W, region[1] * H, (region[2] - region[0]) * W, (region[3] - region[1]) * H);
    ctx.restore();

    if (!h?.present || !h.landmarks) return;
    const p = h.landmarks.map(([x, y]) => [x * W, y * H]);
    const pinching = h.gesture === 'pinch';

    ctx.lineCap = 'round';
    ctx.lineWidth = 2;
    ctx.strokeStyle = 'rgba(255,255,255,0.7)';
    ctx.beginPath();
    for (const [a, b] of CONNECTIONS) {
      ctx.moveTo(p[a][0], p[a][1]);
      ctx.lineTo(p[b][0], p[b][1]);
    }
    ctx.stroke();

    ctx.fillStyle = '#fff';
    for (const [x, y] of p) {
      ctx.beginPath();
      ctx.arc(x, y, 2.2, 0, Math.PI * 2);
      ctx.fill();
    }
    // The palm centre drives the cursor; thumb + index tips light up as they
    // close for a pinch.
    const dot = (x, y, r, color) => {
      ctx.beginPath();
      ctx.arc(x, y, r, 0, Math.PI * 2);
      ctx.fillStyle = color;
      ctx.fill();
    };
    const [px, py] = h.palm ? [h.palm[0] * W, h.palm[1] * H] : p[9];
    ctx.beginPath();
    ctx.arc(px, py, pinching ? 9 : 13, 0, Math.PI * 2);
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 2;
    ctx.stroke();
    dot(px, py, 3, '#ffffff');
    const s = h.pinchStrength || 0;
    if (s > 0.25 || pinching) {
      const c = pinching ? '#ffffff' : `rgba(255,255,255,${(0.3 + 0.7 * s).toFixed(2)})`;
      dot(p[4][0], p[4][1], 4.5, c);
      dot(p[8][0], p[8][1], 4.5, c);
    }
  }

  // ------------------------------------------------------------- status
  update() {
    const { link, el } = this;

    // The camera panel only exists while the camera is on (key C).
    const shown = link.enabled ? '' : 'none';
    if (el.vision.style.display !== shown) el.vision.style.display = shown;

    const vision =
      !link.enabled ? 'off' :
      !link.connected ? 'offline' :
      link.camera === 'live' ? 'live' :
      link.camera === 'error' ? 'error' : 'starting';
    if (vision !== this.lastVision) {
      this.lastVision = vision;
      el.camEmpty.hidden = vision === 'live';
      el.camEmptyTitle.textContent = {
        offline: 'Vision server not running',
        starting: 'Starting camera…',
        error: link.cameraMessage || 'Camera unavailable',
        off: 'Camera off',
        live: '',
      }[vision];
      if (vision === 'offline' || vision === 'off') this.#drawCamera();
    }

    const h = link.state;
    const g = vision !== 'live' ? 'offline' : h?.present ? h.gesture : 'none';
    if (g !== this.lastGesture) {
      this.lastGesture = g;
      const copy =
        g === 'offline' ? { name: '—', hint: 'Mouse mode' } :
        g === 'none' ? { name: 'No hand', hint: 'Raise your hand' } :
        GESTURE_COPY[g] || GESTURE_COPY.aim;
      el.gesture.textContent = copy.name;
      el.gestureHint.textContent = copy.hint;
      el.gesture.dataset.gesture = g;
    }
    el.meter.style.transform = `scaleX(${h?.present ? h.pinchStrength : 0})`;
    el.fps.textContent = vision === 'live' && h ? `${Math.round(h.fps)} fps · ${Math.round(h.ms ?? 0)} ms` : '';
  }

  // ------------------------------------------------------------- prompts
  /** The current step (main.js wires onStep; the dial no longer shows it). */
  setStep(text) {
    this.step = text;
    this.onStep?.(text);
  }

  setMode(mode) {
    this.el.mode.textContent = mode === 'sketch' ? 'Sketch' : 'Feel';
    this.el.mode.dataset.mode = mode;
  }

  toast(text) {
    const t = this.el.toast;
    t.textContent = text;
    t.classList.add('is-visible');
    clearTimeout(this.toastTimer);
    this.toastTimer = setTimeout(() => t.classList.remove('is-visible'), 2200);
  }
}

