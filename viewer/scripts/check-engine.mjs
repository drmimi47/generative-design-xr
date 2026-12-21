// Checks for the generative engine (no browser, no dependencies):
//   node viewer/scripts/check-engine.mjs
import { createState, cloneState, LIMITS, WALLS, wallFrame, openingUV, moveWall, skylightRects, MAX_SKY } from '../src/generate/model.js';
import { viewFactor, viewFactorH, daylight, space } from '../src/generate/metrics.js';
import { makeSpec, decode, descriptor, GENES, BUILD } from '../src/generate/genome.js';
import { makeCeilingSpec, decodeCeiling, encodeCeiling, applyCeiling, ceilingDescriptor, CEIL_GENES, SKY } from '../src/generate/ceiling.js';
import { search, distance } from '../src/generate/search.js';
import { CELLS, cellTitle, targetsFor } from '../src/generate/targets.js';
import { viewFactorV, viewFactorSkyV, feelField, feelReference, leaning, ghostReach, amountAt, amountRadius, clampAmount, DIAL_R } from '../src/generate/feelField.js';
import { openingRects } from '../src/generate/model.js';
import { morph, ease } from '../src/generate/tween.js';
import { listEdges, edgeKey, edgeValue, edgeRange, snapEdge, applyEdge, INCH, OPENING } from '../src/generate/edit.js';
import { wallMoveRange, skylightsOf, WALL_T } from '../src/generate/model.js';
import {
  WALK, isPassable, inside, wallSolids, collide, spawnBounds, ghostRoom, clash, sharedWalls, envFor,
  pullShared, pushShared, markDoorway, distanceTo,
} from '../src/generate/world.js';
import { World } from '../src/world.js';
import { Design } from '../src/design.js';
import { openingFromUV } from '../src/generate/model.js';
import { demoRooms } from '../src/generate/demo.js';
import { SYSTEMS, systemsFor, build, freshGenome, mutate as mutateSystem } from '../src/openings/systems.js';

let failures = 0;
const ok = (cond, msg) => {
  console.log(`${cond ? '  ok ' : ' FAIL'}  ${msg}`);
  if (!cond) failures++;
};
const section = (t) => console.log(`\n${t}`);

// Deterministic RNG for the checks themselves.
let seed = 12345;
const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);

// ------------------------------------------------------------ view factor
section('Daylight view factor vs Monte Carlo (cosine-weighted rays)');
function monteCarlo(px, py, pz, r, n = 400000) {
  const nx = -r.uz, nz = r.ux; // wall-plane normal (horizontal)
  let hits = 0;
  for (let i = 0; i < n; i++) {
    const u1 = rnd(), u2 = rnd();
    const rr = Math.sqrt(u1), phi = 2 * Math.PI * u2;
    const dx = rr * Math.cos(phi), dz = rr * Math.sin(phi), dy = Math.sqrt(1 - u1);
    const den = dx * nx + dz * nz;
    if (Math.abs(den) < 1e-12) continue;
    const t = ((r.x - px) * nx + (r.z - pz) * nz) / den;
    if (t <= 0) continue;
    const hx = px + dx * t, hy = py + dy * t, hz = pz + dz * t;
    const s = (hx - r.x) * r.ux + (hz - r.z) * r.uz;
    if (s >= 0 && s <= r.w && hy >= r.v0 && hy <= r.v1) hits++;
  }
  return hits / n;
}
const fixtures = [
  { r: { x: -1, z: -3, ux: 1, uz: 0, w: 2, v0: 0.9, v1: 2.4 }, p: [0, 0.8, 0] },
  { r: { x: -1, z: -3, ux: 1, uz: 0, w: 2, v0: 0.0, v1: 2.6 }, p: [1.5, 0.8, -1] },
  { r: { x: 3.6, z: -2, ux: 0, uz: 1, w: 3, v0: 1.5, v1: 2.5 }, p: [-2, 0.8, 1] },
  { r: { x: 2, z: 3, ux: -1, uz: 0, w: 1.2, v0: 1.0, v1: 2.2 }, p: [0.5, 0.8, 0.5] },
];
for (const { r, p } of fixtures) {
  const exact = viewFactor(p[0], p[1], p[2], r);
  const mc = monteCarlo(p[0], p[1], p[2], r);
  const rel = Math.abs(exact - mc) / mc;
  ok(rel < 0.03, `F = ${exact.toFixed(5)} vs MC ${mc.toFixed(5)} (${(rel * 100).toFixed(2)} %)`);
}

// ------------------------------------------------------------ genome validity
section('Every decoded genome is buildable');
function validRoom(state) {
  const problems = [];
  for (const id of WALLS) {
    const f = wallFrame(state, id);
    const uvs = state.walls[id].openings.map((o) => openingUV(f, o)).sort((a, b) => a[0] - b[0]);
    for (const [u0, v0, u1, v1] of uvs) {
      if (u0 < -1e-6 || u1 > f.length + 1e-6) problems.push(`${id}: outside wall`);
      if (v0 < -1e-6 || v1 > state.height + 1e-6) problems.push(`${id}: above ceiling`);
    }
    for (let i = 1; i < uvs.length; i++) if (uvs[i][0] < uvs[i - 1][2] - 1e-6) problems.push(`${id}: overlap`);
  }
  const { x0, x1, z0, z1 } = state.bounds;
  for (const L of [x1 - x0, z1 - z0]) if (L < LIMITS.dimMin - 1e-6 || L > LIMITS.dimMax + 1e-6) problems.push('room size');
  // Skylights: inside the ceiling, 0.3 m from every wall, 0.6..3 m, 0.6 m apart, at most 2.
  const sk = state.ceiling?.openings ?? [];
  if (sk.length > MAX_SKY) problems.push('too many skylights');
  const m = LIMITS.corner - 1e-6;
  for (const o of sk) {
    if (o.x0 < x0 + m || o.x1 > x1 - m || o.z0 < z0 + m || o.z1 > z1 - m) problems.push('skylight near a wall');
    for (const L of [o.x1 - o.x0, o.z1 - o.z0]) if (L < SKY.min - 1e-6 || L > SKY.max + 1e-6) problems.push('skylight size');
  }
  for (let i = 0; i < sk.length; i++) for (let j = i + 1; j < sk.length; j++) {
    const a = sk[i], b = sk[j], g = SKY.gap - 1e-6;
    if (!(a.x1 + g <= b.x0 || b.x1 + g <= a.x0 || a.z1 + g <= b.z0 || b.z1 + g <= a.z0)) problems.push('skylights too close');
  }
  return problems;
}
{
  const base = createState();
  base.walls.east.openings.push({ a0: -1.0, a1: 0.2, v0: 0.9, v1: 2.2, type: 'window' });
  base.walls.north.openings.push({ a0: 1.0, a1: 2.0, v0: 0, v1: 2.1, type: 'doorway' });
  let bad = 0, windowsSeen = 0;
  for (const wall of WALLS) {
    const spec = makeSpec(base, wall);
    for (let i = 0; i < 2000; i++) {
      const g = new Float64Array(GENES).map(() => rnd());
      const ph = decode(spec, g);
      windowsSeen += ph.windows.length;
      const { corner, gap, headGap, minWin } = LIMITS;
      const errs = [];
      if (ph.d < spec.dMin - 1e-9 || ph.d > spec.dMax + 1e-9) errs.push('d range');
      if (ph.h < spec.hMin - 1e-9 || ph.h > spec.hMax + 1e-9) errs.push('h range');
      const all = [...spec.fixed, ...ph.windows].sort((a, b) => a.u0 - b.u0);
      for (const w of ph.windows) {
        if (w.u0 < corner - 1e-9 || w.u1 > spec.len - corner + 1e-9) errs.push('corner');
        if (w.v1 > ph.h - headGap + 1e-9) errs.push('head');
        if (w.v1 - w.v0 < minWin - 1e-9) errs.push('height');
        if (w.v0 < -1e-9) errs.push('sill');
      }
      for (let k = 1; k < all.length; k++) if (all[k].u0 < all[k - 1].u1 + gap - 1e-6) errs.push('gap');
      // decode() repairs the genes in place: decoding again must give the same result
      const again = decode(spec, g);
      const r9 = (o) => JSON.stringify(o, (k, v) => (typeof v === 'number' ? Math.round(v * 1e9) / 1e9 : v));
      if (r9(again) !== r9(ph)) errs.push('not idempotent');
      if (errs.length) bad++;
    }
  }
  ok(bad === 0, `8000 random genomes on 4 walls, ${bad} invalid (${windowsSeen} windows placed)`);
}

// Pulling a wall in must stop short of openings on the walls it meets.
{
  const s = createState();
  s.walls.east.openings.push({ a0: -2.5, a1: -1.5, v0: 1, v1: 2, type: 'window' }); // z near the north wall
  const spec = makeSpec(s, 'north');
  // north wall at z0 = -3; opening starts at z = -2.5 -> may move in by at most 0.2 m (0.3 m corner)
  ok(Math.abs(spec.dMin - -0.2) < 1e-9, `north wall can pull in ${(-spec.dMin).toFixed(2)} m before the east window (expect 0.20)`);
}

// ------------------------------------------------------------ search
section('Search: determinism, diversity, speed');
const blank = createState();
const r1 = search({ state: blank, wallId: 'north', cell: CELLS[2], seed: 7 });
const r2 = search({ state: blank, wallId: 'north', cell: CELLS[2], seed: 7 });
ok(
  JSON.stringify(r1.top.map((t) => [t.caption, t.fitness])) === JSON.stringify(r2.top.map((t) => [t.caption, t.fitness])),
  'same seed -> same top 3'
);
ok(r1.top.length === 3, `top 3 returned (${r1.top.length})`);
// Each pair must read as a different design: a different idea (space lever /
// main window type), or clearly apart in descriptor space. Checked for every
// pad cell, since this is what the person chooses between.
for (const [ci, cell] of CELLS.entries()) {
  const r = ci === 2 ? r1 : search({ state: blank, wallId: 'north', cell, seed: 7 });
  const descs = r.top.map((t) => descriptor(r.spec, t.ph));
  let pairs = 0, distinct = 0;
  for (let i = 0; i < r.top.length; i++) for (let j = i + 1; j < r.top.length; j++) {
    pairs++;
    if (r.top[i].idea !== r.top[j].idea || distance(descs[i], descs[j]) >= 0.15) distinct++;
  }
  // Fewer than 3 only when there is honestly nothing else to offer (flagged).
  ok((r.top.length === 3 || r.reach.limited) && distinct === pairs,
    `${cellTitle(cell).padEnd(22)} ${r.top.map((t) => `${t.id} ${Math.round(t.match * 100)}% "${t.caption}"`).join('  |  ')}`);
}
for (const t of r1.top) ok(validRoom(t.state).length === 0, `option ${t.id} is a valid room`);

const times = [];
for (let i = 0; i < 9; i++) times.push(search({ state: blank, wallId: WALLS[i % 4], cell: CELLS[i], seed: i + 1 }).ms);
times.sort((a, b) => a - b);
const median = times[4];
console.log(`        search time: median ${median.toFixed(1)} ms, max ${times[8].toFixed(1)} ms, ${r1.evaluated} options per search`);
ok(median < 30, 'median search under 30 ms');

// ------------------------------------------------------------ targets per cell
section('Every pad cell lands near its target');
function table(state, label, wallId, { reachable = () => true } = {}) {
  console.log(`  ${label} (wall ${wallId}): daylight ${daylight(state).avg.toFixed(2)} %, volume ${space(state).volume.toFixed(0)} m3`);
  for (const cell of CELLS) {
    const r = search({ state, wallId, cell, seed: 3 });
    const best = r.top[0];
    const line =
      `${cellTitle(cell).padEnd(22)} DF ${r.base.df.toFixed(2)} -> ${best.df.toFixed(2)} (target ${r.targets.df.toFixed(2)})  ` +
      `V ${r.base.volume.toFixed(0)} -> ${best.volume.toFixed(0)} (target ${r.targets.volume.toFixed(0)})  match ${(best.match * 100).toFixed(0)} %`;
    if (reachable(cell)) ok(best.match >= 0.6, line);
    // Not fully reachable: either it still gets close, or it says why not.
    else ok(best.match >= 0.6 || r.reach.limited, `${line}${r.reach.limited ? `  [flagged: ${r.reach.note}]` : ''}`);
  }
}
table(blank, 'blank room', 'north');
{
  // A lived-in room: a built south window plus a window on the wall being edited.
  const lived = cloneState(blank);
  lived.walls.south.openings.push({ a0: -1.5, a1: 1.5, v0: 0.9, v1: 2.4, type: 'window' });
  lived.walls.south.locked = true;
  lived.walls.east.openings.push({ a0: -1, a1: 0.5, v0: 1.0, v1: 2.3, type: 'window' });
  table(lived, 'room with two windows', 'east');
}
{
  // Most light comes from a BUILT wall: the east wall alone cannot make it much
  // dimmer. The search must say so instead of pretending.
  const bright = cloneState(blank);
  bright.walls.south.openings.push({ a0: -2.5, a1: 2.5, v0: 0.3, v1: 2.6, type: 'window' });
  bright.walls.south.locked = true;
  table(bright, 'light from a built wall', 'east', { reachable: (c) => c.light >= 0 });
}

