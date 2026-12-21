/**
 * The archive stills (3000 px tall, director.still): the dial, the search
 * mid-morph, the three options, the daylight map before and after a pick
 * (from above), the finished room, and an aerial of three new rooms.
 * Run in the page (dev server, ?film):
 *   const { default: stills } = await import('/scripts/shots/stills.js');
 *   await stills(window.director);
 * Files: final-deliverables/captures/still-*.png
 */

const byText = (scope, text) => {
  const el = [...document.querySelectorAll(`${scope} button`)].find((b) => b.textContent.trim() === text);
  if (!el) throw new Error(`no "${text}" button in ${scope}`);
  el.dataset.shot = text.toLowerCase();
  return `${scope} button[data-shot="${text.toLowerCase()}"]`;
};

// Inside the room, near the ceiling, looking down across the floor.
const OVERHEAD = { position: { x: 0, y: 2.75, z: 2.7 }, target: { x: 0, y: 0, z: -1.2 }, fov: 62 };

export default async function stills(d, { log = () => {} } = {}) {
  const aai = window.aai;
  const snap = async (name, opts) => {
    const r = await d.still(`still-${name}`, opts);
    log(`${name} ${r.width}x${r.height}`);
    return r;
  };
  const map = (on) => { if (!!aai.room.dayMapTarget !== on) aai.room.toggleDaylightMap(); };
  if (!d.started) await d.enter();
  await d.wait(0.6);

  // The daylight map of the blank room: nothing to see yet (0 %).
  map(true);
  await d.wait(1.0);
  await snap('daylight-before', { pose: OVERHEAD, cursor: false });
  map(false);

  // The dial on the north wall, Brighter under the cursor (its dashed promise).
  await d.walkTo(0, 1.2);
  await d.face('north', { v: 1.4, seconds: 0.6 });
  await d.aim({ wall: 'north', u: 0.5, v: 1.5 }, { seconds: 0.3 });
  await d.click();
  await d.wait(0.5);
  await d.aim({ dial: 'bright', amount: 7 }, { seconds: 0.4 });
  await d.wait(0.9);
  await snap('dial');

  // Pick it: the room morphs as the search improves.
  await d.click();
  await d.wait(0.45);
  await snap('search');

  // The three options; B under the cursor.
  await d.waitFor(() => d.where({ chip: 'C' }), 12);
  await d.aim({ chip: 'B' }, { seconds: 0.4 });
  await d.wait(1.0);
  await snap('options');
  await d.click();
  await d.wait(1.2);

  map(true);
  await d.wait(1.0);
  await snap('daylight-after', { pose: OVERHEAD, cursor: false });
  map(false);

  // Two more walls, a cold site in timber, evolving screens, evening sun.
  const shape = async (wall, cell, amount, chip) => {
    await d.face(wall, { v: 1.4, seconds: 0.6 });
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
  await shape('west', 'bright-roomy', 6, 'A');
  await shape('east', 'bright', 5, 'C');
  await d.face('north', { v: 1.3, seconds: 0.6 });
  await d.press(byText('#mat-climate', 'Cold'));
  await d.press(byText('#mat-grid', 'Timber'));
  await d.press('#mat-all');
  if (document.getElementById('gen-live').getAttribute('aria-pressed') !== 'true') await d.press('#gen-live');
  await d.press(byText('#sun-times', 'Evening'));
  await d.aim({ x: 0.5, y: 0.42 }, { seconds: 0.3 });
  await d.path([[-1.2, 0.6], [0.6, -0.6], [0.3, 1.9]]);
  await d.face('north', { v: 1.35, seconds: 0.8 });
  await d.turn(-18, 0, { seconds: 0.6 });
  await d.wait(2.2); // the last generation settles
  await snap('hero', { cursor: false });
  await snap('room-overhead', { pose: OVERHEAD, cursor: false });
  return d.pose;
}

/** Three new connected rooms, from above (run after stills(), same page). */
export async function aerial(d, { log = () => {} } = {}) {
  await d.press('#demo-rooms');
  await d.wait(2.5);
  const rooms = window.aai.world.rooms.map((r) => window.aai.world.stateOf(r)).filter(Boolean);
  let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
  for (const s of rooms) {
    x0 = Math.min(x0, s.bounds.x0); x1 = Math.max(x1, s.bounds.x1);
    z0 = Math.min(z0, s.bounds.z0); z1 = Math.max(z1, s.bounds.z1);
  }
  const cx = (x0 + x1) / 2, cz = (z0 + z1) / 2, span = Math.max(x1 - x0, z1 - z0);
  const pose = { position: { x: cx - span * 0.55, y: span * 0.85, z: cz + span * 0.95 }, target: { x: cx, y: 0.6, z: cz }, fov: 38 };
  const r = await d.still('still-world-aerial', { pose });
  log(`world-aerial ${r.width}x${r.height} rooms ${rooms.length}`);
  return pose;
}

/** Only the daylight pair: the blank room's map, Brighter 7 on the north wall, option B's map. */
export async function daylight(d, { log = () => {} } = {}) {
  const room = window.aai.room;
  const map = (on) => { if (!!room.dayMapTarget !== on) room.toggleDaylightMap(); };
  if (!d.started) await d.enter();
  await d.wait(0.6);
  map(true);
  await d.wait(1.0);
  log((await d.still('still-daylight-before', { pose: OVERHEAD, cursor: false })).file);
  map(false);
  await d.walkTo(0, 1.2);
  await d.face('north', { v: 1.4, seconds: 0.6 });
  await d.aim({ wall: 'north', u: 0.5, v: 1.5 }, { seconds: 0.3 });
  await d.click();
  await d.wait(0.4);
  await d.pick('bright', 7);
  await d.waitFor(() => d.where({ chip: 'C' }), 12);
  await d.aim({ chip: 'B' }, { seconds: 0.4 });
  await d.wait(0.5);
  await d.click();
  await d.wait(1.2);
  map(true);
  await d.wait(1.0);
  log((await d.still('still-daylight-after', { pose: OVERHEAD, cursor: false })).file);
  map(false);
}
