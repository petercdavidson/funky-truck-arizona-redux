// Sandbox's terrain extras (src/extras.js), and the rest of 1.26.10.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Game, TILE, unpackLevel } from '../src/game.js';
import { EXTRA_KINDS, surfaceAt } from '../src/extras.js';
import { CRITTERS, truckCircles } from '../src/critters.js';
import { SoundWatcher, SOUND_FADE, loudness } from '../src/sound-events.js';
import { nearestOnPolygon } from '../src/wreck.js';
import { CUES } from '../src/audio.js';
import { defaultSandbox, SANDBOX_ROW } from '../src/sandbox.js';

const read = (f) => JSON.parse(readFileSync(new URL(`../assets/${f}.json`, import.meta.url)));
const data = { ...read('levels'), stunts: read('stunts').map(unpackLevel) };
const FLAT = 13, KICKER_RUN = 11, LOTS = SANDBOX_ROW.extras.choices.length - 1;

function sandbox(course, extras = LOTS, more = {}, seed = 5) {
  const g = new Game(data, { random: () => ((seed = (seed * 16807) % 2147483647) / 2147483647) });
  Object.assign(g.sandbox, { course, extras, birds: 0, weeds: 0 }, more);
  g.startSandbox();
  return g;
}

/** On Flat, only the first `kind` left standing, and your truck `back` px before it going `v` px a step. */
function facing(kind, back, v) {
  const g = sandbox(FLAT), t = g.truck;
  for (let i = 0; i < 150; i++) g.step();
  const e = g.extras.standing.find((o) => o.kind === kind && o.x > t.T[0] + 100);
  for (const [k, o] of g.extras.spots) if (o && o !== e) g.extras.spots.set(k, null);
  g.remakeWorlds();
  const dx = e.x - back - t.T[0];
  for (let i = 0; i < 10; i += 2) { t.T[i] += dx; t.P[i] = t.T[i] - v; t.P[i + 1] = t.T[i + 1]; }
  t.probePrev = null;
  return { g, t, e };
}

test('terrain extras are off by default, and off, there are none and nothing changes', () => {
  assert.equal(SANDBOX_ROW.extras.choices[defaultSandbox().extras][0], 0);
  const g = sandbox(5, 0);
  assert.equal(g.extras.standing.length, 0);
  assert.equal(g.extras.at(500, 500, 1e4, true), null);
  const n = g.world.segs.length;
  g.setSandbox('extras', LOTS);
  assert.ok(g.extras.standing.length > 10 && g.world.segs.length > n, 'on at once');
  g.setSandbox('extras', 0);
  assert.equal(g.extras.standing.length, 0);
  assert.equal(g.world.segs.length, n, 'and off again, rocks and all');
  // no other mode has any
  g.startEndless();
  assert.equal(g.extras, null);
});

test('they stand on the ground, under open sky, clear of the start, the same every time, more with Lots', () => {
  for (let course = 1; course <= 11; course++) {
    const g = sandbox(course), few = sandbox(course, 1), L = g.levelData;
    assert.ok(few.extras.standing.length >= 3 && g.extras.standing.length > few.extras.standing.length, `course ${course}`);
    assert.deepEqual(sandbox(course, LOTS, {}, 99).extras.standing, g.extras.standing, 'the same whatever the random numbers');
    for (const e of g.extras.standing) {
      const y = surfaceAt(L, g.tileTable, e.x);
      assert.ok(e.y > y && e.y < y + 25, `${e.kind}: its foot a little into the ground (${(e.y - y).toFixed(1)} px)`);
      assert.ok(Math.abs(e.x - L.start[0]) > 300, 'clear of the start');
    }
  }
});

test('on Endless they keep their places as the course scrolls, uprooted ones staying uprooted', () => {
  const g = sandbox(0), X = g.extras;
  const places = () => new Map(X.standing.map((e) => [e.key, [e.kind, Math.round(e.x + g.shiftTotal[0]), Math.round(e.y)].join()]));
  const was = places(), gone = X.standing.find((e) => e.kind !== 'rock');
  X.uproot(gone);
  g.scrollWorld(48); g.scrollWorld(48); g.scrollWorld(-48); g.scrollWorld(-48);
  const now = places();
  assert.ok(now.size > was.size, 'and more on the new course');
  for (const [k, v] of was) assert.equal(now.get(k), k === gone.key ? undefined : v);
});

