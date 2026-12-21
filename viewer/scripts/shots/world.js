/**
 * Grow a plan the way a person does: shape the ceiling of the room you are
 * in with one pick on the dial (skylights, a higher or lower ceiling), then
 * walk out through an unbuilt wall into the next room, in rows (a serpentine
 * of `cols` x `rows`). Each room is kept because something in it was shaped.
 * Then an aerial of the whole world. Fresh page, ?film:
 *   const w = await import('/scripts/shots/world.js'); await w.default(director, { cols: 6, rows: 5 });
 */
const PICKS = [['bright', 7], ['roomy', 6], ['bright-roomy', 7], ['cozy', 5], ['bright', 9], ['bright-cozy', 6], ['roomy', 9]];
const CHIPS = ['A', 'B', 'C'];

export default async function world(d, { cols = 6, rows = 5, log = () => {} } = {}) {
  const aai = window.aai;
  const t0 = performance.now();
  if (!d.started) await d.enter();
  await d.wait(0.5);
  let n = 0;
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const s = aai.design.state, b = s.bounds;
      const cx = (b.x0 + b.x1) / 2, cz = (b.z0 + b.z1) / 2;
      await d.walkTo(cx, cz + 0.6);
      const p = { x: cx, y: s.height, z: cz - 1.2 };
      await d.lookAt(p, { seconds: 0.35 });
      await d.aim({ point: p }, { seconds: 0.2 });
      await d.click();
      await d.wait(0.25);
      const [cell, amount] = PICKS[n % PICKS.length];
      await d.pick(cell, amount);
      await d.waitFor(() => d.feelState === 'choosing' && d.where({ chip: 'A' }), 12);
      await d.wait(0.2);
      const want = CHIPS[(n * 2) % 3];
      await d.aim({ chip: d.where({ chip: want }) ? want : 'A' }, { seconds: 0.2 }); // a ceiling pick may offer only two
      await d.wait(0.15);
      await d.click();
      await d.wait(0.35);
      n++;
      log(`${n} ${cell} ${amount} rooms ${aai.world.rooms.length} t ${((performance.now() - t0) / 1000).toFixed(0)} s`);
      if (r === rows - 1 && c === cols - 1) break;
      // Out through an unbuilt wall: along the row, or south at its end.
      const east = r % 2 === 0;
      const last = c === cols - 1;
      const st = aai.design.state.bounds;
      const tx = last ? cx : east ? st.x1 + 3.4 : st.x0 - 3.4;
      const tz = last ? st.z1 + 3.0 : cz;
      await d.aim({ x: 0.5, y: 0.3 }, { seconds: 0.1 });
      const before = aai.world.activeId;
      for (let k = 0; k < 4 && aai.world.activeId === before; k++) {
        await d.wait(0.6);
        await d.walkTo(tx, tz, { run: true, within: 0.5 });
      }
      if (aai.world.activeId === before) throw new Error(`stuck in room ${n} at ${JSON.stringify(d.pose)}`);
      await d.wait(0.2);
    }
  }
  return { rooms: aai.world.rooms.length, seconds: Math.round((performance.now() - t0) / 1000) };
}

/** The whole world from above: every room in frame. */
export function aerialPose(scale = 1) {
  const aai = window.aai;
  let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
  for (const r of aai.world.rooms) {
    const b = aai.world.stateOf(r).bounds;
    x0 = Math.min(x0, b.x0); x1 = Math.max(x1, b.x1); z0 = Math.min(z0, b.z0); z1 = Math.max(z1, b.z1);
  }
  const cx = (x0 + x1) / 2, cz = (z0 + z1) / 2, span = Math.max(x1 - x0, z1 - z0) * scale;
  return { position: { x: cx - span * 0.5, y: span * 0.8, z: cz + span * 0.9 }, target: { x: cx, y: 0.6, z: cz }, fov: 38 };
}
