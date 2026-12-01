"""Hand interaction model: palm-anchored cursor + pinch to select.

Why this model (it is the one Meta Quest and Apple Vision Pro hand input use):

* The cursor follows the PALM CENTRE, not a fingertip. Palm landmarks are the
  most stable points MediaPipe tracks, they stay visible when the palm faces
  the camera (its best-detected pose), and they barely move when you pinch, so
  a pinch can't knock the cursor off target.
* A PINCH (thumb tip to index tip) is the only gesture. It is measured on the
  metric 3D *world* landmarks, normalised by palm size, so it works the same at
  any distance and hand size. Hysteresis + a short frame debounce stop flicker
  and accidental clicks.
"""

from __future__ import annotations

import math
from dataclasses import dataclass

# MediaPipe hand landmark indices
WRIST = 0
THUMB_TIP = 4
INDEX_MCP, INDEX_TIP = 5, 8
MIDDLE_MCP = 9
RING_MCP = 13
PINKY_MCP = 17

# Wrist + the four knuckles: a rigid set that defines the palm.
PALM = (WRIST, INDEX_MCP, MIDDLE_MCP, RING_MCP, PINKY_MCP)

Vec3 = tuple[float, float, float]


def _dist(a: Vec3, b: Vec3) -> float:
    return math.sqrt((a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2 + (a[2] - b[2]) ** 2)


def palm_center(points) -> tuple[float, float]:
    """Mean (x, y) of the palm landmarks (image-normalised coordinates)."""
    xs = [points[i].x for i in PALM]
    ys = [points[i].y for i in PALM]
    return sum(xs) / len(PALM), sum(ys) / len(PALM)


@dataclass
class PinchConfig:
    # Thumb-index gap divided by palm size (wrist -> middle knuckle).
    close: float = 0.42     # below = pinching
    release: float = 0.60   # above = released (the gap between is hysteresis)
    deep: float = 0.28      # unmistakable pinch: register on the very first frame
    confirm_frames: int = 2  # otherwise: frames needed to press / release


class PinchDetector:
    """Forgiving but stable pinch detection.

    Two estimates of the thumb-index gap are combined and the *smaller* one is
    used, because each fails differently:
      * 3D world landmarks handle any hand orientation, but monocular depth is
        noisy, so touching fingertips often read as slightly apart.
      * 2D image landmarks are crisp when the palm faces the camera (the pose
        this app asks for), but foreshortening can hide a gap.
    A deep pinch registers instantly (quick taps still count at low camera
    frame rates); a borderline one needs two frames. Release needs two frames
    too, so a one-frame wobble mid-pinch can't cause a double click.
    """

    def __init__(self, cfg: PinchConfig | None = None):
        self.cfg = cfg or PinchConfig()
        self.reset()

    def reset(self) -> None:
        self.pinching = False
        self._pending = 0

    def update(self, world: list[Vec3], image=None, aspect: float = 4 / 3) -> dict:
        cfg = self.cfg
        palm3 = max(_dist(world[MIDDLE_MCP], world[WRIST]), 1e-4)
        ratio = _dist(world[THUMB_TIP], world[INDEX_TIP]) / palm3

        if image is not None:
            def d2(a, b):  # image distance with x scaled to square pixels
                return math.hypot((image[a].x - image[b].x) * aspect, image[a].y - image[b].y)
            palm2 = max(d2(MIDDLE_MCP, WRIST), 1e-4)
            r2 = d2(THUMB_TIP, INDEX_TIP) / palm2
            # 2D may lower the estimate, but by at most 40%: if 3D clearly says
            # the fingers are apart, a 2D overlap alone can't fake a pinch.
            ratio = min(ratio, max(r2, ratio * 0.6))

        if not self.pinching:
            if ratio < cfg.deep:
                self.pinching, self._pending = True, 0
            else:
                self._pending = self._pending + 1 if ratio < cfg.close else 0
                if self._pending >= cfg.confirm_frames:
                    self.pinching, self._pending = True, 0
        else:
            self._pending = self._pending + 1 if ratio > cfg.release else 0
            if self._pending >= cfg.confirm_frames:
                self.pinching, self._pending = False, 0

        # 0 = fingers apart ... 1 = at the pinch threshold (drives UI feedback)
        strength = max(0.0, min(1.0, (1.0 - ratio) / (1.0 - cfg.close)))
        return {"pinching": self.pinching, "ratio": ratio, "strength": strength}
