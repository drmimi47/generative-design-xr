"""Hand-tracking server: webcam -> MediaPipe -> palm cursor + pinch -> WebSocket.

Run:
    .venv\\Scripts\\python vision\\hand_server.py            (default camera 0)
    .venv\\Scripts\\python vision\\hand_server.py --camera 1 --port 8765

Streams to every connected viewer:
    text   {"type": "hand", ...}     tracked hand state, ~camera fps
    text   {"type": "status", ...}   camera / server status
    binary JPEG bytes               small mirrored camera preview for the HUD

Receives from the viewer:
    {"type": "select", ...}         an area of interest picked in the room.
                                    Written to exchange/selection.json so that
                                    Grasshopper can pick it up.
    {"type": "openings", ...}       every committed window / doorway, written
                                    to exchange/openings.json.
    {"type": "design", ...}         the full design state (room bounds, walls,
                                    built/ghost flags) plus the history of
                                    feel-driven searches, written to
                                    exchange/design.json.
    {"type": "camera", "on": bool}  turn the webcam on / off (viewer key C).
                                    The camera is off until a viewer asks for
                                    it (or --camera-on), and goes off again
                                    when the last viewer disconnects.
"""

from __future__ import annotations

import argparse
import asyncio
import json
import os
import sys
import threading
import time
from collections import deque
from pathlib import Path

import cv2
import mediapipe as mp
from mediapipe.tasks.python import BaseOptions, vision
from websockets.asyncio.server import ServerConnection, broadcast, serve

from filters import OneEuro2D
from gestures import PinchDetector, palm_center

ROOT = Path(__file__).resolve().parent.parent
MODEL_PATH = Path(__file__).resolve().parent / "models" / "hand_landmarker.task"
EXCHANGE_DIR = ROOT / "exchange"


def log(*args) -> None:
    print("[vision]", *args, flush=True)


class FrameGrabber(threading.Thread):
    """Reads the camera continuously and keeps only the newest frame.

    Camera drivers (MSMF especially) queue several frames. If inference reads
    from that queue directly, every cursor update is a few frames old. This
    thread drains the queue so the tracker always works on the latest image.
    """

    REOPEN_AFTER = 2.0  # s without a frame -> release and reopen the camera

    def __init__(self, open_camera, cap: cv2.VideoCapture | None = None):
        super().__init__(daemon=True)
        self.open_camera = open_camera  # () -> VideoCapture | None
        self.cap = cap
        self.cond = threading.Condition()
        self.frame = None
        self.stamp = time.perf_counter()  # time of the last good frame
        self.reading_since = 0.0          # >0 while blocked inside cap.read()
        self.count = 0
        self.running = True

    def run(self) -> None:
        while self.running:
            if self.cap is None:  # (re)open; cameras can vanish (sleep, privacy, other apps)
                self.cap = self.open_camera()
                if self.cap is None:
                    time.sleep(1.0)
                    continue
            self.reading_since = time.perf_counter()
            ok, frame = self.cap.read()
            self.reading_since = 0.0
            if not ok:
                if time.perf_counter() - self.stamp > self.REOPEN_AFTER:
                    log("camera stopped sending frames - reopening")
                    self.cap.release()
                    self.cap = None
                    self.stamp = time.perf_counter()
                time.sleep(0.005)
                continue
            with self.cond:
                self.frame, self.stamp = frame, time.perf_counter()
                self.count += 1
                self.cond.notify()
        if self.cap is not None:
            self.cap.release()

    def stuck(self, limit: float = 3.0) -> bool:
        """True when the driver has been blocking inside read() for too long."""
        return self.reading_since > 0 and time.perf_counter() - self.reading_since > limit

    def latest(self, after: int, timeout: float = 0.5):
        """Block until a frame newer than `after` exists; return (n, t, frame)."""
        with self.cond:
            self.cond.wait_for(lambda: self.count > after or not self.running, timeout)
            return self.count, self.stamp, self.frame


