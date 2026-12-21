/**
 * The second walkthrough (about a minute): shape three walls in a row on the
 * feel dial (more light north, roomier west, a brighter east), give the room
 * a material for a cold site, then walk with the openings evolving and the
 * evening sun through them. Rhino follows along (exchange/openings.json).
 * Every step goes through the user's own inputs (src/director.js).
 *
 *   ?film&shot=walkthrough-2   (dev server; main.js runs it on its own)
 */

const byText = (scope, text) => {
  const el = [...document.querySelectorAll(`${scope} button`)].find((b) => b.textContent.trim() === text);
  if (!el) throw new Error(`no "${text}" button in ${scope}`);
  el.dataset.shot = text.toLowerCase();
  return `${scope} button[data-shot="${text.toLowerCase()}"]`;
};

export default async function walkthrough(d) {
  if (!d.started) await d.enter();
  await d.wait(0.5);

  // Shape one wall: open the dial on it, pick a direction, take an option.
  const shape = async (wall, cell, amount, chip, { hover = [] } = {}) => {
    await d.face(wall, { v: 1.4, seconds: 0.9 });
    await d.aim({ wall, u: 0.5, v: 1.5 }, { seconds: 0.45 });
    await d.click();
    await d.wait(0.3);
    for (const h of hover) {
      await d.aim({ dial: h, amount: 6 }, { seconds: 0.45 });
      await d.wait(0.2);
    }
    await d.pick(cell, amount);
    await d.waitFor(() => d.where({ chip: 'C' }), 12);
    await d.wait(0.3);
    for (const c of chip === 'B' ? ['A', 'B'] : [chip]) {
      await d.aim({ chip: c }, { seconds: 0.45 });
      await d.wait(0.7);
    }
    await d.click();
    await d.wait(0.5);
  };

  // 1. In, a look around the blank room.
  await d.turnTo(-40, 4, { seconds: 1.3 });
  await d.walkTo(0, 0.6);

  // 2. Three walls, one after another.
  await shape('north', 'bright', 7, 'B', { hover: ['roomy', 'dim'] });
  await d.walkTo(0.6, 0.2);
  await shape('west', 'bright-roomy', 6, 'A');
  await shape('east', 'bright', 5, 'C');

  // 3. A cold site; timber on the wall, then on all four.
  await d.face('north', { v: 1.3, seconds: 1.0 });
  await d.aim({ wall: 'north', u: 0.25, v: 1.0 }, { seconds: 0.4 });
  await d.press(byText('#mat-climate', 'Cold'));
  await d.wait(0.4);
  await d.press(byText('#mat-grid', 'Timber'));
  await d.wait(0.4);
  await d.press('#mat-all');
  await d.wait(0.6);

  // 4. The openings evolve as you walk; the evening sun comes through them.
  await d.press('#gen-live');
  await d.wait(0.4);
  await d.aim({ x: 0.5, y: 0.42 }, { seconds: 0.5 });
  await d.path([[-1.2, 0.4], [-1.6, -0.9], [0.4, -1.4], [1.4, 0.2]], { keepLook: false });
  await d.press(byText('#sun-times', 'Evening'));
  await d.wait(0.4);
  await d.aim({ x: 0.5, y: 0.42 }, { seconds: 0.5 });
  await d.walkTo(0.2, 1.6);
  await d.face('north', { v: 1.3, seconds: 1.6 });
  await d.turnTo(-35, 2, { seconds: 2.2 });
  await d.wait(1.2);
  return d.pose;
}