test('a looping track jumping back a repeat changes nothing in view', () => {
  const g = sandbox(KICKER_RUN), { from, period, drop } = g.levelData.loop, X = g.extras;
  const inRepeat = (n) => X.standing.filter((e) => e.key >= from + n * period && e.key < from + (n + 1) * period);
  const up = inRepeat(2)[1];
  X.uproot(up);
  const shape = (list, n) => list.map((e) => [e.kind, e.key - n * period, Math.round(e.x - n * period * TILE), Math.round(e.y - n * drop * TILE)].join());
  const two = shape(inRepeat(2), 2);
  assert.equal(inRepeat(1).length, two.length + 1, 'the same in every repeat, but for the one uprooted');
  g.shiftWorld(period * TILE, drop * TILE);
  assert.deepEqual(shape(inRepeat(1), 1), two);
});

test('a plant holds against a gentle hit and comes out with a hard one: the bigger, the harder', () => {
  const needed = {};
  for (const kind of ['bush', 'cactus_1', 'cactus_2', 'cactus_0']) {
    for (let v = 0.5; v < 9 && !needed[kind]; v += 0.1) {
      const { g } = facing(kind, 125, v);
      for (let i = 0; i < 140 && !g.extras.loose.length; i++) g.step();
      if (g.extras.loose.length) needed[kind] = v;
    }
  }
  assert.ok(needed.bush >= 1 && needed.bush < needed.cactus_1 && needed.cactus_1 <= needed.cactus_2 && needed.cactus_2 < needed.cactus_0, JSON.stringify(needed));
  assert.ok(needed.cactus_0 <= 6, `${needed.cactus_0} px a step for the tallest`);
});

test('pushing on it with the gas held uproots a bush, but not a tall cactus; hitting that again and again does', () => {
  const push = (kind) => {
    const { g, t } = facing(kind, kind === 'bush' ? 92 : 76, 0);
    g.keys.up = true;
    for (let i = 0; i < 350 && !g.extras.loose.length; i++) g.step();
    assert.ok(t.T.every(Number.isFinite));
    return g.extras.loose.length;
  };
  assert.equal(push('bush'), 1);
  assert.equal(push('cactus_0'), 0);
  const { g, t, e } = facing('cactus_0', 125, 2.5);
  let goes = 0;
  for (; goes < 20 && !g.extras.loose.length; goes++) {
    const dx = e.x - 125 - t.T[0];
    for (let i = 0; i < 10; i += 2) { t.T[i] += dx; t.P[i] = t.T[i] - 2.5; }
    t.probePrev = null;
    for (let i = 0; i < 60 && !g.extras.loose.length; i++) g.step();
  }
  assert.ok(goes > 1 && goes < 20, `${goes} goes`);
});

test('nothing goes past a plant however fast, and a loose one slows a truck no more', () => {
  for (const v of [30, 100, 300]) {
    const { g } = facing('cactus_0', 400, v);
    for (let i = 0; i < 20 && !g.extras.loose.length; i++) g.step();
    assert.equal(g.extras.loose[0]?.kind, 'cactus_0', `at ${v} px a step`);
  }
  // the same drive, with and without a loose cactus in the way
  const run = (loose) => {
    const { g, t, e } = facing('cactus_0', 160, 6);
    const l = g.extras.uproot(e);
    if (!loose) g.extras.loose = [];
    g.keys.up = true;
    let touched = 0;
    for (let i = 0; i < 60; i++) { g.step(); if (l.hitting) touched++; }
    return { T: t.T.map((x) => x.toFixed(6)).join(), touched };
  };
  const a = run(true), b = run(false);
  assert.ok(a.touched > 0);
  assert.equal(a.T, b.T);
});