class HandTracker(threading.Thread):
    """Camera capture + inference on a background thread."""

    def __init__(self, args: argparse.Namespace, notify):
        super().__init__(daemon=True)
        self.args = args
        self.notify = notify  # thread-safe callback: new data available
        self.lock = threading.Lock()
        self.stop_flag = threading.Event()
        self.wanted = threading.Event()  # a viewer wants the camera (key C)
        if args.camera_on:
            self.wanted.set()

        self.seq = 0
        self.state: dict = {"type": "hand", "present": False}
        self.jpeg: bytes | None = None
        self.status: dict = {"type": "status", "camera": "starting" if self.wanted.is_set() else "off"}

        self.pinch = PinchDetector()
        self.filter = OneEuro2D(min_cutoff=args.min_cutoff, beta=args.beta)
        self.history: deque[tuple[float, float, float]] = deque(maxlen=30)
        self.clicks = 0
        self.was_pinching = False
        self.lock_pos: tuple[float, float] | None = None
        self.pinch_started = 0.0
        self.frame_aspect = 4 / 3
        self.last_seen = 0.0
        self.fps = 0.0
        self.last_preview = 0.0

    # ----------------------------------------------------------------- utils
    def _set_status(self, **kw) -> None:
        with self.lock:
            self.status = {"type": "status", **kw}
            self.seq += 1
        self.notify()

    def snapshot(self):
        with self.lock:
            jpeg, self.jpeg = self.jpeg, None
            return self.seq, self.state, jpeg, self.status

    def _map_cursor(self, x: float, y: float) -> tuple[float, float]:
        """Map the comfortable reach region of the camera frame to [0, 1]^2."""
        x0, y0, x1, y1 = self.args.region
        u = (x - x0) / (x1 - x0)
        v = (y - y0) / (y1 - y0)
        return min(1.0, max(0.0, u)), min(1.0, max(0.0, v))

    def _history_at(self, t: float) -> tuple[float, float] | None:
        for ht, hx, hy in reversed(self.history):
            if ht <= t:
                return hx, hy
        return (self.history[0][1], self.history[0][2]) if self.history else None

    # ------------------------------------------------------------- main loop
    def _open_camera(self):
        """Open the camera with our settings; None if it is unavailable."""
        a = self.args
        backends = {"msmf": cv2.CAP_MSMF, "dshow": cv2.CAP_DSHOW, "any": cv2.CAP_ANY}
        backend = backends[a.backend] if sys.platform == "win32" else cv2.CAP_ANY
        cap = cv2.VideoCapture(a.camera, backend)
        cap.set(cv2.CAP_PROP_FRAME_WIDTH, a.width)
        cap.set(cv2.CAP_PROP_FRAME_HEIGHT, a.height)
        cap.set(cv2.CAP_PROP_FPS, 30)
        cap.set(cv2.CAP_PROP_BUFFERSIZE, 1)
        if not cap.isOpened():
            cap.release()
            return None
        w = int(cap.get(cv2.CAP_PROP_FRAME_WIDTH))
        h = int(cap.get(cv2.CAP_PROP_FRAME_HEIGHT))
        self.frame_aspect = w / h if h else 4 / 3
        self.size = (w, h)
        log(f"camera {a.camera} open at {w}x{h}")
        return cap

    def set_wanted(self, on: bool) -> None:
        if on == self.wanted.is_set():
            return
        if on:
            self.wanted.set()
        else:
            self.wanted.clear()
        log("camera requested" if on else "camera off requested")

    def _idle(self) -> bool:
        """Wait (camera closed) until it is wanted. False when stopping."""
        while not self.wanted.wait(0.25):
            if self.stop_flag.is_set():
                return False
        return not self.stop_flag.is_set()

    def run(self) -> None:
        """Open the webcam only while a viewer wants it; release it otherwise."""
        while not self.stop_flag.is_set():
            if not self.wanted.is_set():
                with self.lock:
                    self.state = {"type": "hand", "present": False}
                self._set_status(camera="off", message="Camera off")
                if not self._idle():
                    return
            self._set_status(camera="starting")
            self._session()
            # A failed open: don't retry in a loop, wait for the next request.
            if self.status.get("camera") == "error":
                while self.wanted.is_set() and not self.stop_flag.is_set():
                    time.sleep(0.25)

    def _session(self) -> None:
        a = self.args
        self.size = (a.width, a.height)
        cap = self._open_camera()
        if cap is None:
            log(f"could not open camera {a.camera}")
            self._set_status(camera="error", message=f"Could not open camera {a.camera}")
            return

        options = vision.HandLandmarkerOptions(
            base_options=BaseOptions(model_asset_path=str(MODEL_PATH)),
            running_mode=vision.RunningMode.VIDEO,
            num_hands=1,
            min_hand_detection_confidence=0.5,
            min_hand_presence_confidence=0.4,
            min_tracking_confidence=0.4,
        )
        landmarker = vision.HandLandmarker.create_from_options(options)
        self._set_status(camera="live", width=self.size[0], height=self.size[1])

        grabber = FrameGrabber(self._open_camera, cap)
        grabber.start()
        t0 = time.perf_counter()
        last_ts = -1
        last_n = 0
        live = True
        frame_times: deque[float] = deque(maxlen=30)
        try:
            while not self.stop_flag.is_set() and self.wanted.is_set():
                n, captured, frame = grabber.latest(last_n)
                if frame is None or n == last_n:
                    # Watchdog: no new frame. Tell the viewer, and if the driver
                    # is wedged inside read(), abandon that thread and start over.
                    if live and time.perf_counter() - grabber.stamp > 1.5:
                        live = False
                        log("no camera frames - waiting for the camera to come back")
                        self._set_status(camera="starting", message="Reconnecting camera...")
                    if grabber.stuck(4.0):
                        log("camera read is hung - restarting capture")
                        grabber.running = False  # daemon thread; leave it behind
                        grabber = FrameGrabber(self._open_camera)
                        grabber.start()
                        last_n = 0
                    continue
                if not live:
                    live = True
                    log("camera frames flowing again")
                    self._set_status(camera="live", width=self.size[0], height=self.size[1])
                last_n = n
                now = captured
                frame_times.append(now)
                if len(frame_times) > 1:
                    self.fps = (len(frame_times) - 1) / (frame_times[-1] - frame_times[0])

                frame = cv2.flip(frame, 1)  # selfie view: move right -> cursor right
                rgb = cv2.cvtColor(frame, cv2.COLOR_BGR2RGB)
                image = mp.Image(image_format=mp.ImageFormat.SRGB, data=rgb)
                ts = max(int((now - t0) * 1000), last_ts + 1)
                last_ts = ts
                result = landmarker.detect_for_video(image, ts)
                state = self._process(result, now)
                state["ms"] = round((time.perf_counter() - captured) * 1000, 1)  # capture -> ready

                jpeg = None
                if a.preview_fps > 0 and now - self.last_preview >= 1.0 / a.preview_fps:
                    self.last_preview = now
                    pw = a.preview_width
                    small = cv2.resize(frame, (pw, int(pw * frame.shape[0] / frame.shape[1])))
                    ok_j, buf = cv2.imencode(".jpg", small, [cv2.IMWRITE_JPEG_QUALITY, 70])
                    if ok_j:
                        jpeg = buf.tobytes()

                with self.lock:
                    self.state = state
                    if jpeg is not None:
                        self.jpeg = jpeg
                    self.seq += 1
                self.notify()
        finally:
            grabber.running = False
            grabber.join(timeout=1.0)  # the grabber releases its own capture
            landmarker.close()
            log("camera released")

    def _process(self, result, now: float) -> dict:
        if not result.hand_landmarks:
            if now - self.last_seen > 0.35:
                self.filter.reset()
                self.pinch.reset()
                self.history.clear()
                self.lock_pos = None
                self.was_pinching = False
            return {"type": "hand", "present": False, "clicks": self.clicks, "fps": round(self.fps, 1)}

        self.last_seen = now
        lm = result.hand_landmarks[0]
        world = [(p.x, p.y, p.z) for p in result.hand_world_landmarks[0]]
        handed = result.handedness[0][0].category_name if result.handedness else "?"

        g = self.pinch.update(world, lm, self.frame_aspect)

        # Cursor: palm centre (stable, unaffected by pinching), filtered.
        px, py = palm_center(lm)
        raw = self._map_cursor(px, py)
        cx, cy = self.filter(raw[0], raw[1], now)
        self.history.append((now, cx, cy))

        # Press lock: when a pinch registers, the click lands where the cursor
        # was ~100 ms earlier (before the fingers started closing), and the
        # cursor holds there while the pinch is pressed. Holding the pinch past
        # 0.35 s releases it so the cursor can drag. Nothing locks while you
        # are just hovering, so the cursor never sticks.
        pinching = g["pinching"]
        if pinching and not self.was_pinching:
            self.clicks += 1
            self.pinch_started = now
            self.lock_pos = self._history_at(now - 0.10) or (cx, cy)
        elif not pinching or now - self.pinch_started > 0.35:
            self.lock_pos = None
        self.was_pinching = pinching

        out = self.lock_pos or (cx, cy)
        return {
            "type": "hand",
            "present": True,
            "handedness": handed,
            "gesture": "pinch" if pinching else "aim",
            "cursor": [round(out[0], 4), round(out[1], 4)],
            "locked": self.lock_pos is not None,
            "pinch": pinching,
            "pinchStrength": round(g["strength"], 3),
            "pinchRatio": round(g["ratio"], 3),
            "palm": [round(px, 4), round(py, 4)],
            "clicks": self.clicks,
            "landmarks": [[round(p.x, 4), round(p.y, 4)] for p in lm],
            "region": list(self.args.region),
            "fps": round(self.fps, 1),
        }


