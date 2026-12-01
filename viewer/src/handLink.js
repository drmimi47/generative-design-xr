/**
 * WebSocket client for the Python vision server (vision/hand_server.py).
 * Reconnects automatically, so the server can be started before or after
 * the viewer.
 *
 * Events: 'connection' | 'status' | 'hand' | 'frame' | 'enabled'
 *
 * The camera is off until asked for (setEnabled, key C). The server is told
 * on every (re)connect, so it only opens the webcam while someone wants it;
 * while off, hand and frame messages are ignored here too (older servers
 * keep streaming), so nobody in front of the webcam can pinch by accident.
 */
export class HandLink extends EventTarget {
  constructor(url) {
    super();
    this.url = url;
    this.connected = false;
    this.enabled = false; // camera wanted (key C)
    this.camera = 'offline'; // offline | starting | live | error | off
    this.cameraMessage = '';
    this.state = null;
    this.frame = null; // ImageBitmap of the latest camera preview
    this.lastHandAt = 0;
    this.retry = 800;
    this.#connect();
  }

  #connect() {
    let ws;
    try {
      ws = new WebSocket(this.url);
    } catch {
      return this.#schedule();
    }
    ws.binaryType = 'blob';
    this.ws = ws;

    ws.onopen = () => {
      this.connected = true;
      this.retry = 800;
      this.send({ type: 'camera', on: this.enabled });
      this.#emit('connection');
    };
    ws.onclose = () => {
      const was = this.connected;
      this.connected = false;
      this.camera = 'offline';
      this.state = null;
      if (was) this.#emit('connection');
      this.#schedule();
    };
    ws.onerror = () => {}; // onclose handles retry
    ws.onmessage = (e) => {
      if (e.data instanceof Blob) {
        if (!this.enabled) return;
        createImageBitmap(e.data).then((bmp) => {
          this.frame?.close?.();
          this.frame = bmp;
          this.#emit('frame');
        }, () => {});
        return;
      }
      let msg;
      try {
        msg = JSON.parse(e.data);
      } catch {
        return;
      }
      if (msg.type === 'hand') {
        if (!this.enabled) return;
        this.state = msg;
        this.lastHandAt = performance.now();
        this.#emit('hand', msg);
      } else if (msg.type === 'status') {
        this.camera = msg.camera;
        this.cameraMessage = msg.message || '';
        this.#emit('status', msg);
      }
    };
  }

  #schedule() {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.#connect(), this.retry);
    this.retry = Math.min(this.retry * 1.5, 4000);
  }

  #emit(type, detail) {
    this.dispatchEvent(new CustomEvent(type, { detail }));
  }

  get live() {
    return this.enabled && this.connected && this.camera === 'live';
  }

  /** Turn the camera (hand tracking + preview) on or off. */
  setEnabled(on) {
    this.enabled = on;
    this.send({ type: 'camera', on });
    if (!on) {
      this.state = null;
      this.frame?.close?.();
      this.frame = null;
      this.#emit('hand', { type: 'hand', present: false });
    }
    this.#emit('enabled');
  }

  send(obj) {
    if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(obj));
  }
}