// ------------------------------------------------------------ feel dial
section('Feel dial: vertical view factor vs Monte Carlo, and what it reads');
{
  // Cosine-weighted rays around a horizontal receiver normal.
  const mcV = (e, nx, nz, r, n = 300000) => {
    const tx = -nz, tz = nx; // horizontal tangent; the other tangent is +Y
    const wx = -r.uz, wz = r.ux; // wall-plane normal
    let hits = 0;
    for (let i = 0; i < n; i++) {
      const u1 = rnd(), u2 = rnd();
      const rr = Math.sqrt(u1), phi = 2 * Math.PI * u2, c = Math.sqrt(1 - u1);
      const dx = nx * c + tx * rr * Math.cos(phi), dy = rr * Math.sin(phi), dz = nz * c + tz * rr * Math.cos(phi);
      const den = dx * wx + dz * wz;
      if (Math.abs(den) < 1e-12) continue;
      const t = ((r.x - e.x) * wx + (r.z - e.z) * wz) / den;
      if (t <= 0) continue;
      const hx = e.x + dx * t, hy = e.y + dy * t, hz = e.z + dz * t;
      const u = (hx - r.x) * r.ux + (hz - r.z) * r.uz;
      if (u >= 0 && u <= r.w && hy >= r.v0 && hy <= r.v1) hits++;
    }
    return hits / n;
  };
  const st = createState();
  st.walls.north.openings.push({ a0: -1.2, a1: 1.2, v0: 0.9, v1: 2.4, type: 'window' });
  const [r] = openingRects(st);
  const e = { x: 0.4, y: 1.6, z: 1.2 };
  for (const [label, yaw] of [['facing it', 0], ['at 50 deg', 0.87], ['side-on', Math.PI / 2]]) {
    const nx = -Math.sin(yaw), nz = -Math.cos(yaw);
    const a = viewFactorV(e.x, e.y, e.z, nx, nz, r), b = mcV(e, nx, nz, r);
    ok(Math.abs(a - b) < 0.004 + 0.03 * b, `window ${label}: exact ${a.toFixed(4)} vs MC ${b.toFixed(4)}`);
  }

  const blank = createState();
  const spawn = { x: 0, y: 1.6, z: 1.2 };
  const ref = feelReference(blank, spawn, 0);
  const max = (f) => Math.max(...f.reach);
  const f0 = feelField(blank, spawn, 0, ref);
  ok(max(f0) < 0.15 && !leaning(f0.mean), `neutral where you start (max reach ${max(f0).toFixed(2)})`);
  ok(!f0.resolved, 'light is unresolved until the room has an opening');
  const near = feelField(blank, { x: 0, y: 1.6, z: -2.5 }, 0, ref);
  ok(near.mean[1] < -0.4 && leaning(near.mean)?.id === 'cozy', `facing a wall up close reads Cozier (${leaning(near.mean)?.id})`);
  const lit = createState();
  lit.walls.north.openings.push({ a0: -1.6, a1: 1.6, v0: 0.6, v1: 2.6, type: 'window' });
  const at = feelField(lit, { x: 0, y: 1.6, z: -1.5 }, 0, ref);
  const away = feelField(lit, { x: 0, y: 1.6, z: -1.5 }, Math.PI, ref);
  ok(at.mean[0] > 0.3 && away.mean[0] < at.mean[0] - 0.5, `facing the window reads brighter than facing away (${at.mean[0].toFixed(2)} vs ${away.mean[0].toFixed(2)})`);
  ok(at.ahead.depth > 6, `a window at eye height lets you see out (depth ahead ${at.ahead.depth.toFixed(1)} m)`);

  // Pad amount: how far out you pick a direction (1 near the hollow .. 10 at the rim).
  const cell = (id) => CELLS.find((c) => c.id === id);
  ok(amountAt(DIAL_R.IN - 0.01) === null && amountAt(DIAL_R.IN) === 1 && amountAt(DIAL_R.MAX) === 10 && amountAt(0.99) === 10
    && Math.abs(amountAt(amountRadius(5)) - 5) < 1e-9, 'amount: hollow = new take, 1 at the hollow .. 10 at the outer ring');
  ok(clampAmount(-3) === 1 && clampAmount(42) === 10 && clampAmount(NaN) === 5, 'amount is clamped to 1..10 (default 5)');
  const tip = (a) => { const g = ghostReach(f0.reach, cell('bright'), a); return g[0]; };
  ok(tip(1) <= tip(5) && tip(5) < tip(10) && tip(10) === 1, `the ghost tip grows with the amount (${tip(1).toFixed(2)} / ${tip(5).toFixed(2)} / ${tip(10).toFixed(2)})`);
}

section('Pad amount scales the target (5 = one step)');
{
  const cell = (id) => CELLS.find((c) => c.id === id);
  const base = { df: 1.2, volume: 120 };
  for (const id of ['bright', 'dim-roomy']) {
    const t5 = targetsFor(cell(id), base, 5), t0 = targetsFor(cell(id), base);
    ok(t5.df === t0.df && t5.volume === t0.volume, `${id}: amount 5 is the default step`);
  }
  const dist = (t) => Math.abs(Math.log((t.df + 0.3) / (base.df + 0.3))) + Math.abs(Math.log(t.volume / base.volume));
  for (const id of ['bright', 'cozy']) {
    const [d1, d5, d10] = [1, 5, 10].map((a) => dist(targetsFor(cell(id), base, a)));
    ok(d1 < d5 && d5 < d10, `${id}: amount 1 < 5 < 10 away from the room (${d1.toFixed(2)} < ${d5.toFixed(2)} < ${d10.toFixed(2)})`);
  }
  const b5 = targetsFor(cell('bright'), base, 5).df;
  ok(Math.abs(b5 - Math.max((1.5) * 1.6 - 0.3, 2.2, 2)) < 1e-9, `brighter at 5 is today's step (1.2 -> ${b5.toFixed(2)} %)`);
  ok(targetsFor(cell('bright'), { df: 9, volume: 100 }, 10).df <= 10 && targetsFor(cell('dim'), { df: 0.5, volume: 100 }, 10).df >= 0,
    'daylight targets stay within 0..10 %');
  ok(targetsFor(cell('cozy'), base, 99).volume === targetsFor(cell('cozy'), base, 10).volume, 'amount above 10 is clamped');
}

// ------------------------------------------------------------ reopening a built wall
section('Reopening a built wall');
{
  const st = createState();
  st.walls.west.openings.push({ a0: -1, a1: 0.6, v0: 0.9, v1: 2.2, type: 'window' });
  st.walls.west.locked = true;
  st.ceilingLocked = true;
  st.ceilingBy = 'west';
  ok(makeSpec(st, 'west').heightFree, 'the wall that set the ceiling may change it again');
  ok(!makeSpec(st, 'east').heightFree, 'another wall leaves the built ceiling alone');
  const again = search({ state: st, wallId: 'west', cell: CELLS.find((c) => c.id === 'roomy'), seed: 3 });
  ok(again.top.length > 0 && again.top.every((o) => validRoom(o.state).length === 0), `a built wall reshapes into valid rooms (${again.top.length} options)`);
  ok(cloneState(st).ceilingBy === 'west', 'cloneState keeps who set the ceiling');
}

// ------------------------------------------------------------ buildable rules
section('Buildable rules: results snap to sizes a builder would quote');
{
  const on = (x, q) => Math.abs(x / q - Math.round(x / q)) < 1e-6;
  const lived = createState();
  lived.walls.south.openings.push({ a0: -2.5, a1: 2.5, v0: 0.3, v1: 2.6, type: 'window' });
  lived.walls.south.locked = true;
  let bad = 0, n = 0, mOn = 0, mOff = 0, runs = 0;
  for (const st of [createState(), lived]) {
    for (const wallId of ['north', 'east', 'west']) {
      for (const cell of CELLS) {
        const r = search({ state: st, wallId, cell, seed: 7 });
        const free = search({ state: st, wallId, cell, seed: 7, buildable: false });
        mOn += r.top[0].match; mOff += free.top[0].match; runs++;
        const f0 = wallFrame(st, wallId);
        for (const o of r.top) {
          n++;
          const f = wallFrame(o.state, wallId);
          const wins = o.state.walls[wallId].openings.filter((p) => p.type === 'window').map((p) => openingUV(f, p)).sort((a, b) => a[0] - b[0]);
          const L1 = f.length, d = (L1 - f0.length);
          const dh = o.state.height - st.height;
          const ok =
            wins.every(([u0, v0, u1, v1]) => BUILD.widths.some((w) => Math.abs(u1 - u0 - w) < 1e-6) && on(u0, BUILD.module) && BUILD.sills.some((s) => Math.abs(v0 - s) < 1e-6)) &&
            wins.every((w, i) => i === 0 || w[0] - wins[i - 1][2] >= BUILD.pier - 1e-6) &&
            (Math.abs(dh) < 1e-6 || Math.abs(dh) >= BUILD.minCeilingChange - 1e-6);
          if (!ok) { bad++; if (bad < 4) console.log('   off-grid:', wallId, cell.id, JSON.stringify(wins.map((w) => w.map((x) => +x.toFixed(3)))), 'dh', dh.toFixed(3), 'd', d.toFixed(3)); }
        }
      }
    }
  }
  ok(bad === 0, `every option is on the module, from the catalogue, with 60 cm piers (${n - bad}/${n})`);
  const a = (mOn / runs) * 100, b = (mOff / runs) * 100;
  ok(a > b - 6, `snapping costs little accuracy: mean best match ${a.toFixed(1)} % buildable vs ${b.toFixed(1)} % free`);
}

// ------------------------------------------------------------ ceiling: skylight view factors
section('Skylight view factors vs Monte Carlo');
{
  // Horizontal receiver (a desk), cosine-weighted rays up through the ceiling plane.
  const mcH = (p, s, n = 400000) => {
    let hits = 0;
    const c = s.y - p[1];
    for (let i = 0; i < n; i++) {
      const u1 = rnd(), u2 = rnd();
      const rr = Math.sqrt(u1), phi = 2 * Math.PI * u2, dy = Math.sqrt(1 - u1);
      if (dy < 1e-9) continue;
      const t = c / dy;
      const hx = p[0] + rr * Math.cos(phi) * t, hz = p[2] + rr * Math.sin(phi) * t;
      if (hx >= s.x0 && hx <= s.x1 && hz >= s.z0 && hz <= s.z1) hits++;
    }
    return hits / n;
  };
  const sky = [
    { s: { x0: -0.6, x1: 0.6, z0: -0.6, z1: 0.6, y: 3.0 }, p: [0, 0.8, 0], label: 'under its centre' },
    { s: { x0: -0.6, x1: 0.6, z0: -0.6, z1: 0.6, y: 3.0 }, p: [2.1, 0.8, -1.4], label: 'off to one side' },
    { s: { x0: 0.3, x1: 3.3, z0: -1.5, z1: -0.6, y: 3.6 }, p: [1.0, 0.8, -1.0], label: 'long one, under an edge' },
    { s: { x0: -3.0, x1: -1.2, z0: 1.0, z1: 2.4, y: 2.7 }, p: [2.5, 0.8, -2.0], label: 'far corner' },
  ];
  for (const { s, p, label } of sky) {
    const exact = viewFactorH(p[0], p[1], p[2], s), mc = mcH(p, s);
    const rel = Math.abs(exact - mc) / mc;
    ok(rel < 0.03, `desk ${label.padEnd(24)} F = ${exact.toFixed(5)} vs MC ${mc.toFixed(5)} (${(rel * 100).toFixed(2)} %)`);
  }

  // Vertical receiver (the eyes), cosine-weighted rays around a horizontal normal.
  const mcV = (e, nx, nz, s, n = 400000) => {
    const tx = -nz, tz = nx;
    let hits = 0;
    for (let i = 0; i < n; i++) {
      const u1 = rnd(), u2 = rnd();
      const rr = Math.sqrt(u1), phi = 2 * Math.PI * u2, c = Math.sqrt(1 - u1);
      const dx = nx * c + tx * rr * Math.cos(phi), dy = rr * Math.sin(phi), dz = nz * c + tz * rr * Math.cos(phi);
      if (dy <= 1e-9) continue;
      const t = (s.y - e.y) / dy;
      const hx = e.x + dx * t, hz = e.z + dz * t;
      if (hx >= s.x0 && hx <= s.x1 && hz >= s.z0 && hz <= s.z1) hits++;
    }
    return hits / n;
  };
  const s = { x0: -0.9, x1: 0.9, z0: -2.1, z1: -0.6, y: 3.0 };
  const e = { x: 0.3, y: 1.6, z: 0.4 };
  for (const [label, yaw] of [['facing toward it', 0], ['at 60 deg', 1.05], ['side-on', Math.PI / 2], ['under it, facing away', Math.PI]]) {
    const ee = label.startsWith('under') ? { x: 0, y: 1.6, z: -1.2 } : e;
    const nx = -Math.sin(yaw), nz = -Math.cos(yaw);
    const a = viewFactorSkyV(ee.x, ee.y, ee.z, nx, nz, s), b = mcV(ee, nx, nz, s);
    ok(Math.abs(a - b) < 0.002 + 0.03 * b, `eyes ${label.padEnd(22)} exact ${a.toFixed(4)} vs MC ${b.toFixed(4)}`);
  }

  // The skylight term is in the work-plane average, and a skylight lights the dial.
  const st = createState();
  const before = daylight(st).avg;
  st.ceiling.openings.push({ x0: -0.6, x1: 0.6, z0: -0.6, z1: 0.6, type: 'skylight' });
  const after = daylight(st);
  ok(before === 0 && after.avg > 1 && after.irc > 0 && after.roof > 1.4, `one 1.2 x 1.2 m skylight: daylight 0 -> ${after.avg.toFixed(2)} % (reflected ${after.irc.toFixed(2)} %)`);
  const ref = feelReference(createState(), { x: 0, y: 1.6, z: 1.2 }, 0);
  const lit = feelField(st, { x: 0, y: 1.6, z: 1.2 }, 0, ref);
  ok(lit.resolved && lit.mean[0] > 0, `a skylight resolves the dial's light axis and reads brighter (${lit.mean[0].toFixed(2)})`);
  // Old states (before skylights) have no `ceiling` at all.
  const old = createState();
  delete old.ceiling;
  old.walls.north.openings.push({ a0: -1, a1: 1, v0: 0.9, v1: 2.4, type: 'window' });
  const oldOk = daylight(old).avg > 0 && cloneState(old).ceiling.openings.length === 0 && skylightRects(old).length === 0 &&
    search({ state: old, wallId: 'east', cell: CELLS[5], seed: 2 }).top.length > 0 && search({ state: old, target: 'ceiling', cell: CELLS[5], seed: 2 }).top.length > 0;
  ok(oldOk, 'a state from before skylights (no `ceiling`) still scores, clones and searches');
}