# --------------------------------------------------------------- networking
def write_exchange(name: str, msg: dict) -> Path:
    """Atomically write a viewer message to exchange/<name> for Grasshopper."""
    EXCHANGE_DIR.mkdir(exist_ok=True)
    payload = {k: v for k, v in msg.items() if k != "type"}
    payload["timestamp"] = time.strftime("%Y-%m-%dT%H:%M:%S")
    target = EXCHANGE_DIR / name
    tmp = target.with_suffix(".json.tmp")
    tmp.write_text(json.dumps(payload, indent=2))
    # On Windows the replace fails while Grasshopper is reading the file;
    # those reads take milliseconds, so retry briefly before giving up.
    for attempt in range(8):
        try:
            os.replace(tmp, target)
            break
        except PermissionError:
            if attempt == 7:
                raise
            time.sleep(0.025)
    return target


def write_selection(msg: dict) -> None:
    target = write_exchange("selection.json", msg)
    log(f"selection -> {msg.get('surface')} uv={msg.get('uv')} written to {target.name}")


def write_openings(msg: dict) -> None:
    target = write_exchange("openings.json", msg)
    items = msg.get("openings") or []
    latest = f" (latest: {items[-1]['type']} {items[-1]['width']} x {items[-1]['height']} m on {items[-1]['surface']})" if items else ""
    log(f"openings -> {len(items)} written to {target.name}{latest}")


