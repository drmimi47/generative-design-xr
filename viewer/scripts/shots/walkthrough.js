/**
 * A quick walkthrough for footage (about a minute): walk in, ask a wall for
 * more light on the feel dial, look over the three options and take one, give
 * the room a material for a cold site, let the openings evolve as you walk,
 * and move the sun. Every step goes through the user's own inputs
 * (src/director.js).
 *
 * In the page (dev server, ?film):
 *   const { default: shot } = await import('/scripts/shots/walkthrough.js');
 *   await shot(window.director);
 */

const byText = (scope, text) => {
  const el = [...document.querySelectorAll(`${scope} button`)].find((b) => b.textContent.trim() === text);
  if (!el) throw new Error(`no "${text}" button in ${scope}`);
  el.dataset.shot = text.toLowerCase();
  return `${scope} button[data-shot="${text.toLowerCase()}"]`;
};

export default async function walkthrough(d, { log = () => {} } = {}) {
  const step = (s) => log(`${(performance.now() / 1000).toFixed(1)} ${s}`);
  if (!d.started) await d.enter();
  await d.wait(0.6);

  // 1. Walk in and look around: the room is a blank box.
  step('walk in');
  await d.turnTo(-35, 4, { seconds: 1.6 });
  await d.walkTo(0, 0.8);
  await d.turnTo(30, 6, { seconds: 1.8 });
  await d.face('north', { v: 1.4, seconds: 1.2 });

  // 2. The feel dial on the north wall: hover a few directions, then Brighter.
  step('dial');
  await d.aim({ wall: 'north', u: 0.55, v: 1.5 }, { seconds: 0.8 });
  await d.click();
  await d.wait(0.5);
  await d.aim({ dial: 'roomy', amount: 6 }, { seconds: 0.7 });
  await d.wait(0.4);
  await d.aim({ dial: 'dim', amount: 5 }, { seconds: 0.6 });
  await d.wait(0.3);
  await d.pick('bright', 7);

  // 3. The search morphs the room; then the three options.
  step('search');
  await d.waitFor(() => d.where({ chip: 'B' }), 12);
  await d.wait(0.6);
  for (const c of ['A', 'C', 'B']) {
    await d.aim({ chip: c }, { seconds: 0.6 });
    await d.wait(1.1);
  }
  await d.click(); // approve B
  await d.wait(1.0);
  step('approved');

  // 4. Materials: a cold site, then timber on the wall and all four walls.
  await d.aim({ wall: 'west', u: 0.5, v: 1.4 }, { seconds: 0.6 });
  await d.turnTo(-60, 2, { seconds: 1.2 });
  await d.press(byText('#mat-climate', 'Cold'));
  await d.wait(0.6);
  await d.aim({ wall: 'west', u: 0.45, v: 1.3 }, { seconds: 0.5 });
  await d.wait(0.2);
  await d.press(byText('#mat-grid', 'Timber'));
  await d.wait(0.7);
  await d.press('#mat-all');
  await d.wait(0.9);
  step('materials');

  // 5. Openings: evolve, then walk; a new generation every few steps.
  await d.face('north', { v: 1.5, seconds: 1.0 });
  await d.press('#gen-live');
  await d.wait(0.6);
  await d.aim({ x: 0.5, y: 0.42 }, { seconds: 0.6 }); // the cursor back in the room
  await d.path([[0.6, -0.4], [-0.6, -1.0], [0.2, -1.3]]);
  await d.press('#gen-next');
  await d.wait(0.8);
  step('openings');

  // 6. The sun: evening, then morning.
  await d.turnTo(-150, -4, { seconds: 1.6 });
  await d.press(byText('#sun-times', 'Evening'));
  await d.wait(1.4);
  await d.press(byText('#sun-times', 'Morning'));
  await d.wait(1.2);
  await d.aim({ x: 0.5, y: 0.42 }, { seconds: 0.6 });
  await d.turnTo(-20, 3, { seconds: 2.4 });
  await d.wait(1.0);
  step('end');
  return d.pose;
}