// ------------------------------------------------------------ ceiling genome
section('Ceiling genome: every decoded ceiling is buildable');
{
  const lived = createState();
  lived.walls.south.openings.push({ a0: -1.5, a1: 1.5, v0: 0.9, v1: 2.4, type: 'window' });
  const narrow = createState({ width: 2.4, depth: 9 });
  const on = (x, q, o = 0) => Math.abs((x - o) / q - Math.round((x - o) / q)) < 1e-6;
  let bad = 0, seen = 0, n = 0;
  for (const st of [createState(), lived, narrow]) {
    const spec = makeCeilingSpec(st);
    for (let i = 0; i < 2000; i++) {
      const g = new Float64Array(CEIL_GENES).map(() => rnd());
      const ph = decodeCeiling(spec, g);
      const room = applyCeiling(spec, ph);
      const errs = validRoom(room);
      n++;
      seen += ph.skylights.length;
      if (ph.h < spec.hMin - 1e-9 || ph.h > spec.hMax + 1e-9) errs.push('h range');
      if (ph.h < spec.maxHead + LIMITS.headGap - 1e-9 && ph.h !== spec.h0) errs.push('below a window head');
      if (ph.h !== spec.h0 && !on(ph.h, BUILD.ceilingGrid)) errs.push('h off grid');
      if (ph.h !== spec.h0 && Math.abs(ph.h - spec.h0) < BUILD.minCeilingChange - 1e-9) errs.push('tiny ceiling change');
      for (const r of ph.skylights) {
        if (!SKY.sizes.some((w) => Math.abs(r.x1 - r.x0 - w) < 1e-6) || !SKY.sizes.some((w) => Math.abs(r.z1 - r.z0 - w) < 1e-6)) errs.push('size not standard');
        if (!on(r.x0, BUILD.module, st.bounds.x0) || !on(r.z0, BUILD.module, st.bounds.z0)) errs.push('off module');
      }
      const r9 = (o) => JSON.stringify(o, (k, v) => (typeof v === 'number' ? Math.round(v * 1e9) / 1e9 : v));
      if (r9(decodeCeiling(spec, g)) !== r9(ph)) errs.push('not idempotent');
      if (errs.length) { bad++; if (bad < 4) console.log('   bad ceiling:', errs.join(', ')); }
    }
  }
  ok(bad === 0, `${n} random ceiling genomes in 3 rooms, ${bad} invalid (${seen} skylights placed)`);

  // encode() starts the search as built.
  const built = cloneState(lived);
  built.height = 3.3;
  built.ceiling.openings.push({ x0: -2.4, x1: -1.2, z0: -1.8, z1: 0.6, type: 'skylight' }, { x0: 0.9, x1: 2.7, z0: -0.9, z1: 0.0, type: 'skylight' });
  const spec = makeCeilingSpec(built);
  const ph = decodeCeiling(spec, encodeCeiling(spec));
  const same = ph.h === 3.3 && ph.skylights.length === 2 &&
    ph.skylights.every((r) => built.ceiling.openings.some((o) => ['x0', 'x1', 'z0', 'z1'].every((k) => Math.abs(o[k] - r[k]) < 1e-6)));
  ok(same, 'encode -> decode gives back the ceiling as built (height + 2 skylights)');
  ok(Math.abs(makeCeilingSpec(lived).hMin - (2.4 + LIMITS.headGap)) < 1e-9, `the ceiling can't drop below a window head + ${LIMITS.headGap} m (hMin ${makeCeilingSpec(lived).hMin.toFixed(2)} m)`);
}

// ------------------------------------------------------------ ceiling search
section('Ceiling search: every pad cell, honest limits, distinct options');
{
  const blank = createState();
  const lived = createState();
  lived.walls.south.openings.push({ a0: -1.5, a1: 1.5, v0: 0.9, v1: 2.4, type: 'window' });
  lived.walls.south.locked = true;
  const withSky = cloneState(lived);
  withSky.ceiling.openings.push({ x0: -0.6, x1: 0.6, z0: -0.6, z1: 0.6, type: 'skylight' });
  const noSky = (st) => { const s = cloneState(st); s.ceiling.openings = []; return s; };
  for (const [label, st] of [['blank room', blank], ['room with a window', lived], ['room with a skylight', withSky]]) {
    console.log(`  ${label}: daylight ${daylight(st).avg.toFixed(2)} %, volume ${space(st).volume.toFixed(0)} m3, ceiling ${st.height.toFixed(2)} m`);
    for (const cell of CELLS) {
      const r = search({ state: st, target: 'ceiling', cell, seed: 3 });
      const best = r.top[0];
      const descs = r.top.map((t) => ceilingDescriptor(r.spec, t.ph));
      let pairs = 0, distinct = 0;
      for (let i = 0; i < r.top.length; i++) for (let j = i + 1; j < r.top.length; j++) {
        pairs++;
        if (r.top[i].idea !== r.top[j].idea || distance(descs[i], descs[j]) >= 0.15) distinct++;
      }
      const valid = r.top.every((t) => validRoom(t.state).length === 0 && t.state.ceiling.openings.length <= MAX_SKY);
      // Skylights only add light: an option is never dimmer than the same room without them.
      const floorDf = r.top.every((t) => t.df >= daylight(noSky(t.state)).avg - 1e-9);
      // Dimmer never adds skylight; a pure light step never goes the wrong way.
      // (Lowering a ceiling for "Cozier" may lift the reflected light a touch.)
      const roof = (x) => x.ceiling.openings.reduce((a, k) => a + (k.x1 - k.x0) * (k.z1 - k.z0), 0);
      const direction = (cell.light >= 0 || roof(best.state) <= roof(st) + 1e-9) &&
        (cell.space !== 0 || (cell.light < 0 ? best.df <= r.base.df + 1e-6 : cell.light > 0 ? best.df >= r.base.df - 1e-6 : true));
      const walls = r.top.every((t) => JSON.stringify(t.state.walls) === JSON.stringify(st.walls) && JSON.stringify(t.state.bounds) === JSON.stringify(st.bounds));
      const line =
        `${cellTitle(cell).padEnd(22)} DF ${r.base.df.toFixed(2)} -> ${best.df.toFixed(2)} (target ${r.targets.df.toFixed(2)})  ` +
        `V ${r.base.volume.toFixed(0)} -> ${best.volume.toFixed(0)} (target ${r.targets.volume.toFixed(0)})  match ${(best.match * 100).toFixed(0)} %` +
        `${r.reach.limited ? `  [flagged: ${r.reach.note}]` : ''}\n          ${r.top.map((t) => `${t.id} "${t.caption}"`).join('  |  ')}`;
      ok((best.match >= 0.6 || r.reach.limited) && distinct === pairs && valid && floorDf && direction && walls, line);
    }
  }

  // The amount scales the ceiling step like a wall step.
  const amounts = [1, 5, 10].map((amount) => search({ state: lived, target: 'ceiling', cell: CELLS.find((c) => c.id === 'bright'), seed: 4, amount }).top[0].df);
  ok(amounts[0] < amounts[1] && amounts[1] < amounts[2], `Brighter at amount 1 / 5 / 10: ${amounts.map((x) => x.toFixed(2)).join(' / ')} %`);
  const heights = [1, 5, 10].map((amount) => search({ state: blank, target: 'ceiling', cell: CELLS.find((c) => c.id === 'roomy'), seed: 4, amount }).top[0].height);
  ok(heights[0] < heights[1] && heights[1] < heights[2] && heights[2] <= LIMITS.hMax, `Roomier at amount 1 / 5 / 10: ceiling ${heights.map((x) => x.toFixed(2)).join(' / ')} m`);
  const r1 = search({ state: withSky, target: 'ceiling', cell: CELLS[2], seed: 9 });
  const r2 = search({ state: withSky, target: 'ceiling', cell: CELLS[2], seed: 9 });
  ok(JSON.stringify(r1.top.map((t) => [t.caption, t.fitness])) === JSON.stringify(r2.top.map((t) => [t.caption, t.fitness])), 'same seed -> same ceiling top 3');

  // Buildable rules hold for every option, and cost little accuracy.
  const on = (x, q, o = 0) => Math.abs((x - o) / q - Math.round((x - o) / q)) < 1e-6;
  let n = 0, bad = 0, mOn = 0, mOff = 0, runs = 0;
  for (const st of [blank, lived, withSky]) {
    for (const cell of CELLS) {
      const r = search({ state: st, target: 'ceiling', cell, seed: 7 });
      const free = search({ state: st, target: 'ceiling', cell, seed: 7, buildable: false });
      mOn += r.top[0].match; mOff += free.top[0].match; runs++;
      for (const o of r.top) {
        n++;
        const dh = o.state.height - st.height;
        const good = (Math.abs(dh) < 1e-9 || (on(o.state.height, BUILD.ceilingGrid) && Math.abs(dh) >= BUILD.minCeilingChange - 1e-9)) &&
          o.state.ceiling.openings.every((k) => SKY.sizes.some((w) => Math.abs(k.x1 - k.x0 - w) < 1e-6) && SKY.sizes.some((w) => Math.abs(k.z1 - k.z0 - w) < 1e-6) &&
            on(k.x0, BUILD.module, st.bounds.x0) && on(k.z0, BUILD.module, st.bounds.z0));
        if (!good) bad++;
      }
    }
  }
  ok(bad === 0, `every ceiling option is on the 15 cm grid with standard skylight sizes (${n - bad}/${n})`);
  ok(mOn / runs > mOff / runs - 0.06, `snapping costs little accuracy: mean best match ${((mOn / runs) * 100).toFixed(1)} % buildable vs ${((mOff / runs) * 100).toFixed(1)} % free`);

  const times = [];
  for (let i = 0; i < 9; i++) times.push(search({ state: i % 2 ? withSky : lived, target: 'ceiling', cell: CELLS[i], seed: i + 1 }).ms);
  times.sort((a, b) => a - b);
  console.log(`        ceiling search time: median ${times[4].toFixed(1)} ms, max ${times[8].toFixed(1)} ms`);
  ok(times[4] < 30, 'median ceiling search under 30 ms');
}

// ------------------------------------------------------------ walls + skylights
section('Wall searches keep skylights fixed and respect them');
{
  const st = createState();
  st.ceiling.openings.push({ x0: -1.2, x1: 0.6, z0: -2.4, z1: -1.2, type: 'skylight' }); // 0.6 m from the north wall
  st.ceiling.openings.push({ x0: 1.8, x1: 3.0, z0: 0.6, z1: 1.8, type: 'skylight' }); // 0.6 m from the east wall
  ok(Math.abs(makeSpec(st, 'north').dMin - -0.3) < 1e-9 && Math.abs(makeSpec(st, 'east').dMin - -0.3) < 1e-9,
    `north / east walls can pull in only ${(-makeSpec(st, 'north').dMin).toFixed(2)} / ${(-makeSpec(st, 'east').dMin).toFixed(2)} m before a skylight (expect 0.30)`);
  let n = 0, kept = 0, valid = 0;
  for (const wallId of WALLS) for (const cell of CELLS) {
    const r = search({ state: st, wallId, cell, seed: 5 });
    for (const o of r.top) {
      n++;
      if (JSON.stringify(o.state.ceiling.openings) === JSON.stringify(st.ceiling.openings)) kept++;
      if (validRoom(o.state).length === 0) valid++;
    }
  }
  ok(kept === n && valid === n, `${n} wall options on 4 walls x 9 cells: skylights unchanged in ${kept}, valid rooms ${valid}`);
  const lit = search({ state: st, wallId: 'west', cell: CELLS.find((c) => c.id === 'bright'), seed: 5 });
  ok(lit.base.df > 1 && lit.base.df === daylight(st).avg, `a wall search counts the skylights' light (base ${lit.base.df.toFixed(2)} %)`);
  const moved = cloneState(st);
  moveWall(moved, 'north', -1.0);
  ok(moved.ceiling.openings.length === 1 && validRoom(moved).length === 0, 'moveWall drops a skylight a wall would cut through (safety net)');

  // Lock rules: a ceiling step owns the height from then on.
  const after = cloneState(st);
  after.ceilingLocked = true;
  after.ceilingBy = 'ceiling';
  ok(WALLS.every((w) => !makeSpec(after, w).heightFree) && makeCeilingSpec(after).heightFree,
    'after a ceiling step no wall changes the height; the ceiling itself still can');
  const wallSet = cloneState(st);
  wallSet.ceilingLocked = true;
  wallSet.ceilingBy = 'west';
  ok(makeCeilingSpec(wallSet).heightFree, 'a ceiling step may change a height a wall step set');
}

