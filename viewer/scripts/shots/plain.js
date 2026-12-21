/**
 * The article's figures without materials or opening systems (the tool at its
 * plainest): two walls shaped, then the dial, the search and the options on
 * the east wall (stills-2.js), then the east wall approved too, so the room
 * Grasshopper builds has windows on three walls. Then the preset rooms from
 * above. Fresh page, ?film:
 *   const p = await import('/scripts/shots/plain.js'); await p.default(director);
 */
import stills2 from './stills-2.js';
import saved from '/src/generate/saved-rooms.json';

const shape = async (d, wall, cell, amount, chip) => {
  await d.face(wall, { v: 1.4, seconds: 0.5 });
  await d.aim({ wall, u: 0.5, v: 1.5 }, { seconds: 0.3 });
  await d.click();
  await d.wait(0.3);
  await d.pick(cell, amount);
  await d.waitFor(() => d.where({ chip: 'C' }), 12);
  await d.aim({ chip }, { seconds: 0.3 });
  await d.wait(0.3);
  await d.click();
  await d.wait(0.6);
};

export default async function plain(d, { log = () => {} } = {}) {
  if (!d.started) await d.enter();
  await d.wait(0.5);
  await d.walkTo(0, 1.2);
  await shape(d, 'north', 'bright', 7, 'B');
  await shape(d, 'west', 'bright-roomy', 6, 'A');
  await stills2(d, { log });
  await shape(d, 'east', 'bright', 5, 'C');
  await d.aim({ x: 0.5, y: 0.42 }, { seconds: 0.3 });
  await d.wait(1.0);
  return window.aai.design.history.map((h) => h.title);
}

/** The preset rooms from above, plain. */
export async function aerial(d, { log = () => {} } = {}) {
  const aai = window.aai;
  aai.world.load(structuredClone(saved));
  if (aai.openings.on) document.getElementById('gen-off').click();
  await d.wait(2.0);
  let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
  for (const r of aai.world.rooms) {
    const b = aai.world.stateOf(r).bounds;
    x0 = Math.min(x0, b.x0); x1 = Math.max(x1, b.x1); z0 = Math.min(z0, b.z0); z1 = Math.max(z1, b.z1);
  }
  const cx = (x0 + x1) / 2, cz = (z0 + z1) / 2, span = Math.max(x1 - x0, z1 - z0);
  const pose = { position: { x: cx - span * 0.55, y: span * 0.85, z: cz + span * 0.95 }, target: { x: cx, y: 0.6, z: cz }, fov: 38 };
  const r = await d.still('still-world-aerial', { pose, cursor: false });
  log(`world-aerial ${r.width}x${r.height}`);
}
