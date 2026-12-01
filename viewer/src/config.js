// Global configuration for the viewer. Units are metres.

export const ROOM = {
  width: 7.2,  // along X (west -> east)
  depth: 6.0,  // along Z (north -> south)
  height: 3.0, // along Y (floor -> ceiling)
};

export const EYE_HEIGHT = 1.6;

/**
 * Field of view, closer to human vision: about 120 deg across (roughly the
 * span both eyes see at once) and at least 80 deg top to bottom. A flat screen
 * stretches the edges beyond that, so the vertical view is capped at 90 deg on
 * narrow windows. Returns the camera's vertical FOV in degrees.
 */
export const VIEW = { across: 120, minUp: 80, maxUp: 90 };
export function fieldOfView(aspect) {
  const rad = Math.PI / 180;
  const v = (2 * Math.atan(Math.tan((VIEW.across / 2) * rad) / aspect)) / rad;
  return Math.min(VIEW.maxUp, Math.max(VIEW.minUp, v));
}
export const WALK_MARGIN = 0.45; // keep the camera this far from the walls

export const VISION_URL = 'ws://127.0.0.1:8765';

export const ACCENT = '#ff5a1f';
export const INK = '#1c1c1e';

// Three.js is Y-up; Rhino / Grasshopper is Z-up.
// Rhino (x, y, z) = Three (x, -z, y)
export const toRhino = (v) => [round(v.x), round(-v.z), round(v.y)];
export const round = (n, d = 3) => Math.round(n * 10 ** d) / 10 ** d;