// ------------------------------------------------------------ playback morph
{
  console.log('\nplayback morph (tween.js)');
  const a = createState();
  const r = search({ state: a, wallId: 'north', cell: CELLS.find((c) => c.light > 0 && c.space > 0), seed: 3 });
  const b = r.top[0].state;
  const f = morph(a, b);
  ok(f(0) === a && f(1) === b, 'a morph starts and ends exactly on the two states');
  let valid = true, monotone = true, prevZ = a.bounds.z0;
  const dir = Math.sign(b.bounds.z0 - a.bounds.z0);
  for (let i = 1; i < 20; i++) {
    const m = f(ease(i / 20));
    if (validRoom(m).length) valid = false;
    if (dir && Math.sign(m.bounds.z0 - prevZ) === -dir) monotone = false;
    prevZ = m.bounds.z0;
    for (const id of WALLS) for (const o of m.walls[id].openings) if (!(o.a1 > o.a0 && o.v1 > o.v0)) valid = false;
  }
  ok(valid, 'every in-between room is valid (no empty or inverted openings)');
  ok(monotone, 'the wall slides one way, eased (no back-and-forth)');
  const two = cloneState(a);
  two.walls.north.openings = [{ a0: -2, a1: -1, v0: 1, v1: 2, type: 'window' }];
  const one = cloneState(a);
  one.walls.north.openings = [{ a0: -1.8, a1: -0.6, v0: 0.9, v1: 2.1, type: 'window' }, { a0: 1, a1: 2, v0: 1, v1: 2, type: 'window' }];
  const mid = morph(two, one)(0.5).walls.north.openings;
  ok(mid.length === 2 && mid.some((o) => Math.abs(o.a0 - -1.9) < 1e-9) && mid.some((o) => Math.abs(o.a1 - o.a0 - 0.5) < 1e-9),
    'openings are matched by position: the near one moves, the new one grows from its centre');
}

// ------------------------------------------------------------ edge editing
section('Edge editing: ranges, snapping, constraints (generate/edit.js)');
{
  const st = createState();
  st.walls.north.openings.push({ a0: -1.5, a1: 0.3, v0: 0.9, v1: 2.4, type: 'window' }, { a0: 1.0, a1: 2.2, v0: 1.0, v1: 2.2, type: 'window' });
  st.walls.west.openings.push({ a0: -1, a1: -0.1, v0: 0, v1: 2.1, type: 'doorway' });
  st.walls.east.openings.push({ a0: -2.5, a1: -1.5, v0: 1, v1: 2, type: 'window' });
  st.ceiling = { openings: [{ x0: -0.6, x1: 0.6, z0: -2.4, z1: -0.6, type: 'skylight' }, { x0: 1.5, x1: 2.7, z0: -1.5, z1: -0.3, type: 'skylight' }] };
  ok(validRoom(st).length === 0, 'the edit fixture is a valid room');

  // Everything a hand edit must keep (on top of validRoom).
  const editProblems = (s, buildable) => {
    const p = validRoom(s);
    const gap = LIMITS.gap - 1e-6; // existing openings may sit closer than the buildable pier: they stay legal
    for (const id of WALLS) {
      const f = wallFrame(s, id);
      const uvs = s.walls[id].openings.map((o) => [...openingUV(f, o), o.type]).sort((a, b) => a[0] - b[0]);
      for (const [u0, v0, u1, v1, type] of uvs) {
        if (u0 < LIMITS.corner - 1e-6 || u1 > f.length - LIMITS.corner + 1e-6) p.push(`${id}: corner`);
        if (v1 > s.height - LIMITS.headGap + 1e-6) p.push(`${id}: head`);
        if (v0 < -1e-9) p.push(`${id}: sill`);
        if (v1 - v0 < LIMITS.minWin - 1e-6) p.push(`${id}: too short`);
        if (u1 - u0 < OPENING.minWidth - 1e-6) p.push(`${id}: too narrow`);
        if (type === 'window' && u1 - u0 > OPENING.maxWidth + 1e-6) p.push(`${id}: too wide`);
      }
      for (let i = 1; i < uvs.length; i++) if (uvs[i][0] - uvs[i - 1][2] < gap) p.push(`${id}: gap`);
    }
    if (s.height < LIMITS.hMin - 1e-6 || s.height > LIMITS.hMax + 1e-6) p.push('height');
    if (skylightsOf(s).length !== 2) p.push('a skylight was dropped');
    return p;
  };

  const edges = listEdges(st);
  const nOpen = WALLS.reduce((n, id) => n + st.walls[id].openings.reduce((k, o) => k + (o.type === 'doorway' ? 3 : 4), 0), 0);
  ok(edges.length === nOpen + 2 * WALLS.length + 4 * 2, `${edges.length} editable edges: every opening side (no doorway bottom), every skylight side, each wall's floor line and ceiling junction`);
  ok(new Set(edges.map((e) => edgeKey(e.edge))).size === edges.length, 'every edge has a unique key');

  let bad = 0, outside = 0, moved = 0, tries = 0, identity = 0;
  for (const buildable of [false, true]) {
    for (const it of edges) {
      const e = it.edge;
      const r = edgeRange(st, e, { buildable });
      if (!(r.lo <= r.value + 1e-9 && r.value <= r.hi + 1e-9)) outside++;
      if (JSON.stringify(applyEdge(st, e, edgeValue(st, e))) !== JSON.stringify(applyEdge(st, e, r.value))) identity++;
      for (let i = 0; i < 60; i++) {
        const raw = r.value + (rnd() - 0.5) * 8; // far beyond the range on purpose
        const x = snapEdge(st, e, raw, { buildable });
        tries++;
        if (x < r.lo - 1e-9 || x > r.hi + 1e-9) { outside++; continue; }
        const s2 = applyEdge(st, e, x);
        if (editProblems(s2, buildable).length) bad++;
        // The drawn edge moved exactly by the change in value, along its axis.
        const it2 = listEdges(s2).find((q) => edgeKey(q.edge) === edgeKey(e));
        const da = [0, 1, 2].reduce((acc, k) => acc + (it2.a[k] - it.a[k]) * it.axis[k], 0);
        if (Math.abs(da - (x - r.value)) > 1e-9) moved++;
      }
    }
  }
  ok(outside === 0, 'every range holds the current value, and every snapped value stays in range');
  ok(identity === 0, 'applying an edge at its own value changes nothing');
  ok(bad === 0, `${tries} random drags (rules on and off): ${bad} broke a rule (corners, gaps, sill, head, sizes, room limits, skylights)`);
  ok(moved === 0, 'each edge moves along its own axis by exactly the change in its value');

  // Snapping: inches without the buildable rules, standard sizes with them.
  const north0 = { kind: 'opening', wall: 'north', index: 0 };
  const f = wallFrame(st, 'north');
  const [u0, v0, u1] = openingUV(f, st.walls.north.openings[0]);
  const inchOK = (m) => Math.abs(m / INCH - Math.round(m / INCH)) < 1e-6;
  const xR = snapEdge(st, { ...north0, side: 'right' }, u1 + 0.1234);
  ok(inchOK(xR - u0), `free: the width snaps to whole inches (${((xR - u0) / INCH).toFixed(3)} in)`);
  ok(inchOK(snapEdge(st, { ...north0, side: 'sill' }, 0.777)), 'free: the sill snaps to whole inches');
  ok(inchOK(snapEdge(st, { kind: 'wall', wall: 'south' }, 0.4321)), 'free: a wall moves by whole inches');
  const wB = snapEdge(st, { ...north0, side: 'left' }, u0 - 0.31, { buildable: true });
  ok(BUILD.widths.some((w) => Math.abs(u1 - wB - w) < 1e-9), `buildable: the width is a standard size (${(u1 - wB).toFixed(2)} m)`);
  ok(BUILD.sills.includes(snapEdge(st, { ...north0, side: 'sill' }, 0.6, { buildable: true })), 'buildable: the sill is a standard sill');
  ok(BUILD.heads.includes(snapEdge(st, { ...north0, side: 'head' }, 2.2, { buildable: true })), 'buildable: the head is a standard head');
  const onGrid = (x, q) => Math.abs(x / q - Math.round(x / q)) < 1e-6;
  ok(onGrid(snapEdge(st, { kind: 'wall', wall: 'east' }, 0.71, { buildable: true }), BUILD.module), 'buildable: a wall moves on the 15 cm module');
  ok(onGrid(snapEdge(st, { kind: 'height', wall: 'north' }, 3.33, { buildable: true }), BUILD.ceilingGrid), 'buildable: the ceiling sits on its grid');
  const sx = snapEdge(st, { kind: 'skylight', index: 0, side: 'x1' }, 1.0, { buildable: true });
  ok(SKY.sizes.some((w) => Math.abs(sx - -0.6 - w) < 1e-9), `buildable: a skylight side is a standard size (${(sx + 0.6).toFixed(2)} m)`);

  // Clamping at the obvious limits.
  const nb = openingUV(f, st.walls.north.openings[1]);
  const xGap = snapEdge(st, { ...north0, side: 'right' }, 99);
  ok(xGap <= nb[0] - LIMITS.gap + 1e-9 && xGap > nb[0] - LIMITS.gap - INCH, 'a window stops LIMITS.gap short of the next one (to the inch)');
  ok(Math.abs(snapEdge(st, { ...north0, side: 'right' }, 99, { buildable: true }) - u1) < BUILD.module + 1e-9 &&
    snapEdge(st, { ...north0, side: 'right' }, 99, { buildable: true }) <= Math.max(u1, nb[0] - BUILD.pier) + 1e-9, '... BUILD.pier with the buildable rules (never past where it stands)');
  ok(snapEdge(st, { ...north0, side: 'head' }, 99) <= st.height - LIMITS.headGap + 1e-9, 'a head stops LIMITS.headGap under the ceiling');
  ok(snapEdge(st, { ...north0, side: 'sill' }, -5) === 0, 'a sill stops at the floor');
  ok(Math.abs(snapEdge(st, { kind: 'height', wall: 'east' }, 0) - (2.4 + LIMITS.headGap)) < INCH, 'the ceiling stops LIMITS.headGap above the highest head');
  const dN = snapEdge(st, { kind: 'wall', wall: 'north' }, -9);
  ok(dN >= -0.2 - 1e-9 && dN < -0.2 + INCH, `the north wall stops 0.3 m short of the east window (${dN.toFixed(3)} m, at most 0.20 m in)`);
  ok(Math.abs(snapEdge(st, { kind: 'wall', wall: 'west' }, 99) - (LIMITS.dimMax - 7.2)) < INCH, 'a wall stops at the largest room');
  const sk = snapEdge(st, { kind: 'skylight', index: 0, side: 'x1' }, 9);
  ok(sk <= 1.5 - SKY.gap + 1e-9 && sk > 1.5 - SKY.gap - INCH, `a skylight stops SKY.gap short of the one beside it (${sk.toFixed(3)})`);

  // wallMoveRange is makeSpec's wall range without the per-step cap.
  let agree = true;
  for (const id of WALLS) {
    const spec = makeSpec(st, id), r = wallMoveRange(st, id);
    if (Math.abs(Math.max(r.dMin, -LIMITS.stepMax) - spec.dMin) > 1e-9 || Math.abs(Math.min(r.dMax, LIMITS.stepMax) - spec.dMax) > 1e-9) agree = false;
  }
  ok(agree, 'wallMoveRange agrees with the search (makeSpec) once capped by LIMITS.stepMax');
}