test('uprooted plants tumble over the ground, never through it, and come to rest', () => {
  for (const course of [3, 6, FLAT]) {
    const g = sandbox(course), X = g.extras;
    for (const e of X.standing.filter((o) => o.kind !== 'rock').slice(0, 5)) X.uproot(e).kick(5, -3, 0.1);
    X.freeze = Infinity;
    const all = X.loose.slice();
    for (let i = 0; i < 900; i++) {
      for (const l of all) l.step(g.thinWorld, 0.11);
      if (i % 20) continue;
      for (const l of all) {
        const [x, y] = l.centre, ground = surfaceAt(g.levelData, g.tileTable, x);
        assert.ok(ground === null || y < ground + 12, `course ${course}: ${l.kind} ${(y - ground).toFixed(0)} px into the ground`);
      }
    }
    assert.ok(all.filter((l) => l.asleep).length >= 3, `course ${course}: ${all.filter((l) => l.asleep).length} of ${all.length} at rest`);
  }
});

test('rocks are part of the ground: driven over from a standstill, no wheel inside one', () => {
  const { g, t, e } = facing('rock', 170, 0);
  g.keys.up = true;
  let on = false, past = false;
  for (let i = 0; i < 400 && !past; i++) {
    g.step();
    for (const p of [2, 4]) {
      const q = nearestOnPolygon(e.pts, t.T[p], t.T[p + 1]);
      assert.ok(!q.inside && q.d > g.world.offset - 1.5, `a wheel's centre ${q.d.toFixed(1)} px from the rock`);
      if (q.d < g.world.offset + 1) on = true;
    }
    past = t.T[2] > e.x + 60;
  }
  assert.ok(on && past, 'went over it');
});

test('a missile blows up on a plant and uproots it; tumbleweeds stay out of plants', () => {
  const { g, t, e } = facing('cactus_0', 300, 0);
  g.battle.missiles.push({ id: 999, owner: 'you', x: t.T[0] + 60, y: t.T[1] - 40, ang: 0, speed: 10, age: 0, life: 100 });
  const w = new SoundWatcher();
  let heard = [];
  for (let i = 0; i < 40; i++) { g.step(); heard = heard.concat(w.observe(g).events.map((x) => x.type)); }
  assert.ok(heard.includes('boom') && g.extras.loose.length === 1);
  assert.ok(g.extras.loose[0].centre[0] > e.x, 'away from the blast');
  assert.ok(CUES.includes('plant'));
  // a tumbleweed rolled at a barrel cactus
  const f = facing('cactus_1', 400, 0), C = f.g.critters;
  C.weeds = [{ x: f.e.x - 70, y: f.e.y - 20, vx: 3, vy: 0, rot: 0, spin: 0, life: 0, cool: 0, ground: true }];
  for (let i = 0; i < 60; i++) f.g.step();
  assert.ok(C.weeds[0].x < f.e.x && !f.g.extras.at(C.weeds[0].x, C.weeds[0].y, CRITTERS.weedRadius - 1.5), 'stopped by it');
});

test('a car drives itself along with extras about, getting stuck for hardly longer than without', () => {
  const stall = (course, seed, extras) => {
    const g = sandbox(course, extras, { autopilot: 3 }, seed);
    let best = -Infinity, since = 0, worst = 0;
    for (let i = 0; i < 2800; i++) {
      g.step();
      const x = g.truck.T[0] + g.shiftTotal[0];
      if (x > best + 2 * TILE) { best = x; since = 0; } else worst = Math.max(worst, ++since);
    }
    assert.ok(Number.isFinite(best));
    return worst / 70;
  };
  for (const [course, seed] of [[FLAT, 5], [14, 5], [14, 77], [0, 5], [0, 901]]) {
    const off = stall(course, seed, 0), few = stall(course, seed, 1);
    assert.ok(few < off + 6, `course ${course}, seed ${seed}: ${few.toFixed(1)} s, ${off.toFixed(1)} s without`);
  }
});

// ---- the rest of 1.26.10