def write_design(msg: dict) -> None:
    target = write_exchange("design.json", msg)
    history = msg.get("history") or []
    latest = f" (latest: {history[-1].get('title')} on {history[-1].get('target') or history[-1].get('wall')})" if history else ""
    log(f"design -> {len(history)} approved step(s) written to {target.name}{latest}")


async def main(args: argparse.Namespace) -> None:
    loop = asyncio.get_running_loop()
    new_data = asyncio.Event()
    tracker = HandTracker(args, lambda: loop.call_soon_threadsafe(new_data.set))

    async def handler(ws: ServerConnection) -> None:
        log(f"viewer connected ({len(server.connections)} total)")
        _, _, _, status = tracker.snapshot()
        await ws.send(json.dumps({"type": "hello", "server": "aai-vision", "version": "0.1"}))
        await ws.send(json.dumps(status))
        try:
            async for raw in ws:
                if isinstance(raw, bytes):
                    continue
                try:
                    msg = json.loads(raw)
                except json.JSONDecodeError:
                    continue
                if msg.get("type") == "select":
                    write_selection(msg)
                elif msg.get("type") == "openings":
                    write_openings(msg)
                elif msg.get("type") == "design":
                    write_design(msg)
                elif msg.get("type") == "camera":
                    tracker.set_wanted(bool(msg.get("on")))
        finally:
            log("viewer disconnected")
            # Nobody left to point: release the webcam.
            if not any(c is not ws for c in server.connections):
                tracker.set_wanted(False)

    async with serve(handler, args.host, args.port, max_size=2**20) as server:
        log(f"websocket on ws://{args.host}:{args.port}")
        tracker.start()
        last_seq, last_status = -1, None
        try:
            while True:
                await new_data.wait()
                new_data.clear()
                seq, state, jpeg, status = tracker.snapshot()
                if seq == last_seq or not server.connections:
                    continue
                last_seq = seq
                if status is not last_status:
                    broadcast(server.connections, json.dumps(status))
                    last_status = status
                broadcast(server.connections, json.dumps(state, separators=(",", ":")))
                if jpeg:
                    broadcast(server.connections, jpeg)
        finally:
            tracker.stop_flag.set()


def parse_args() -> argparse.Namespace:
    p = argparse.ArgumentParser(description="AAI hand-tracking server")
    p.add_argument("--camera", type=int, default=0, help="camera index (default 0)")
    p.add_argument("--backend", choices=["msmf", "dshow", "any"], default="msmf",
                   help="Windows camera backend (msmf is usually 30fps; try dshow if the camera fails)")
    p.add_argument("--host", default="127.0.0.1")
    p.add_argument("--port", type=int, default=8765)
    p.add_argument("--width", type=int, default=640)
    p.add_argument("--height", type=int, default=480)
    p.add_argument("--preview-fps", type=float, default=15, help="0 disables the HUD preview")
    p.add_argument("--preview-width", type=int, default=320)
    p.add_argument("--camera-on", action="store_true",
                   help="open the webcam at start instead of waiting for a viewer to ask (key C)")
    p.add_argument("--min-cutoff", type=float, default=1.5, help="One Euro: lower = smoother at rest")
    p.add_argument("--beta", type=float, default=12.0, help="One Euro: higher = less lag when moving")
    p.add_argument(
        "--region", type=float, nargs=4, default=[0.22, 0.36, 0.78, 0.88],  # low, so your hand stays below your face
        metavar=("X0", "Y0", "X1", "Y1"),
        help="part of the camera frame mapped to the full screen (normalised)",
    )
    return p.parse_args()


if __name__ == "__main__":
    if not MODEL_PATH.exists():
        sys.exit(f"Missing model: {MODEL_PATH}\nRun setup (see README) to download hand_landmarker.task")
    try:
        asyncio.run(main(parse_args()))
    except KeyboardInterrupt:
        log("stopped")