// ------------------------------------------------------------ walkable world
section('Walkable world: passability, collision, spawning, neighbours');
{
  const T = WALL_T;
  const door = { a0: -0.45, a1: 0.45, v0: 0, v1: 2.1, type: 'window' };
  ok(isPassable(door), 'a floor-level opening 2.1 m tall and 0.9 m wide is walkable');
  ok(!isPassable({ ...door, v0: 0.9 }), 'a window with a sill is not');
  ok(!isPassable({ ...door, v1: 0.6 }), 'a low floor-level slot is not');
  ok(!isPassable({ ...door, a0: -0.2, a1: 0.2 }), 'a 0.4 m gap is too narrow');

  // Room A: east wall built with a door at z in [-0.45, 0.45], everything else ghost.
  const A = createState();
  A.walls.east = { locked: true, openings: [{ ...door }] };
  const solids = wallSolids(A);
  ok(solids.length === 2, `the built east wall is two solid pieces either side of the door (${solids.length})`);
  const thru = collide({ x: 3.0, z: 0 }, { x: 1.0, z: 0 }, solids);
  ok(thru.x > 3.9, `walking east through the door passes (x ${thru.x.toFixed(2)})`);
  const blocked = collide({ x: 3.0, z: 2 }, { x: 1.0, z: 0 }, solids);
  ok(Math.abs(blocked.x - (3.6 - WALK.radius)) < 1e-9, `walking east into solid wall stops ${WALK.radius} m short (x ${blocked.x.toFixed(2)})`);
  const slide = collide({ x: 3.0, z: 2 }, { x: 1.0, z: -0.3 }, solids);
  ok(Math.abs(slide.z - 1.7) < 1e-9, 'and slides along it');
  const ghost = collide({ x: -3.0, z: 0 }, { x: -1.0, z: 0 }, solids);
  ok(ghost.x < -3.9, 'an unbuilt (ghost) wall does not block');
  const jamb = collide({ x: 3.0, z: 0.4 }, { x: 1.0, z: 0 }, solids);
  ok(jamb.x < 3.6, 'the door jamb blocks a body that does not fit through');

  // Leaving A eastwards: the next cell, sharing A's east wall.
  const size = { width: 7.2, depth: 6 };
  const nb = spawnBounds(A, { x: 3.6 + T * 0.6, z: 0 }, [], size);
  ok(nb && Math.abs(nb.x0 - (3.6 + T)) < 1e-9 && Math.abs(nb.x1 - nb.x0 - 7.2) < 1e-9 && nb.z0 === A.bounds.z0 && nb.z1 === A.bounds.z1,
    'a spawned room is the next cell east, one wall thickness away, as deep as the room left');
  const diag = spawnBounds(A, { x: 3.8, z: 3.2 }, [], size);
  ok(diag && Math.abs(diag.x0 - (3.6 + T)) < 1e-9 && Math.abs(diag.z0 - (3 + T)) < 1e-9, 'leaving through a corner spawns the diagonal cell');
  ok(spawnBounds(A, { x: 0, z: 0 }, [], size) === null, 'nothing spawns while you are inside');
  // A kept room in the way: the spawned room is cut back, you stay inside, nothing overlaps.
  const Q = { id: 9, state: ghostRoom({ x0: 6, x1: 9, z0: -1, z1: 5 }, 3) };
  const cut = spawnBounds(A, { x: 3.8, z: -2 }, [Q], size);
  ok(cut && !clash(cut, Q.state.bounds) && inside({ bounds: cut }, { x: 3.9 + 0.1, z: -2 }),
    `a spawned room stops short of a room in the way (${cut && `${cut.x0.toFixed(2)}..${cut.x1.toFixed(2)} x ${cut.z0.toFixed(2)}..${cut.z1.toFixed(2)}`})`);
  const B = ghostRoom(nb, 3);
  ok(!clash(B.bounds, A.bounds), 'two rooms sharing a wall do not clash');

  // Shared walls and neighbours as constraints.
  const recA = { id: 1, state: A }, recB = { id: 2, state: B };
  const shB = sharedWalls(B, [recA]);
  ok(shB.west.length === 1 && shB.west[0].wall === 'east' && shB.north.length === 0, "B's west wall is A's east wall");
  const pulled = pullShared(B, [recA]);
  ok(pulled.walls.west.locked && pulled.walls.west.openings.length === 1 && pulled.walls.west.openings[0].a0 === door.a0,
    "B takes A's side of the shared wall: built, with the same door");
  ok(pullShared(pulled, [recA]) === pulled, 'pulling again changes nothing (same object)');
  const edited = cloneState(pulled);
  edited.walls.west.openings[0].a1 = 0.75;
  const pushed = pushShared(edited, [recA]);
  ok(pushed.length === 1 && pushed[0].state.walls.east.openings[0].a1 === 0.75 && A.walls.east.openings[0].a1 === door.a1,
    "an edit on B's side reaches A's side (as a new state; A's old state is untouched)");
  const envB = envFor(pulled, [recA]);
  ok(envB.shared.west && !envB.shared.east && envB.maxOut.east === Infinity && envB.maxOut.west === 0, 'env: the shared wall stays put, open ground is unlimited');
  // C two metres north of B: B's north wall may move out 2 m minus a wall.
  const C = { id: 3, state: ghostRoom({ x0: nb.x0 + 1, x1: nb.x0 + 4, z0: nb.z0 - 2 - 4, z1: nb.z0 - 2 }, 3) };
  const envBC = envFor(pulled, [recA, C]);
  ok(Math.abs(envBC.maxOut.north - (2 - T)) < 1e-9, `env: a wall stops a wall thickness short of the next room (${envBC.maxOut.north.toFixed(2)} m)`);
  const sB = cloneState(pulled);
  sB.env = envBC;
  const rW = wallMoveRange(sB, 'west'), rN = wallMoveRange(sB, 'north');
  ok(rW.dMin === 0 && rW.dMax === 0, 'edge editing: the shared wall cannot move');
  ok(Math.abs(rN.dMax - (2 - T)) < 1e-9, 'edge editing: the north wall stops before the next room');
  const spN = makeSpec(sB, 'north');
  ok(spN.dMax <= 2 - T + 1e-9 && makeSpec(sB, 'west').dMax === 0 && makeSpec(sB, 'west').dMin === 0, 'the search obeys the same limits');
  const roomy = search({ state: sB, wallId: 'north', cell: CELLS.find((c) => c.space > 0 && c.light === 0) ?? CELLS[0], seed: 3, amount: 10 });
  ok(roomy.top.every((o) => !clash(o.state.bounds, C.state.bounds) && !clash(o.state.bounds, A.bounds)),
    `a "Roomier" search never pushes a wall into a neighbour (${roomy.top.map((o) => o.state.bounds.z0.toFixed(2)).join(', ')})`);
  ok(cloneState(sB).env === sB.env, 'cloneState keeps the neighbours (env)');

  // Walking through a door makes it a doorway (the search keeps doorways).
  const marked = markDoorway(A, 'east', 0.1);
  ok(marked !== A && marked.walls.east.openings[0].type === 'doorway' && A.walls.east.openings[0].type === 'window', 'the opening you walked through becomes a doorway');
  ok(markDoorway(A, 'east', 2.5) === A, 'walking through solid wall marks nothing');
  ok(makeSpec(marked, 'east').fixed.length === 1, 'a doorway is fixed while the search works on its wall');
  ok(Math.abs(distanceTo(B, { x: 0, z: 0 }) - nb.x0) < 1e-9 && distanceTo(B, { x: nb.x0 + 1, z: 0 }) === 0, 'distance to a room footprint (for drawing only nearby rooms)');
}

section('Walkable world: walking between rooms (World)');
{
  const design = new Design();
  const world = new World(design);
  const step = (p, dx, dz, n = 60) => {
    for (let i = 0; i < n; i++) p = world.walk(p, { x: dx / n, z: dz / n }, 1 / 60);
    return p;
  };
  // An untouched start room: walking out through its ghost wall leaves nothing behind.
  let p = step({ x: 0, z: 0 }, 0, 5);
  ok(world.rooms.length === 1 && world.activeId !== 1 && design.state.bounds.z0 > 3, `walking out of the untouched start room swaps it for the next ghost cell (room ${world.activeId})`);
  p = step(p, 0, -6);
  ok(world.rooms.length === 1 && inside(design.state, p), 'and back: still one ghost room, around you');

  // Shape a room with a built east wall and a door, then walk through it.
  const w2 = new World(new Design());
  const d2 = w2.design;
  const s = cloneState(d2.state);
  s.walls.east = { locked: true, openings: [{ a0: -0.45, a1: 0.45, v0: 0, v1: 2.1, type: 'window' }] };
  d2.commit(s, { title: 'test' });
  ok(d2.state.env && d2.state.env.shared.east === false, 'a commit sets the env');
  const walk = (q, dx, dz, n = 60) => { for (let i = 0; i < n; i++) q = w2.walk(q, { x: dx / n, z: dz / n }, 1 / 60); return q; };
  let q = walk({ x: 3.0, z: 2 }, 2, 0);
  ok(q.x < 3.6 && w2.activeId === 1, 'solid built wall: you stay in room 1');
  q = walk({ x: 3.0, z: 0 }, 2, 0);
  const r2 = w2.active;
  ok(w2.activeId !== 1 && w2.rooms.length === 2 && q.x > 4, `through the door: a new ghost room ${w2.activeId} is the active one`);
  ok(d2.state.walls.west.locked && d2.state.walls.west.openings[0].type === 'doorway', "its west wall is room 1's east wall, with the doorway");
  ok(w2.rooms[0].state.walls.east.openings[0].type === 'doorway', 'room 1 persists behind you, its door now a doorway');
  ok(d2.state.env.shared.west && d2.undoStack.length === 0 && d2.history.length === 0, 'the new room has its own (empty) undo and history');
  // Shape the new room, walk back, then come back.
  const t = cloneState(d2.state);
  t.height = 3.3;
  d2.commit(t, { title: 'raise' });
  q = walk(q, -2, 0);
  ok(w2.activeId === 1 && d2.history.length === 1 && d2.history[0].title === 'test', 'walking back: room 1 is active again, with its own history');
  q = walk(q, 2, 0);
  ok(w2.activeId === r2.id && d2.state.height === 3.3, 'and room 2 kept its shape');
  // Undo in room 2 brings it back to untouched; leaving it then drops it.
  d2.undo();
  q = walk(q, -2, 0);
  ok(w2.activeId === 1 && w2.rooms.length === 1, 'an untouched ghost room vanishes once you leave it');
  const msg = w2.worldMessage();
  ok(msg.type === 'world' && msg.rooms.length === 1 && msg.rooms[0].walls.east.openings[0].type === 'doorway', 'the world message lists the rooms in place');
  ok(!('env' in d2.designMessage().state), 'the design message is unchanged (no env)');
  ok(d2.openingsMessage().type === 'openings', 'the openings message is unchanged');
}

