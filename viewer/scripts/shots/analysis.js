/**
 * The analysis shot (about 25 s): the daylight map (key L) of the blank room
 * (0 %), Brighter on the north wall, then the same map lit, with the 2 % and
 * 5 % contour lines. Then Roomier on the west wall, the map on: the room
 * grows and the light holds.
 *   ?film&shot=analysis   (dev server; main.js runs it on its own)
 */
export default async function analysis(d) {
  if (!d.started) await d.enter();
  await d.wait(0.4);
  await d.walkTo(0, 1.9);
  await d.face('north', { v: 1.2, seconds: 0.6 });
  await d.key('l');
  await d.turnTo(0, -32, { seconds: 1.4 }); // down at the floor: nothing yet
  await d.wait(1.2);
  await d.key('l');
  await d.face('north', { v: 1.4, seconds: 1.0 });

  await d.aim({ wall: 'north', u: 0.5, v: 1.5 }, { seconds: 0.4 });
  await d.click();
  await d.wait(0.3);
  await d.pick('bright', 7);
  await d.waitFor(() => d.where({ chip: 'C' }), 12);
  await d.aim({ chip: 'B' }, { seconds: 0.4 });
  await d.wait(0.7);
  await d.click();
  await d.wait(0.6);
  await d.aim({ x: 0.5, y: 0.3 }, { seconds: 0.4 });

  await d.key('l');
  await d.turnTo(0, -30, { seconds: 1.6 }); // the floor, lit
  await d.wait(1.6);
  await d.turnTo(-28, -22, { seconds: 1.8 });
  await d.wait(0.8);
  await d.key('l');

  await d.face('west', { v: 1.4, seconds: 0.9 });
  await d.aim({ wall: 'west', u: 0.5, v: 1.5 }, { seconds: 0.4 });
  await d.click();
  await d.wait(0.3);
  await d.pick('roomy', 7);
  await d.waitFor(() => d.where({ chip: 'C' }), 12);
  await d.aim({ chip: 'A' }, { seconds: 0.4 });
  await d.wait(0.6);
  await d.click();
  await d.wait(0.6);
  await d.aim({ x: 0.5, y: 0.3 }, { seconds: 0.4 });
  await d.key('l');
  await d.turnTo(-40, -26, { seconds: 1.6 });
  await d.wait(1.6);
  await d.key('l');
  await d.turnTo(0, 3, { seconds: 1.4 });
  await d.wait(0.8);
  return d.pose;
}
