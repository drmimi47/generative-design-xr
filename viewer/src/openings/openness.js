/**
 * How much sky a system lets through: measured from its geometry, not
 * guessed from its genes. The system's triangles (systems.js build(), in the
 * opening's own frame) are projected onto the opening along a few directions
 * from the room out to the sky, and rasterised on a grid over the opening:
 * the share of the grid left uncovered is what gets through that way.
 *
 * Straight out counts double; four directions 40 degrees off it (left, right,
 * up, down) stand in for the rest of an overcast sky, so deep fins or a
 * waffle grid that are open head-on but block oblique light read as such.
 *
 * Returns 0 (solid) .. 1 (clear). metrics.js uses it to scale an opening's
 * daylight, direct and reflected.
 */

const NX = 40, NY = 30; // grid over the opening
const OFF = Math.tan((40 * Math.PI) / 180);
const DIRS = [[0, 0, 2], [OFF, 0, 1], [-OFF, 0, 1], [0, OFF, 1], [0, -OFF, 1]]; // [dx/dz, dy/dz, weight]

export function openness(pos, a, b) {
  if (!pos.length || a <= 0 || b <= 0) return 1;
  const cover = new Uint8Array(NX * NY);
  const sx = NX / (2 * a), sy = NY / (2 * b);
  let open = 0, wsum = 0;
  for (const [kx, ky, w] of DIRS) {
    cover.fill(0);
    for (let t = 0; t < pos.length; t += 9) {
      // Project each corner onto the plane z = 0 along the direction (x, y shift with depth).
      const p = [0, 3, 6].map((o) => [(pos[t + o] - kx * pos[t + o + 2] + a) * sx, (pos[t + o + 1] - ky * pos[t + o + 2] + b) * sy]);
      fill(cover, p[0], p[1], p[2]);
    }
    let clear = 0;
    for (let i = 0; i < cover.length; i++) clear += 1 - cover[i];
    open += w * (clear / cover.length);
    wsum += w;
  }
  return open / wsum;
}

/** Mark every grid cell whose centre lies in the triangle (grid units). */
function fill(cover, A, B, C) {
  const area = (B[0] - A[0]) * (C[1] - A[1]) - (B[1] - A[1]) * (C[0] - A[0]);
  if (Math.abs(area) < 1e-9) return; // edge-on (a fin seen side-on is drawn by its faces that aren't)
  const i0 = Math.max(0, Math.ceil(Math.min(A[0], B[0], C[0]) - 0.5)), i1 = Math.min(NX - 1, Math.floor(Math.max(A[0], B[0], C[0]) - 0.5));
  const j0 = Math.max(0, Math.ceil(Math.min(A[1], B[1], C[1]) - 0.5)), j1 = Math.min(NY - 1, Math.floor(Math.max(A[1], B[1], C[1]) - 0.5));
  const s = Math.sign(area);
  for (let j = j0; j <= j1; j++) {
    const y = j + 0.5;
    for (let i = i0; i <= i1; i++) {
      const x = i + 0.5;
      const e0 = s * ((B[0] - A[0]) * (y - A[1]) - (B[1] - A[1]) * (x - A[0]));
      const e1 = s * ((C[0] - B[0]) * (y - B[1]) - (C[1] - B[1]) * (x - B[0]));
      const e2 = s * ((A[0] - C[0]) * (y - C[1]) - (A[1] - C[1]) * (x - C[0]));
      if (e0 >= 0 && e1 >= 0 && e2 >= 0) cover[j * NX + i] = 1;
    }
  }
}