// ======================================================= walk-through world: seamless (begin)
// Phantom cells (drawn ahead of you) are exactly the rooms you walk into, shared walls are drawn
// once, undo can't grow a room into its neighbour, a random walk never breaks the world.
section('Walkable world: phantoms, seams, undo, a random walk');
{
  const Wd = await import('../src/generate/world.js');
  const { apertures } = await import('../src/sunlight.js');
  const T = WALL_T;
  const walker = (world) => (p, dx, dz, n = 60) => {
    for (let i = 0; i < n; i++) p = world.walk(p, { x: dx / n, z: dz / n }, 1 / 60);
    return p;
  };

  // Through a door: the phantom beyond it is the room that spawns, wall for wall.
  const w = new World(new Design());
  const d = w.design;
  const s = cloneState(d.state);
  s.walls.east = { locked: true, openings: [{ a0: -0.45, a1: 0.45, v0: 0, v1: 2.1, type: 'window' }, { a0: 1.2, a1: 2.2, v0: 0.9, v1: 2.1, type: 'window' }] };
  d.commit(s, { title: 'door' });
  const ph = w.phantoms({ x: 2.8, z: 0.1 });
  const pe = ph.find((c) => c.wall === 'east');
  ok(pe && ph.every((c) => c.owner === 1), `a phantom cell beyond the door (and one per unbuilt wall: ${ph.map((c) => c.wall).join(', ')})`);
  ok(ph.every((a, i) => ph.every((b, j) => i === j || !clash(a.state.bounds, b.state.bounds))), 'phantoms never overlap');
  let p = walker(w)({ x: 2.8, z: 0 }, 2, 0);
  const st = d.state;
  ok(w.activeId !== 1 && Wd.sameBounds(st.bounds, pe.state.bounds), 'walking through, the room you enter is the phantom you saw');
  ok(JSON.stringify(st.walls.west.openings.map((o) => [o.a0, o.a1, o.v0, o.v1])) === JSON.stringify(pe.state.walls.west.openings.map((o) => [o.a0, o.a1, o.v0, o.v1]))
    && st.walls.west.locked === pe.state.walls.west.locked && JSON.stringify(st.env.spans) === JSON.stringify(pe.state.env.spans),
    "its shared wall and neighbours are the phantom's (same openings, same shared stretch)");
  // Each side draws half the reveal of a shared opening; others are full depth.
  const r0 = w.rooms.find((x) => x.id === 1).state;
  const a1 = apertures(st), a0 = apertures({ ...r0, env: Wd.envFor(r0, [{ id: w.activeId, state: st }]) }); // as worldLight draws it
  ok(a1.length === 2 && a1.every((a) => Math.abs(a.depth - T / 2) < 1e-9) && a0.filter((a) => a.face === 1).every((a) => Math.abs(a.depth - T / 2) < 1e-9),
    'a shared wall\'s reveals are drawn half deep from each side (never twice)');
  ok(apertures(s).length === 2 && apertures(s).every((a) => a.depth === T), 'a lone room draws its reveals full depth');
  // Phantoms next to a room count as shared for drawing only (withSpans): maxOut untouched.
  const lone = cloneState(s);
  lone.env = Wd.envFor(lone, []);
  const drawn = Wd.withSpans(lone, [pe].map((c) => ({ state: { ...c.state, bounds: { ...c.state.bounds, x0: lone.bounds.x1 + T, x1: lone.bounds.x1 + T + 7.2 } } })));
  ok(drawn !== lone && drawn.env.shared.east && drawn.env.maxOut.east === Infinity && !lone.env.shared.east, 'a wall next to a phantom is drawn as shared; the search still sees open ground');
  ok(Wd.withSpans(lone, []) === lone, 'no phantoms: the same state');

  // Out through an unbuilt wall of an untouched room: the next cell is the phantom, and the
  // room you left (dropped) is a phantom of the new one, in the same place.
  const g = new World(new Design());
  const before = { ...g.design.state.bounds };
  const pg = g.phantoms({ x: 3.2, z: 0 }).find((c) => c.wall === 'east');
  walker(g)({ x: 3.2, z: 0 }, 1, 0, 30);
  ok(g.rooms.length === 1 && Wd.sameBounds(g.design.state.bounds, pg.state.bounds), 'through an unbuilt wall you enter the phantom cell');
  ok(g.phantoms({ x: 4.1, z: 0 }).some((c) => Wd.sameBounds(c.state.bounds, before)), 'the untouched room you left is a phantom right behind you');

  // Openings above a lower room's ceiling (from a taller neighbour) are cut off on its side.
  const lo = createState({ height: 2.7 });
  lo.walls.north.openings = [{ a0: 0, a1: 1, v0: 0.9, v1: 3.2, type: 'window' }, { a0: 2, a1: 3, v0: 2.8, v1: 3.4, type: 'window' }];
  const vis = Wd.openingsIn(lo, 'north');
  ok(vis.length === 1 && vis[0].v1 === 2.7 && lo.walls.north.openings[0].v1 === 3.2, 'a shared opening is drawn only up to this room\'s ceiling (data untouched)');

  // Undo may not grow a room into a room built next to it since.
  const u = new World(new Design());
  const ud = u.design;
  const small = cloneState(ud.state);
  small.bounds.x1 = 1.2; // east wall pulled in 2.4 m
  ud.commit(small, { title: 'smaller' });
  let q = walker(u)({ x: 0.5, z: 0 }, 1.5, 0); // out through the (unbuilt) east wall
  const nb = ud.state;
  ok(u.activeId !== 1 && nb.bounds.x0 > 1.2, `a room spawned where the larger room was (x ${nb.bounds.x0.toFixed(2)})`);
  const shaped = cloneState(nb);
  shaped.height = 3.3;
  ud.commit(shaped, { title: 'raise' });
  q = walker(u)(q, -1.5, 0);
  ok(u.activeId === 1, 'back in room 1');
  const undone = ud.undo();
  ok(undone?.blocked && ud.state.bounds.x1 === 1.2 && ud.undoStack.length === 1, 'undo is refused while the older, larger room would run into the new one');

  // A random walk through a world with built rooms: never lost, never overlapping, shared walls agree.
  const r = new World(new Design());
  const rd = r.design;
  const rs = cloneState(rd.state);
  rs.walls.south = { locked: true, openings: [{ a0: -0.5, a1: 0.5, v0: 0, v1: 2.2, type: 'door' }] };
  rs.walls.west = { locked: true, openings: [] };
  rd.commit(rs, { title: 'r' });
  let rp = { x: 0, z: 0 }, lost = 0, overlap = 0, disagree = 0, spawned = 0, kept = 0;
  seed = 777;
  for (let k = 0; k < 400; k++) {
    const ang = rnd() * Math.PI * 2, len = rnd() * 4;
    const id0 = r.activeId;
    rp = walker(r)(rp, Math.cos(ang) * len, Math.sin(ang) * len, 40);
    if (r.activeId !== id0) spawned++;
    if (!Wd.inside(rd.state, rp, WALK.pad + 0.06)) lost++;
    // Now and then shape the room you are in (so rooms are kept).
    if (k % 37 === 5) {
      const t = cloneState(rd.state);
      t.walls.north.locked = !t.walls.north.locked;
      rd.commit(t, { title: `k${k}` });
      kept++;
    }
    const all = r.rooms.map((x) => ({ id: x.id, state: r.stateOf(x) }));
    for (let i = 0; i < all.length; i++) for (let j = i + 1; j < all.length; j++) if (clash(all[i].state.bounds, all[j].state.bounds)) overlap++;
    for (const a of all) {
      const sh = sharedWalls(a.state, all.filter((b) => b.id !== a.id));
      for (const id of WALLS) for (const x of sh[id]) {
        const b = all.find((o) => o.id === x.id).state.walls[x.wall];
        if (b.locked !== a.state.walls[id].locked) disagree++;
      }
    }
  }
  ok(lost === 0, `400 random walks (${spawned} room changes, ${r.rooms.length} rooms kept): you are always in the room on screen (${lost} lost)`);
  ok(overlap === 0, `no two rooms ever overlap (${overlap})`);
  ok(disagree === 0, `both sides of every shared wall agree on built / unbuilt (${disagree})`);
}
// ======================================================= walk-through world: seamless (end)

// ======================================================= feel dial: picks change only what they ask (start)
// A pick changes what it is about and nothing else; the amount scales the
// change; the dashed ghost runs through the pointer; the "how" refinements
// bias the lever. (Imports are local so this section stands on its own.)
{
  const { refinementsFor } = await import('../src/generate/search.js');
  const { caption } = await import('../src/generate/describe.js');
  const { GHOST_LO, RES } = await import('../src/generate/feelField.js');
  const cell = (id) => CELLS.find((c) => c.id === id);
  const size = (s) => JSON.stringify([s.bounds, s.height]);
  const dfStep = (a, b) => Math.abs(Math.log((a + 0.3) / (b + 0.3))); // in log daylight (one light step = log 1.6)
  const blank = createState();
  const lived = cloneState(blank); // light from a built wall, a window on the wall being edited
  lived.walls.south.openings.push({ a0: -1.5, a1: 1.5, v0: 0.9, v1: 2.4, type: 'window' });
  lived.walls.south.locked = true;
  lived.walls.east.openings.push({ a0: -1, a1: 0.5, v0: 1.0, v1: 2.3, type: 'window' });
  const cases = [['blank room', blank, 'north'], ['room with two windows', lived, 'east'], ['room with two windows', lived, 'ceiling']];

  section('Feel picks: pure Brighter / Dimmer hold the room size');
  for (const [label, st, target] of cases) {
    for (const id of ['bright', 'dim']) {
      let moved = 0, n = 0;
      for (const amount of [1, 5, 10]) for (let seed = 1; seed <= 4; seed++) {
        const r = search({ state: st, wallId: target, cell: cell(id), seed, amount });
        for (const o of r.top) { n++; if (size(o.state) !== size(st)) moved++; }
      }
      ok(moved === 0, `${id.padEnd(6)} on the ${target} (${label}), amounts 1 / 5 / 10, 4 seeds: walls and ceiling stay (${moved} of ${n} options moved them)`);
    }
  }

  section('Feel picks: pure Roomier / Cozier hold the daylight, and move the right way');
  for (const [label, st, target] of cases) {
    const df0 = daylight(st).avg;
    for (const id of ['roomy', 'cozy']) {
      let worst = 0, wrongWay = 0, n = 0;
      const s = cell(id).space;
      for (const amount of [3, 10]) for (let seed = 1; seed <= 3; seed++) {
        const r = search({ state: st, wallId: target, cell: cell(id), seed, amount });
        for (const o of r.top) {
          n++;
          if (o.match >= 0.6) worst = Math.max(worst, dfStep(o.df, df0));
          const d = o.ph.d ?? 0, dh = o.state.height - st.height;
          if (d * s < -1e-6 || dh * s < -1e-6) wrongWay++;
        }
      }
      ok(worst <= 0.12, `${id.padEnd(5)} on the ${target} (${label}): daylight holds within ${(worst / Math.log(1.6) * 100).toFixed(0)} % of a light step (limit 25 %)`);
      ok(wrongWay === 0, `${id.padEnd(5)} on the ${target}: no wall moves or ceiling change against the pick (${wrongWay} of ${n})`);
    }
  }
  {
    // New take: both feels hold, the arrangement changes.
    const r = search({ state: lived, wallId: 'east', cell: cell('same'), seed: 2 });
    const df0 = daylight(lived).avg, v0 = space(lived).volume;
    ok(r.top.every((o) => dfStep(o.df, df0) <= Math.log(1.6) * 0.5 && Math.abs(Math.log(o.volume / v0)) <= Math.log(1.25) * 0.5),
      `new take keeps daylight and volume within half a step (${r.top.map((o) => `"${o.caption}"`).join(', ')})`);
  }

  section('Feel picks: a bigger amount never makes a smaller change');
  {
    const median = (xs) => xs.sort((a, b) => a - b)[Math.floor(xs.length / 2)];
    const change = (st, target, id, amount, f) => median([1, 2, 3].map((seed) => f(search({ state: st, wallId: target, cell: cell(id), seed, amount }).top[0])));
    for (const [st, target, id, f, what] of [
      [blank, 'north', 'bright', (o) => dfStep(o.df, 0), 'daylight'],
      [lived, 'east', 'bright', (o) => dfStep(o.df, daylight(lived).avg), 'daylight'],
      [lived, 'east', 'roomy', (o) => Math.log(o.volume / space(lived).volume), 'volume'],
      [lived, 'ceiling', 'cozy', (o) => -Math.log(o.volume / space(lived).volume), 'volume'],
    ]) {
      const c = [1, 3, 5, 7, 10].map((a) => change(st, target, id, a, f));
      // (A step may land a hair short of the one before where the target is out
      // of reach: allow a tenth of a light step / a fifth of a space step.)
      const mono = c.every((x, i) => i === 0 || x >= c[i - 1] - 0.045);
      ok(mono && c[4] > c[0], `${id} on the ${target}: ${what} change grows with the amount (${c.map((x) => x.toFixed(2)).join(' / ')})`);
    }
  }

  section('Feel picks: the optional "how" biases the lever, never the feel');
  {
    const ids = (cl, spec) => refinementsFor(cl, spec).map((x) => x.label).join(' / ');
    const wallSpec = search({ state: lived, wallId: 'east', cell: cell('roomy'), seed: 1 }).spec;
    const ceilSpec = search({ state: lived, wallId: 'ceiling', cell: cell('roomy'), seed: 1 }).spec;
    ok(ids(cell('roomy'), wallSpec) === 'Taller / Deeper' && ids(cell('cozy'), search({ state: lived, wallId: 'east', cell: cell('cozy'), seed: 1 }).spec) === 'Lower / Closer',
      'Roomier offers Taller / Deeper, Cozier Lower / Closer (on a wall that can do both)');
    ok(ids(cell('bright'), wallSpec) === 'Even / Dramatic' && ids(cell('roomy'), ceilSpec) === '' && ids(cell('same'), wallSpec) === '',
      'Brighter offers Even / Dramatic; a ceiling Roomier and the new take offer none');
    for (const [refine, rule] of [['height', (rw, rh) => rw <= rh], ['wall', (rw, rh) => rh <= rw]]) {
      let bad = 0, n = 0;
      for (const id of ['roomy', 'bright-roomy']) for (let seed = 1; seed <= 3; seed++) {
        const r = search({ state: lived, wallId: 'east', cell: cell(id), seed, amount: 6, refine });
        for (const o of r.top) {
          n++;
          if (!rule(Math.abs(o.ph.d) / r.spec.L0, Math.abs(o.ph.h - r.spec.h0) / r.spec.h0)) bad++;
        }
        if (r.refine !== refine || r.top[0].match < 0.8) bad++;
      }
      ok(bad === 0, `"${refine}": every option makes the space mostly that way, and still hits the feel (${bad} of ${n} off)`);
    }
    const r = search({ state: lived, wallId: 'east', cell: cell('bright'), seed: 1, refine: 'height' });
    ok(r.refine === null, 'a refinement the pick does not offer is ignored');
    const spread = (o) => (o.ph.windows.length ? (o.ph.windows.at(-1).u1 - o.ph.windows[0].u0) / r.spec.len : 0);
    const mean = (refine) => {
      let s = 0;
      for (let seed = 1; seed <= 3; seed++) for (const o of search({ state: lived, wallId: 'east', cell: cell('bright'), seed, amount: 6, refine }).top) s += spread(o);
      return s / 9;
    };
    const ev = mean('even'), dr = mean('dramatic');
    ok(ev > dr + 0.1, `Even spreads the windows out more than Dramatic (${ev.toFixed(2)} vs ${dr.toFixed(2)} of the wall)`);
    const counts = (refine) => search({ state: lived, wallId: 'east', cell: cell('bright'), seed: 2, amount: 6, refine }).top.map((o) => o.ph.windows.length);
    ok(counts('even').every((n) => n >= 2) && counts('dramatic').every((n) => n === 1),
      `Even lights from several openings, Dramatic from one (${counts('even').join(', ')} vs ${counts('dramatic').join(', ')} windows)`);
    ok(cellTitle(cell('roomy'), 'height') === 'Roomier · taller' && cellTitle(cell('cozy'), 'wall') === 'Cozier · closer', 'the history title carries the "how"');
  }

  section('Feel dial: the ghost runs through the pointer');
  {
    const reach = new Float32Array(RES).map((_, i) => 0.2 + 0.6 * Math.max(0, Math.cos((2 * Math.PI * i) / RES - Math.PI / 4)) ** 2);
    const R = (v) => DIAL_R.ZERO + v * (DIAL_R.MAX - DIAL_R.ZERO);
    let worst = 0, far = 0;
    for (const c of CELLS) {
      if (!c.light && !c.space) continue;
      const k = Math.round(((Math.atan2(c.space, c.light) / (2 * Math.PI)) * RES + RES)) % RES;
      for (const rho of [DIAL_R.IN, 0.3, 0.5, 0.7, DIAL_R.MAX]) {
        const g = ghostReach(reach, c, null, rho);
        for (let j = -RES / 16; j <= RES / 16; j++) worst = Math.max(worst, Math.abs(R(g[(k + j + RES) % RES]) - rho)); // across the sector
        const away = (k + RES / 2) % RES; // the opposite side keeps its shape
        far = Math.max(far, Math.abs(g[away] - reach[away]));
      }
    }
    ok(worst < 1e-5, `across the hovered sector the ghost is the amount arc, in or out (off by ${worst.toExponential(1)} dial units)`);
    ok(far < 1e-6, 'opposite the pick the ghost is the current contour');
    ok(GHOST_LO * (DIAL_R.MAX - DIAL_R.ZERO) + DIAL_R.ZERO <= DIAL_R.IN + 1e-9, 'the ghost can come in to the hollow (amount 1)');
    const tipAt = (a) => R(ghostReach(reach, cell('bright'), a)[0]);
    ok(Math.abs(tipAt(1) - amountRadius(1)) < 1e-6 && Math.abs(tipAt(7.3) - amountRadius(7.3)) < 1e-6, 'without a radius it sits on the amount ring, continuously');
  }

  section('Feel dial: captions');
  {
    const spec = makeSpec(createState(), 'north');
    ok(caption(spec, { d: 0.15, h: spec.h0, windows: [] }) === 'Pushed out 0.15 m · solid wall', 'a 15 cm move reads "0.15 m", not "0.1 m"');
  }
}
// ======================================================= feel dial: picks change only what they ask (end)

