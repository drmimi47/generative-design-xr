/**
 * The hero still: the three preset rooms, more skylights, a material
 * palette per room (a name below, or an array of per-room materials), plain
 * openings (no systems), seen from inside, through doorways into the others.
 *   const h = await import('/scripts/shots/hero.js');
 *   await h.setup(director, 'warm');           // a palette below
 *   await director.still('hero-a', { pose: h.POSES.corner, cursor: false });
 */
import saved from '/src/generate/saved-rooms.json';

// Extra skylights, per room (plan coordinates, metres; inside each ceiling).
const SKYLIGHTS = [
  [{ x0: 0.6, x1: 1.8, z0: -2.4, z1: -1.2 }, { x0: 0.6, x1: 1.8, z0: 1.2, z1: 2.4 }],
  [{ x0: 7.2, x1: 8.85, z0: 0.6, z1: 3.6 }],
  [{ x0: -2.4, x1: -1.2, z0: 4.95, z1: 7.35 }, { x0: -4.2, x1: -1.2, z0: 8.25, z1: 9.15 }],
];

// Room 0 is where you stand; 1 is through the east doorway, 2 through the south one.
export const PALETTES = {
  warm: [
    { north: 'drywall', east: 'drywall', south: 'drywall', west: 'drywall', floor: 'timber' },
    { north: 'earth', east: 'earth', south: 'earth', west: 'earth', floor: 'stone' },
    { north: 'brick', east: 'brick', south: 'brick', west: 'brick', floor: 'concrete' },
  ],
  mineral: [
    { north: 'concrete', east: 'concrete', south: 'concrete', west: 'concrete', floor: 'stone' },
    { north: 'clt', east: 'clt', south: 'clt', west: 'clt', floor: 'clt' },
    { north: 'earth', east: 'earth', south: 'earth', west: 'earth', floor: 'timber' },
  ],
  soft: [
    { north: 'drywall', east: 'drywall', south: 'drywall', west: 'earth', floor: 'bamboo', ceiling: 'clt' },
    { north: 'hempcrete', east: 'hempcrete', south: 'hempcrete', west: 'hempcrete', floor: 'timber' },
    { north: 'stone', east: 'stone', south: 'stone', west: 'stone', floor: 'concrete' },
  ],
};

export const POSES = {
  // From the north-west corner of room 0, across it to both doorways.
  corner: { position: { x: -2.05, y: 1.7, z: -2.55 }, target: { x: 1.4, y: 1.05, z: 2.6 }, fov: 72 },
  // Low, through the east doorway into room 1.
  east: { position: { x: -1.6, y: 1.25, z: 0.4 }, target: { x: 6.5, y: 1.25, z: 1.9 }, fov: 64 },
  // Through the south doorway, down the length of room 2.
  south: { position: { x: -0.4, y: 1.45, z: -2.4 }, target: { x: -2.8, y: 1.0, z: 8.5 }, fov: 66 },
  // Up into the skylights, the doorways below.
  up: { position: { x: -1.9, y: 1.2, z: -2.6 }, target: { x: 1.2, y: 2.4, z: 1.8 }, fov: 80 },
  // In room 2 (the tall one), its window wall on the left, room 0 through the doorway ahead.
  room2: { position: { x: -0.9, y: 1.65, z: 9.6 }, target: { x: -3.6, y: 1.55, z: 3.4 }, fov: 72 },
  // Back in room 0 toward its north windows, the skylights over you.
  north: { position: { x: 1.6, y: 1.5, z: 2.7 }, target: { x: -1.2, y: 1.9, z: -3.0 }, fov: 74 },
};

export async function setup(d, palette = 'warm', { sun = 'Afternoon', skylights = true } = {}) {
  const aai = window.aai;
  if (!d.started) await d.enter();
  const rooms = structuredClone(saved);
  rooms.forEach((r, i) => {
    if (skylights) r.ceiling.openings.push(...SKYLIGHTS[i].map((s) => ({ ...s, type: 'skylight' })));
    const m = (Array.isArray(palette) ? palette : PALETTES[palette] ?? [])[i];
    if (m) r.materials = { ...m };
  });
  aai.world.load(rooms);
  if (aai.openings.on) document.getElementById('gen-off').click();
  const sunBtn = [...document.querySelectorAll('#sun-times button')].find((b) => b.textContent.trim() === sun);
  sunBtn?.click();
  await d.wait(1.5);
}
