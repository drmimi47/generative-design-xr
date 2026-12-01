"""Signal filters for jitter-free hand cursors.

The One Euro Filter (Casiez et al., CHI 2012) is the standard choice for
interactive pointing: heavy smoothing when the hand is still (kills jitter),
light smoothing when it moves fast (kills lag).
"""

from __future__ import annotations

import math


def _alpha(cutoff: float, dt: float) -> float:
    tau = 1.0 / (2.0 * math.pi * cutoff)
    return 1.0 / (1.0 + tau / dt)


class OneEuro2D:
    """One Euro filter for a 2D point, using shared speed for both axes."""

    def __init__(self, min_cutoff: float = 1.0, beta: float = 4.0, d_cutoff: float = 1.0):
        self.min_cutoff = min_cutoff
        self.beta = beta
        self.d_cutoff = d_cutoff
        self.reset()

    def reset(self) -> None:
        self._t: float | None = None
        self._x: tuple[float, float] | None = None
        self._dx = (0.0, 0.0)

    def __call__(self, x: float, y: float, t: float) -> tuple[float, float]:
        if self._t is None or self._x is None:
            self._t, self._x, self._dx = t, (x, y), (0.0, 0.0)
            return x, y

        dt = max(t - self._t, 1e-3)
        px, py = self._x

        # Smoothed derivative (velocity in units / second).
        a_d = _alpha(self.d_cutoff, dt)
        dx = a_d * ((x - px) / dt) + (1 - a_d) * self._dx[0]
        dy = a_d * ((y - py) / dt) + (1 - a_d) * self._dx[1]
        speed = math.hypot(dx, dy)

        # Faster motion -> higher cutoff -> less lag.
        a = _alpha(self.min_cutoff + self.beta * speed, dt)
        fx = a * x + (1 - a) * px
        fy = a * y + (1 - a) * py

        self._t, self._x, self._dx = t, (fx, fy), (dx, dy)
        return fx, fy