// ================================================== opening systems (src/openings)
section('Opening systems: screens, fins, louvers, kinetic panels, waffle grids');
{
  const R = (() => { let s = 777; return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296); })();
  const sizes = [[0.3, 0.6], [1.2, 0.75], [2.4, 1.6], [0.5, 1.5]]; // half widths x half heights: small to large
  let finite = true, intoRoom = 0, outside = 0, empty = 0, builds = 0;
  for (const [id, sys] of Object.entries(SYSTEMS)) {
    for (const sky of [false, true]) {
      if (sky ? !sys.sky : !sys.wall) continue;
      for (const [a, b] of sizes) {
        for (let k = 0; k < 12; k++) {
          const g = Object.fromEntries(sys.genes.map(([gid]) => [gid, k < 2 ? k : R()])); // the corners (all 0, all 1) and random ones
          const ctx = { a, b, T: 0.3, sky, seed: k + 1, sun: [R() - 0.5, R(), -R()], eye: [R() * 4 - 2, R() * 3 - 1.5, 1 + R() * 3] };
          const m = build({ system: id, g }, ctx);
          builds++;
          if (!m.pos.length) empty++;
          for (let i = 0; i < m.pos.length; i += 3) {
            const x = m.pos[i], y = m.pos[i + 1], z = m.pos[i + 2];
            if (!Number.isFinite(x + y + z)) { finite = false; continue; }
            if (z > 0.02) intoRoom++;
            if (Math.abs(x) > a + 0.7 || Math.abs(y) > b + 0.7 || z < -1.2) outside++;
          }
        }
      }
    }
  }
  ok(finite && empty === 0, `every system builds for every opening size (${builds} builds, none empty, no bad numbers)`);
  ok(intoRoom === 0, `no system ever comes into the room: it stays in the wall's thickness and outside (${intoRoom} points inside)`);
  ok(outside === 0, `every system stays at its opening (${outside} points far off)`);
  // Mutation: genes stay in range, systems fit where they are (no fins in a skylight, no waffle in a wall).
  let inRange = true, fits = true, switched = 0;
  for (const sky of [false, true]) {
    let gen = freshGenome(sky, R);
    for (let k = 0; k < 300; k++) {
      const next = mutateSystem(gen, sky, R);
      if (next.system !== gen.system) switched++;
      gen = next;
      if (!systemsFor(sky).includes(gen.system)) fits = false;
      if (Object.values(gen.g).some((v) => !(v >= 0 && v <= 1))) inRange = false;
      if (SYSTEMS[gen.system].genes.some(([gid]) => !(gid in gen.g))) inRange = false;
    }
  }
  ok(inRange && fits, '600 generations of mutation: every gene stays 0..1, and every opening only takes up systems that fit it');
  ok(switched > 20 && switched < 200, `now and then an opening takes up another system (${switched} times in 600 generations)`);
}

// ================================================== the "3 rooms" button (generate/demo.js)
section('Three random rooms (the "3 rooms" button)');
{
  // 200 different layouts, each checked like a room you built by hand.
  const R = (() => { let s = 4242; return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296); })();
  let overlap = 0, built = 0, sharedOk = 0, mirroredOk = 0, limitsOk = 0, apartOk = 0, skyOk = 0, windowed = 0, facing = 0, sizes = new Set();
  const N = 200;
  for (let n = 0; n < N; n++) {
    const states = demoRooms(R);
    const rooms = states.map((state, i) => ({ id: i + 1, state }));
    for (let i = 0; i < 3; i++) for (let j = i + 1; j < 3; j++) if (clash(states[i].bounds, states[j].bounds)) overlap++;
    if (states.every((s) => s.ceilingLocked && WALLS.every((id) => s.walls[id].locked))) built++;
    const shared = sharedWalls(states[0], rooms.slice(1));
    if (shared.east.length === 1 && shared.south.length === 1) sharedOk++;
    let mirrored = 0;
    for (const [id, list] of Object.entries(shared)) {
      for (const { id: other, wall } of list) {
        const mine = states[0].walls[id].openings.filter((o) => o.type === 'doorway');
        const theirs = rooms.find((r) => r.id === other).state.walls[wall].openings.filter((o) => o.type === 'doorway');
        if (mine.some((o) => theirs.some((t) => Math.abs(t.a0 - o.a0) < 1e-9 && Math.abs(t.a1 - o.a1) < 1e-9 && isPassable(o)))) mirrored++;
      }
    }
    if (mirrored === 2) mirroredOk++;
    let lim = true, apart = true, sky = true;
    for (const s of states) {
      sizes.add(`${(s.bounds.x1 - s.bounds.x0).toFixed(2)}x${(s.bounds.z1 - s.bounds.z0).toFixed(2)}x${s.height.toFixed(2)}`);
      const W = s.bounds.x1 - s.bounds.x0, D = s.bounds.z1 - s.bounds.z0;
      if (W < LIMITS.dimMin || W > LIMITS.dimMax || D < LIMITS.dimMin || D > LIMITS.dimMax || s.height < LIMITS.hMin - 1e-9 || s.height > LIMITS.hMax + 1e-9) lim = false;
      for (const id of WALLS) {
        const f = wallFrame(s, id);
        const uv = s.walls[id].openings.map((o) => openingUV(f, o)).sort((p, q) => p[0] - q[0]);
        for (const [u0, v0, u1, v1] of uv) {
          if (u0 < LIMITS.corner - 1e-6 || u1 > f.length - LIMITS.corner + 1e-6 || v1 > s.height - LIMITS.headGap + 1e-6 || v0 < 0 || v1 - v0 < LIMITS.minWin - 1e-6 || u1 - u0 < 0.3) lim = false;
        }
        for (let k = 1; k < uv.length; k++) if (uv[k][0] < uv[k - 1][2] + LIMITS.gap - 1e-6) apart = false;
      }
      const sk = s.ceiling.openings;
      if (sk.length > 2) sky = false;
      for (const o of sk) if (o.x0 < s.bounds.x0 + 0.3 || o.x1 > s.bounds.x1 - 0.3 || o.z0 < s.bounds.z0 + 0.3 || o.z1 > s.bounds.z1 - 0.3) sky = false;
      if (WALLS.some((id) => s.walls[id].openings.some((o) => o.type === 'window'))) windowed++;
      // No window looks straight at another room: the 2 m behind it are outside.
      for (const id of WALLS) {
        const f = wallFrame(s, id);
        for (const o of s.walls[id].openings) {
          if (o.type !== 'window') continue;
          const [u0, , u1] = openingUV(f, o);
          const pts = [[u0, 0], [u1, 0], [u0, 2], [u1, 2]].map(([u, d]) => [f.origin[0] + f.u[0] * u - f.normal[0] * d, f.origin[2] + f.u[2] * u - f.normal[2] * d]);
          const box = { x0: Math.min(...pts.map((q) => q[0])), x1: Math.max(...pts.map((q) => q[0])), z0: Math.min(...pts.map((q) => q[1])), z1: Math.max(...pts.map((q) => q[1])) };
          if (states.some((other) => other !== s && box.x1 > other.bounds.x0 + 1e-6 && box.x0 < other.bounds.x1 - 1e-6 && box.z1 > other.bounds.z0 + 1e-6 && box.z0 < other.bounds.z1 - 1e-6)) facing++;
        }
      }
    }
    if (lim) limitsOk++;
    if (apart) apartOk++;
    if (sky) skyOk++;
  }
  ok(overlap === 0, `${N} random layouts: rooms never overlap (shared walls one wall thickness apart)`);
  ok(built === N, 'every wall and ceiling is built, every time');
  ok(sharedOk === N && mirroredOk === N, `the first room always shares a wall with each of the others, with a walkable doorway on both sides (${mirroredOk} / ${N})`);
  ok(limitsOk === N, `every room and opening stays within the app's limits (sizes, corners, ceiling gap) (${limitsOk} / ${N})`);
  ok(apartOk === N, `openings on a wall keep their gap (${apartOk} / ${N})`);
  ok(skyOk === N, `at most two skylights, clear of the walls (${skyOk} / ${N})`);
  ok(windowed === N * 3, 'every room has at least one window');
  ok(facing === 0, `no window opens onto another room behind it (${facing} found)`);
  ok(sizes.size > N * 2.5, `the rooms really are different (${sizes.size} different room sizes in ${N * 3} rooms)`);
  // Loaded into a world: three kept rooms, the first one active.
  const d = new Design();
  const w = new World(d);
  w.load(demoRooms(R));
  ok(w.rooms.length === 3 && w.rooms.every((r) => w.isKept(r)) && d.state === w.rooms[0].state, 'loaded into the world: three kept rooms, standing in the first');
}

