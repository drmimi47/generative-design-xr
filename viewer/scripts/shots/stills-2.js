/**
 * Stills of the dial at work in a finished room (run after stills.js on the
 * same page, or on any shaped room): the dial open on the east wall with a
 * direction under the cursor, the search mid-morph, and the three options
 * (then Escape: the room stays as it was).
 */
export default async function stills2(d, { log = () => {} } = {}) {
  const snap = async (name, opts) => {
    const r = await d.still(`still-${name}`, opts);
    log(`${name} ${r.width}x${r.height}`);
  };
  if (!d.started) await d.enter();
  await d.walkTo(-0.8, 0.9);
  await d.face('east', { v: 1.45, seconds: 0.8 });
  await d.turn(-8, 0, { seconds: 0.4 });
  await d.aim({ wall: 'east', u: 0.5, v: 1.5 }, { seconds: 0.3 });
  await d.click();
  await d.wait(0.5);
  await d.aim({ dial: 'dim-roomy', amount: 6 }, { seconds: 0.5 });
  await d.wait(1.0);
  await snap('dial');
  await d.aim({ dial: 'bright-roomy', amount: 6 }, { seconds: 0.5 });
  await d.wait(0.6);
  await d.click();
  await d.wait(0.45);
  await snap('search');
  await d.waitFor(() => d.where({ chip: 'C' }), 12);
  await d.aim({ chip: 'A' }, { seconds: 0.4 });
  await d.wait(1.1);
  await snap('options');
  await d.key('Escape'); // keep the room as it was
  await d.wait(1.0);
  return d.pose;
}