test('what happens out of view is quieter the further off it is, and silent far off', () => {
  const g = sandbox(0, 0), z = g.zoom, right = g.camX + g.viewW * z, midY = g.camY + g.viewH * z / 2;
  assert.equal(loudness(g, undefined), 1, 'no place: in full');
  assert.equal(loudness(g, g.camX + 5, midY), 1, 'in view');
  const at = [50, 300, 600, 890].map((d) => loudness(g, right + d, midY));
  for (let i = 0; i < 4; i++) assert.ok(at[i] < (at[i - 1] ?? 1) && at[i] > 0, at.join());
  assert.equal(loudness(g, right + SOUND_FADE, midY), 0);
  assert.equal(loudness(g, g.camX, g.camY + g.viewH * z + 5000), 0, 'miles above it all');
  const w = new SoundWatcher();
  w.observe(g);
  const heard = (events) => { g.battle.events = events; return w.observe(g).events; };
  assert.equal(heard([{ type: 'crunch', force: 1, x: right + 2000, y: midY }]).length, 0);
  assert.ok(heard([{ type: 'crunch', force: 1, x: right + 300, y: midY }])[0].volume < 0.6);
  assert.equal(heard([{ type: 'jump' }])[0].volume, 1);
});

test('a place a sound came from moves with the world', () => {
  const g = sandbox(0, 0);
  g.battle.events.push({ type: 'boom', x: 5000, y: 100 }, { type: 'jump' });
  g.critters.events.push({ kind: 'weed', x: 5000, y: 100, speed: 5 });
  g.shiftWorld(64, 10);
  assert.deepEqual([g.battle.events[0].x, g.battle.events[0].y, g.critters.events[0].x], [4936, 90, 4936]);
  assert.ok(!('x' in g.battle.events[1]));
});

test('a car you get past still counts, with no callout', () => {
  const g = sandbox(1, 0, { enemies: 1 }), b = g.battle, e = b.enemies[0], score = g.score;
  for (const A of [e.truck.T, e.truck.P]) for (let i = 0; i < A.length; i += 2) A[i] = -(g.camX - 600);
  b.callout = null;
  b.cleanUp();
  assert.equal(b.passed, 1);
  assert.ok(g.score > score);
  assert.equal(b.callout, null);
});

test('tumbleweeds start apart from each other, and clear of where the truck drops in', () => {
  for (const course of [0, 1, 5, FLAT]) for (const weeds of [2, 3]) for (const extras of [0, LOTS]) {
    const g = sandbox(course, extras, { weeds });
    g.step();
    const W = g.critters.weeds;
    assert.ok(W.length >= 4, `${W.length}`);
    W.forEach((a, i) => {
      assert.ok(Math.abs(a.px - g.truck.T[0]) > 100, 'not under the truck');
      for (const b of W.slice(i + 1)) assert.ok(Math.hypot(a.px - b.px, a.py - b.py) >= CRITTERS.weedRadius * 2, 'apart');
    });
  }
});

test('what of the truck hits birds and tumbleweeds: its tyres as they meet the ground, and nothing below them', () => {
  const g = sandbox(FLAT, 0);
  for (let i = 0; i < 200; i++) g.step();
  const T = g.truck.T, cs = truckCircles(T, g.truck.wheelRadius - 1);
  assert.deepEqual(cs.slice(0, 2).map((c) => [c.x, c.y, c.r]), [2, 4].map((k) => [T[k], T[k + 1], g.world.offset]));
  const tyres = Math.max(T[3], T[5]) + g.world.offset;
  for (const c of cs) assert.ok(c.y + c.r <= tyres + 0.01, `${(c.y + c.r - tyres).toFixed(1)} px below the tyres`);
});

test('every kind of plant has a strength, a weight and a mass', () => {
  const plants = Object.values(EXTRA_KINDS).filter((k) => k.strength);
  assert.equal(plants.length, 4);
  assert.ok(Math.abs(plants.reduce((n, k) => n + k.weight, 0) - 1) < 1e-9);
  for (const k of plants) assert.ok(k.mass > 0 && k.mass < 1);
});