// ------------------------------------------------------------ materials
section('Materials: reflectance changes the daylight score; old rooms score as before');
{
  const { MATERIALS, MATERIAL_IDS, SURFACES, tint, withMaterial } = await import('../src/generate/materials.js');
  const { reflectances } = await import('../src/generate/metrics.js');
  const lit = () => {
    const s = createState();
    s.walls.north.openings.push(openingFromUV(wallFrame(s, 'north'), 2, 0.9, 4.4, 2.4));
    return s;
  };
  const all = (mat) => { const s = lit(); s.materials = withMaterial(null, SURFACES, mat); return s; };
  const plain = lit();
  const R0 = reflectances(plain);
  ok(R0.avg === 0.5 && R0.fw === 0.3 && R0.cw === 0.7, 'a room with no materials uses exactly the original reflectances (0.5 / 0.3 / 0.7)');
  const empty = lit(); empty.materials = {};
  ok(Math.abs(daylight(empty).avg - daylight(plain).avg) < 1e-9, 'an empty materials map scores exactly like no materials');
  const df = Object.fromEntries(MATERIAL_IDS.map((id) => [id, daylight(all(id)).avg]));
  const base = daylight(plain).avg;
  ok(df.drywall > base && df.brick < base, `white drywall is brighter than the neutral room, brick darker (${df.drywall.toFixed(2)} / ${base.toFixed(2)} / ${df.brick.toFixed(2)} % DF)`);
  ok(df.drywall > df.mycelium && df.mycelium > df.clt && df.clt > df.brick, 'same windows: drywall > mycelium > CLT > brick');
  const sorted = [...MATERIAL_IDS].sort((a, b) => MATERIALS[a].rho - MATERIALS[b].rho);
  ok(sorted.every((id, i) => i === 0 || df[id] >= df[sorted[i - 1]] - 1e-9), 'daylight rises with reflectance, material by material');
  const brickWall = lit(); brickWall.materials = { south: 'brick' };
  ok(daylight(brickWall).avg < base && daylight(brickWall).avg > df.brick, 'one brick wall darkens the room, but less than an all-brick room');
  // The sky component is untouched: only the reflected part changes.
  const d0 = daylight(plain), d1 = daylight(all('brick'));
  ok(Math.abs((d0.max - d0.irc) - (d1.max - d1.irc)) < 1e-9, 'materials change only the reflected component, not the sky seen through the windows');
  // Copies.
  const c = cloneState(all('timber'));
  ok(c.materials.north === 'timber', 'cloneState keeps the materials');
  c.materials.north = 'steel';
  const src = all('timber');
  ok(cloneState(src).materials !== src.materials, 'cloneState copies the materials map (no shared edits)');
  // The search keeps them (its options are built from cloned states).
  const rs = search({ state: all('brick'), wallId: 'north', cell: CELLS[5], seed: 3 });
  ok(rs.top.length > 0 && rs.top.every((t) => t.state.materials?.east === 'brick'), 'every search option keeps the room\'s materials');
  // Tints: in range, and lighter materials are drawn lighter.
  const L = (id) => { const [r, g, b] = tint(MATERIALS[id]); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
  ok(MATERIAL_IDS.every((id) => tint(MATERIALS[id]).every((v) => v >= 0 && v <= 1)), 'every tint is a valid colour');
  ok(L('drywall') > L('clt') && L('clt') > L('concrete') && L('concrete') > L('brick'), 'drawn lighter in the order they reflect: drywall > CLT > concrete > brick');
  // A step like any other: undo, history, exchange.
  const d = new Design();
  const e1 = d.setMaterial(['north'], 'brick', 'North wall · Brick');
  ok(e1?.kind === 'material' && d.state.materials.north === 'brick' && d.history.length === 1, 'setting a material is a step in the history');
  ok(d.setMaterial(['north'], 'brick', 'again') === null, 'setting the same material again changes nothing');
  d.setMaterial(['north', 'east', 'south', 'west'], 'clt', 'All walls · CLT');
  const msg = d.designMessage();
  ok(msg.materials.surfaces.east.id === 'clt' && msg.materials.surfaces.floor === null && msg.state.materials.west === 'clt', 'design.json carries each surface\'s material');
  d.undo();
  ok(d.state.materials.north === 'brick' && !d.state.materials.east, 'undo puts the previous materials back');
  d.setMaterial(['north'], null, 'North wall · none');
  ok(!d.state.materials, 'taking the last material off leaves a plain room');
}

// ------------------------------------------------------------ climate
section('Climate: each material scored on how well it suits the site');
{
  const { MATERIAL_IDS, CLIMATE_IDS, PROPS, climateFit, roomFit, withMaterial, SURFACES } = await import('../src/generate/materials.js');
  ok(MATERIAL_IDS.every((id) => PROPS[id]), 'every material has thermal properties');
  ok(CLIMATE_IDS.every((c) => MATERIAL_IDS.every((id) => { const f = climateFit(id, c); return f.score >= 0 && f.score <= 1 && f.good; })), 'every fit is a score 0..1 with a reason');
  const rank = (c) => [...MATERIAL_IDS].sort((a, b) => climateFit(b, c).score - climateFit(a, c).score);
  const top = (c, n = 3) => rank(c).slice(0, n);
  const bottom = (c, n = 3) => rank(c).slice(-n);
  ok(top('hotDry').includes('earth') && top('hotDry').includes('stone'), `hot-dry favours heavy walls: ${top('hotDry').join(', ')}`);
  ok(top('hotHumid').includes('bamboo') && bottom('hotHumid').some((id) => ['earth', 'stone', 'concrete'].includes(id)), `hot-humid favours light, breathable walls: ${top('hotHumid').join(', ')}`);
  ok(top('cold').includes('hempcrete') && top('cold').includes('mycelium') && rank('cold').at(-1) === 'steel', `cold favours insulation, steel last: ${top('cold').join(', ')}`);
  ok(climateFit('earth', 'hotDry').good.includes('thermal mass') && climateFit('steel', 'cold').poor === 'little insulation', 'the reasons name the property that decides');
  const s = createState();
  ok(roomFit(s, 'cold') === null, 'a room with no materials has no climate fit');
  s.materials = withMaterial(null, SURFACES, 'hempcrete');
  ok(Math.abs(roomFit(s, 'cold').score - climateFit('hempcrete', 'cold').score) < 1e-9, 'an all-hempcrete room fits exactly like hempcrete');
  s.materials = { north: 'steel', floor: 'hempcrete' };
  const r = roomFit(s, 'cold');
  ok(r.score > climateFit('steel', 'cold').score && r.score < climateFit('hempcrete', 'cold').score, 'mixed surfaces average by area');
  const d = new Design();
  d.climate = 'hotDry';
  d.setMaterial(['north'], 'earth', 'North wall · Rammed earth');
  const m = d.designMessage();
  ok(m.climate.id === 'hotDry' && m.climate.surfaces.north.band === 'Good' && m.climate.roomFit && m.climate.surfaces.east === null, 'design.json carries the climate and each surface\'s fit');
}

// ------------------------------------------------------------ Grasshopper
section('Grasshopper: openings.json carries each surface\'s material, thickness and colour');
{
  const { THICKNESS, MATERIAL_IDS } = await import('../src/generate/materials.js');
  ok(MATERIAL_IDS.every((id) => THICKNESS[id] > 0.05 && THICKNESS[id] < 0.6), 'every material has a plausible wall thickness');
  const d = new Design();
  const before = d.openingsMessage();
  ok(Object.values(before.materials).every((v) => v === null) && before.climate.id === 'temperate', 'no materials: every surface null (Grasshopper keeps its own wall)');
  ok(['type', 'room', 'units', 'frame', 'openings', 'skylights'].every((k) => k in before), 'the original keys are all still there');
  d.climate = 'cold';
  d.setMaterial(['north', 'east'], 'brick', 'Brick');
  d.setMaterial(['floor'], 'clt', 'CLT');
  const o = d.openingsMessage();
  const n = o.materials.north;
  ok(n.name === 'Brick' && n.thickness === THICKNESS.brick && n.reflectance === 0.2, 'a surface\'s material, reflectance and thickness');
  ok(n.color.length === 3 && n.color.every((c) => Number.isInteger(c) && c >= 0 && c <= 255), 'its colour in sRGB 0..255 for Rhino');
  ok(n.fit.band && o.climate.name === 'Cold' && o.materials.south === null && o.materials.floor.name === 'CLT', 'climate fit per surface, and untouched surfaces stay null');
}

// ------------------------------------------------------------ finish lever
section('The search may refinish the wall: a light lever, used with restraint');
{
  const { MATERIALS, withMaterial, climateFit } = await import('../src/generate/materials.js');
  const { finishRho } = await import('../src/generate/genome.js');
  const { score } = await import('../src/generate/search.js');
  const cell = (id) => CELLS.find((c) => c.id === id);
  const room = createState();
  room.walls.south.openings.push({ a0: -1.5, a1: 1.5, v0: 0.9, v1: 2.4, type: 'window' });
  room.materials = withMaterial(null, ['north', 'east', 'south', 'west'], 'concrete');
  const runs = (id, n = 3, extra = {}) => {
    const out = [];
    for (const wall of ['north', 'east']) for (let seed = 1; seed <= n; seed++) out.push(search({ state: room, wallId: wall, cell: cell(id), seed, ...extra }));
    return out;
  };
  const finishes = (rs) => rs.flatMap((r) => r.top.filter((o) => o.ph.mat).map((o) => ({ r, o })));

  const space = finishes([...runs('roomy'), ...runs('cozy')]);
  ok(space.length === 0, `a pure space pick never refinishes the wall (${space.length} did)`);
  const lighter = finishes([...runs('bright', 3, { amount: 1 }), ...runs('bright')]);
  const darker = finishes(runs('dim'));
  ok(lighter.every(({ r, o }) => finishRho(r.spec, o.ph.mat) > finishRho(r.spec, null)) && darker.every(({ r, o }) => finishRho(r.spec, o.ph.mat) < finishRho(r.spec, null)),
    `Brighter only ever lightens the finish, Dimmer only darkens it (${lighter.length} + ${darker.length} refinished)`);
  const all = [...lighter, ...darker, ...finishes(runs('same'))];
  ok(all.every(({ r, o }) => Math.abs(finishRho(r.spec, o.ph.mat) - finishRho(r.spec, null)) >= 0.15 - 1e-9),
    'a new finish is always a visible step lighter or darker (never a near-identical swap)');
  ok(all.every(({ r, o }) => o.state.materials[r.spec.wallId] === o.ph.mat && /finish/.test(o.caption)),
    'an option with a new finish carries it in its state and names it in its caption');
  ok(all.length > 0, `the lever is actually used somewhere (${all.length} of the options above)`);

  // The same finish on the same wall scores better where it suits the climate.
  const spec = search({ state: room, wallId: 'north', cell: cell('same'), seed: 1 }).spec;
  const t = targetsFor(cell('same'), { df: daylight(room).avg, volume: 40, area: 16, height: room.height }, 5);
  const ph = (mat) => ({ d: 0, h: spec.h0, mat, windows: [] });
  const at = (mat, climate) => score({ ...spec, climate }, ph(mat), t, descriptor(spec, ph(null))).fitness;
  const agree = spec.finishes.filter((id) => {
    const df = climateFit(id, 'hotDry').score - climateFit(id, 'cold').score;
    return Math.abs(df) < 1e-9 || Math.sign(at(id, 'hotDry') - at(id, 'cold')) === Math.sign(df);
  });
  ok(agree.length === spec.finishes.length && at(null, 'hotDry') === at(null, 'cold'),
    `a finish costs less where it suits the climate (${agree.length} of ${spec.finishes.length}); keeping the wall as built costs nothing either way`);
}

// ------------------------------------------------------------ screens
section('Opening systems count: what they let through is measured, and dims the daylight');
{
  const { openness } = await import('../src/openings/openness.js');
  const { build: buildSystem } = await import('../src/openings/systems.js');
  const { transmittance } = await import('../src/generate/metrics.js');
  const plate = [-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, -1, 0, 1, 1, 0, -1, 1, 0]; // a solid sheet over a 2 x 2 opening
  ok(openness([], 1, 1) === 1 && openness(plate, 1, 1) < 0.02, 'a bare opening lets everything through, a solid sheet nothing');
  const half = [-1, -1, 0, 0, -1, 0, 0, 1, 0, -1, -1, 0, 0, 1, 0, -1, 1, 0];
  ok(Math.abs(openness(half, 1, 1) - 0.5) < 0.1, `a sheet over half of it lets about half through (${openness(half, 1, 1).toFixed(2)})`);
  const ctx = { a: 0.75, b: 0.75, T: 0.3, sky: false, seed: 4, sun: [0.3, 0.6, -0.7], eye: [0, 0, 2] };
  const kin = (v) => openness(buildSystem({ system: 'kinetic', g: { size: 0.5, open: v, fold: 0.5, reach: 0.5, follow: 0, ax: 0.5, ay: 0.5 } }, ctx).pos, ctx.a, ctx.b);
  ok(kin(0) < kin(0.5) && kin(0.5) < kin(1), `kinetic panels let more through as they open (${[0, 0.5, 1].map((v) => kin(v).toFixed(2)).join(' < ')})`);

  const room = createState();
  room.walls.south.openings.push({ a0: -1.5, a1: 1.5, v0: 0.9, v1: 2.4, type: 'window' });
  const clear = daylight(room).avg;
  const [win] = openingRects(room).filter((r) => r.type === 'window');
  const screened = cloneState(room);
  const { rectKey } = await import('../src/generate/model.js');
  screened.screens = { [rectKey(win)]: 0.4, '*': 0.4 };
  ok(Math.abs(daylight(screened).avg / clear - 0.4) < 0.02, `a screen letting 40 % through cuts that window's daylight to 40 % (${clear.toFixed(2)} -> ${daylight(screened).avg.toFixed(2)} %)`);
  const withDoor = cloneState(screened);
  withDoor.walls.east.openings.push({ a0: -0.6, a1: 0.6, v0: 0, v1: 2.2, type: 'doorway' });
  ok(transmittance(withDoor, openingRects(withDoor).find((r) => r.type === 'doorway')) === 1, 'a doorway never carries a system');
  ok(cloneState(screened).screens === screened.screens, 'the screens carry over to a cloned state (an option the search tries)');
  const moved = cloneState(screened);
  moved.walls.south.openings[0] = { a0: -1.2, a1: 1.8, v0: 0.9, v1: 2.4, type: 'window' };
  const [mw] = openingRects(moved);
  moved.screens = { [rectKey(win)]: 0.4, '*': 0.7 };
  ok(rectKey(mw) !== rectKey(win) && transmittance(moved, mw) === 0.7 && transmittance(moved, win) === 0.4,
    'a moved window is a new opening: it takes the room\'s average screen until it gets its own');
}

console.log(failures ? `\n${failures} check(s) failed` : '\nall checks passed');
process.exit(failures ? 1 : 0);
