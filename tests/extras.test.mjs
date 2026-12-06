// Sandbox's terrain extras (src/extras.js), and the rest of 1.26.10.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Game, TILE, unpackLevel } from '../src/game.js';
import { EXTRA_KINDS, surfaceAt } from '../src/extras.js';
import { CRITTERS, truckCircles, underTruck } from '../src/critters.js';
import { SoundWatcher, SOUND_FADE, loudness } from '../src/sound-events.js';
import { nearestOnPolygon } from '../src/wreck.js';
import { CUES } from '../src/audio.js';
import { defaultSandbox, SANDBOX_ROW } from '../src/sandbox.js';

const read = (f) => JSON.parse(readFileSync(new URL(`../assets/${f}.json`, import.meta.url)));
const data = { ...read('levels'), stunts: read('stunts').map(unpackLevel) };
const FLAT = 13, KICKER_RUN = 11, LOTS = 2;

function sandbox(course, extras = LOTS, more = {}, seed = 5) {
  const g = new Game(data, { random: () => ((seed = (seed * 16807) % 2147483647) / 2147483647) });
  Object.assign(g.sandbox, { course, rocks: extras, plants: extras, birds: 0, weeds: 0 }, more);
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
  assert.equal(SANDBOX_ROW.rocks.choices[defaultSandbox().rocks][0], 0);
  assert.equal(SANDBOX_ROW.plants.choices[defaultSandbox().plants][0], 0);
  const g = sandbox(5, 0);
  assert.equal(g.extras.standing.length, 0);
  assert.equal(g.extras.at(500, 500, 1e4, true), null);
  const n = g.world.segs.length;
  g.setSandbox('rocks', LOTS); g.setSandbox('plants', LOTS);
  assert.ok(g.extras.standing.length > 10 && g.world.segs.length > n, 'on at once');
  g.setSandbox('rocks', 0); g.setSandbox('plants', 0);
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

test('nothing goes past a plant however fast', () => {
  for (const v of [30, 100, 300]) {
    const { g } = facing('cactus_0', 400, v);
    for (let i = 0; i < 20 && !g.extras.loose.length; i++) g.step();
    assert.equal(g.extras.loose[0]?.kind, 'cactus_0', `at ${v} px a step`);
  }
});

test('an uprooted plant flies up, falls through the ground and is gone, once none of it shows', () => {
  for (const course of [0, 3, 6, FLAT]) {
    const g = sandbox(course), X = g.extras;
    for (const e of X.standing.filter((o) => o.kind !== 'rock').slice(0, 6)) {
      const l = X.uproot(e), from = l.y;
      l.launch(3, 2, 0.1);   // (even one knocked downwards goes up first)
      let top = from, steps = 0;
      for (; steps < 400; steps++) {
        g.camX = l.x - 300; g.camY = l.y - 200;   // (in view all the way)
        if (X.outOfSight(l)) break;
        l.step(0.11); top = Math.min(top, l.y);
      }
      assert.ok(steps < 400 && top < from - 30, `${l.kind}: up ${(from - top).toFixed(0)} px, gone after ${steps} steps`);
      for (const [x, y] of l.pts) assert.ok(y > surfaceAt(g.levelData, g.tileTable, x), `course ${course}: all of the ${l.kind} is behind the ground`);
      assert.equal(X.place(e.key - X.offset, e.key), null, 'and it doesn\'t grow back');
    }
  }
});

test('an uprooted plant touches nothing: not a truck, not a missile, not a blast', () => {
  const run = (loose) => {
    const { g, t, e } = facing('cactus_0', 120, 6);
    const l = g.extras.uproot(e);
    l.launch(4, 0, 0);
    if (!loose) g.extras.loose = [];
    assert.equal(g.extras.at(l.x, l.y, 5), null);
    g.keys.up = true;
    for (let i = 0; i < 60; i++) g.step();
    return t.T.join();
  };
  assert.equal(run(true), run(false));
  const { g, e } = facing('bush', 300, 0), l = g.extras.uproot(e);
  l.launch(1, 0, 0);
  const v = [l.vx, l.vy];
  g.extras.blast(l.x, l.y, 90, 6);
  assert.deepEqual([l.vx, l.vy], v);
});

test('with no gravity, or far out of view, they go too; turning extras off clears them', () => {
  const { g, e } = facing('bush', 200, 0), X = g.extras, l = X.uproot(e);
  l.launch(0, 0, 0);
  g.truck.gravity = 0;
  for (let i = 0; i < 400 && X.loose.length; i++) X.step();
  assert.equal(X.loose.length, 0, 'floated off the top');
  const f = facing('bush', 200, 0);
  f.g.extras.uproot(f.e).launch(0, 0, 0);
  f.g.setSandbox('rocks', 0); f.g.setSandbox('plants', 0);
  assert.equal(f.g.extras.loose.length, 0);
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
  assert.ok(heard.includes('boom') && g.extras.gone.has(e.key));
  assert.ok(!g.extras.loose.length || g.extras.loose[0].x > e.x, 'away from the blast');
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

// ---- 1.26.11

test('a tumbleweed under a truck slides out one way, and never rattles about there', () => {
  // put under it all along, with the truck standing still, driving off, and dropped on it
  for (const how of ['still', 'drive', 'drop']) for (let k = 0; k < 9; k++) {
    const g = sandbox(FLAT, 0), C = g.critters;
    for (let i = 0; i < 200; i++) g.step();
    const t = g.truck, T = t.T, y = T[3] + g.world.offset - CRITTERS.weedRadius;
    if (how === 'drop') for (let i = 1; i < 10; i += 2) { t.T[i] -= 140; t.P[i] -= 140; }
    t.probePrev = null;
    const w = { x: T[0] - 32 + 8 * k, y: y - 2, vx: 0, vy: 0, rot: 0, spin: 0, life: 0, cool: 0, still: 0, sleep: false, ground: true };
    C.weeds = [w]; C.wantWeeds = 1;
    g.keys.up = how === 'drive';
    let turns = 0, dir = 0, last = null, under = 0;
    for (let i = 0; i < 150 && C.weeds.includes(w); i++) {
      g.step();
      const u = underTruck(T, w.x, w.y);
      if (!u) { last = null; continue; }
      under++;
      if (last !== null && Math.abs(u[0] - last) > 0.004) {
        const d = Math.sign(u[0] - last);
        if (dir && d !== dir) turns++;
        dir = d;
      }
      last = u[0];
    }
    assert.ok(under < 30 && turns <= 2 && !underTruck(T, w.x, w.y), `${how} ${k}: ${under} steps under, turned back ${turns} times`);
  }
});

test('with tons of tumbleweeds, none stays under a truck or is knocked back and forth there', () => {
  let longest = 0, most = 0, spells = 0;
  for (const course of [0, 1, FLAT, 14]) for (const autopilot of [0, 3]) {
    const g = sandbox(course, 0, { weeds: 3, autopilot }), T = g.truck.T;
    for (let i = 0; i < 1400; i++) {
      if (!autopilot) { g.keys.up = i % 160 < 90; g.keys.down = !g.keys.up; if (i % 110 === 0) g.press('jump'); }
      g.step();
      for (const w of g.critters.weeds) {
        const u = underTruck(T, w.x, w.y);
        if (!u) { w.spell = null; continue; }
        const s = (w.spell ||= (spells++, { n: 0, turns: 0, dir: 0, last: u[0] })), d = u[0] - s.last;
        if (Math.abs(d) > 0.004) { if (s.dir && Math.sign(d) !== s.dir) s.turns++; s.dir = Math.sign(d); }
        s.last = u[0];
        longest = Math.max(longest, ++s.n); most = Math.max(most, s.turns);
      }
    }
  }
  assert.ok(spells > 20, `${spells} times under`);
  assert.ok(longest < 30 && most <= 3, `${longest} steps at the longest, turned back ${most} times at the most`);
});

test('the most birds and tumbleweeds are both called Tons', () => {
  for (const key of ['birds', 'weeds']) assert.equal(SANDBOX_ROW[key].choices.at(-1)[1], 'Tons');
});

// ---- 1.26.12

/** Flat, the truck `h` px up, going `go` px a step. */
function dropping(h, go, seed = 5) {
  const g = sandbox(FLAT, 0, {}, seed), t = g.truck;
  for (let i = 0; i < 250; i++) g.step();
  const ground = t.T[3] + g.world.offset;
  for (let i = 0; i < 10; i += 2) { t.T[i + 1] -= h; t.P[i] = t.T[i] - go; t.P[i + 1] = t.T[i + 1]; }
  t.probePrev = null;
  return { g, t, ground, middle: () => (t.T[2] + t.T[4]) / 2 + g.shiftTotal[0] };
}

/** The same, onto a tumbleweed at rest `off` px ahead of the truck's middle as its tyres come down to it. */
function landOn(h, off, go) {
  // (where that is: a drop with nothing there)
  const d = dropping(h, go), from = d.middle();
  for (let i = 0; i < 200 && d.t.T[3] + d.g.world.offset < d.ground - 2 * CRITTERS.weedRadius; i++) d.g.step();
  const { g, t, ground, middle } = dropping(h, go, 1000 + off * 37 + h);
  const x = middle() + d.middle() - from + off - g.shiftTotal[0];
  const w = { x, y: ground - CRITTERS.weedRadius - 1, vx: 0, vy: 0, rot: 0, spin: 0, life: 0, cool: 0, still: 0, sleep: false, ground: true };
  g.critters.weeds = [w]; g.critters.wantWeeds = 1;
  return { g, t, w };
}

test('landing on a tumbleweed sends it flying, further the harder the landing, wherever it is under the truck', () => {
  const gone = CRITTERS.gone;
  CRITTERS.gone = 1e7;   // (followed however far it goes)
  try {
    // the median longest flight (px): about what it was in 1.26.9, which 1.26.11 cut to 290, 440 and
    // 780 standing still. (Out of the back of a moving truck, as from one standing still.)
    const still = { 80: 671, 160: 1501, 320: 1855 }, moving = { 80: 1067, 160: 1821, 320: 1891 };
    for (const [go, side, want] of [[0, 1, still], [0, -1, still], [6, 1, moving], [6, -1, still]]) {
      for (const [h, was] of Object.entries(want)) {
        const flights = [];
        for (let off = 4; off <= 40; off += 4) {
          const { g, w } = landOn(Number(h), side * off, go);
          let from = null, best = 0, under = 0;
          for (let i = 0; i < 300; i++) {
            g.step();
            if (underTruck(g.truck.T, w.x, w.y)) under++;
            const x = w.x + g.shiftTotal[0];
            if (w.ground) from = null; else { from ??= x; best = Math.max(best, Math.abs(x - from)); }
          }
          assert.ok(best > was * 0.2, `dropped ${h} px going ${go}, ${side * off} px from the middle: it flew ${best.toFixed(0)} px`);
          assert.ok(under < 30, `${under} steps under the truck`);
          flights.push(best);
        }
        const median = flights.sort((a, b) => a - b)[flights.length >> 1];
        assert.ok(median > was * 0.7 && median < was * 1.35, `dropped ${h} px going ${go}, side ${side}: ${median.toFixed(0)} px, ${was} in 1.26.9`);
      }
    }
  } finally { CRITTERS.gone = gone; }
});

test('a tumbleweed landed on goes out by its nearer side, forwards or backwards, however the truck is moving', () => {
  const gone = CRITTERS.gone;
  CRITTERS.gone = 1e7;   // (a fast truck comes down a long way from where it starts)
  try {
    // (standing still, driving forwards, backwards, and fast: 20 px a step is about 200 km/h)
    for (const go of [0, 6, -6, 20, 30]) for (const h of [160, 320]) {
      const went = { '-1': 0, 1: 0 };
      for (let off = -42; off <= 42; off += 6) {
        const { g, t, w } = landOn(h, off, go), at = `dropped ${h} px going ${go}, ${off} px from the middle`;
        let launched = false;
        for (let i = 0; i < 120 && !launched; i++) { g.step(); launched = w.vy < -2 && !!w.out; }
        assert.ok(launched, `${at}: not launched`);
        // (it was at rest, and hasn't moved since it was launched: this is where it was)
        const side = Math.sign(w.x - (t.T[2] + t.T[4]) / 2);
        if (!side) continue;   // (right in the middle: either way)
        assert.ok(w.vx * side > 5, `${at}: on side ${side}, off at ${w.vx.toFixed(1)} px a step`);
        assert.ok((w.vx - (t.T[0] - t.P[0])) * side > 3.5, `${at}: gets clear of the truck`);
        went[side]++;
      }
      assert.ok(went[1] >= 2 && went[-1] >= 2, `dropped ${h} px going ${go}: ${went[1]} forwards, ${went[-1]} backwards`);
    }
  } finally { CRITTERS.gone = gone; }
});

test('a landing launches a tumbleweed once, with one rustle and counted once, even one at rest', () => {
  for (const off of [-45, 0, 45]) {
    const { g, w } = landOn(80, off, 0), C = g.critters, before = C.tumbled;
    let heard = 0, fastest = 0;
    for (let i = 0; i < 60; i++) { g.step(); heard += C.events.filter((e) => e.kind === 'weed').length; fastest = Math.max(fastest, Math.abs(w.vx)); }
    assert.ok(fastest > 6 && !w.sleep, `${off}: ${fastest.toFixed(1)} px a step sideways`);
    assert.deepEqual([heard, C.tumbled - before], [1, 1], `${off}`);
  }
});

// ---- 1.26.14

/** High up over Flat, the truck coming down at `v` px a step and going `go`, a tumbleweed in the air 60 px below, `off` px from its middle. */
function overOne(off, v, go) {
  const g = sandbox(FLAT, 0, {}, 1000 + off * 37), t = g.truck;
  for (let i = 0; i < 250; i++) g.step();
  for (let i = 0; i < 10; i += 2) { t.T[i + 1] -= 900; t.P[i] = t.T[i] - go; t.P[i + 1] = t.T[i + 1] - v; }
  t.probePrev = null;
  g.camY -= 900; g.lastFocus = null;   // (with the camera up there too: out of view, it'd be gone)
  const w = { x: (t.T[2] + t.T[4]) / 2 + off, y: t.T[3] + 60, vx: go, vy: 0, rot: 0, spin: 0, life: 0, cool: 0, still: 0, sleep: false, ground: false };
  g.critters.weeds = [w]; g.critters.wantWeeds = 1;
  return { g, t, w };
}

test('a truck coming down on a tumbleweed in the air only bumps it: it isn\'t launched', () => {
  for (const go of [0, 6, 20]) for (const v of [3, 5, 8]) for (let off = -48; off <= 48; off += 8) {
    const { g, t, w } = overOne(off, v, go), at = `coming down at ${v}, going ${go}, ${off} px from the middle`;
    let hit = false, up = 0, side = 0;
    for (let i = 0; i < 60 && !w.ground; i++) {
      g.step();
      if (w.ground) break;
      if (w.cool) hit = true;
      up = Math.max(up, -w.vy); side = Math.max(side, Math.abs(w.vx - go));
    }
    assert.ok(hit, `${at}: hit`);
    // (launched, it went up at 2.5 to 9 px a step, and sideways at 10 to 40)
    assert.ok(up < 1, `${at}: sent up at ${up.toFixed(1)}`);
    assert.ok(side < 12, `${at}: sent sideways at ${side.toFixed(1)}`);
    assert.ok(t.T.every(Number.isFinite));
  }
});

test('a tumbleweed a truck brings down to the ground under it is launched once it\'s there, not before', () => {
  let launched = 0;
  for (const off of [-40, -24, -8, 8, 24, 40]) {
    // (just above the ground, in the way of a truck coming down)
    const { g, t, ground } = dropping(260, 0), w = { x: (t.T[2] + t.T[4]) / 2 + off, y: ground - 130, vx: 0, vy: 0, rot: 0, spin: 0, life: 0, cool: 0, still: 0, sleep: false, ground: false };
    g.critters.weeds = [w]; g.critters.wantWeeds = 1;
    for (let i = 0; i < 100; i++) {
      const was = w.vy, high = ground - CRITTERS.weedRadius - w.y;
      g.step();
      if (w.vy < -2 && was > -2) { launched++; assert.ok(high < 25, `${off}: launched ${high.toFixed(0)} px up`); break; }
    }
  }
  assert.ok(launched >= 4, `${launched} of 6 launched`);
});

test('an upside-down truck doesn\'t launch what\'s over it: between its wheels, but above', () => {
  const g = sandbox(FLAT, 0), t = g.truck;
  for (let i = 0; i < 250; i++) g.step();
  const C = g.critters, cx = t.T[0], cy = t.T[1], ground = t.T[3] + g.world.offset;
  // turned right over, its wheels up, coming down at 5 px a step with one at rest on the ground
  // where its underside is (as if there were ground up there)
  for (let i = 0; i < 10; i += 2) { t.T[i] = 2 * cx - t.T[i]; t.T[i + 1] = 2 * cy - t.T[i + 1]; t.P[i] = t.T[i]; t.P[i + 1] = t.T[i + 1] - 5; }
  const w = { x: cx, y: (t.T[3] + t.T[5]) / 2 - 29, vx: 0, vy: 0, rot: 0, spin: 0, life: 0, cool: 0, still: 0, sleep: false, ground: true };
  assert.ok(underTruck(t.T, w.x, w.y), 'under it, the way it\'s facing');
  C.weeds = [w];
  const floor = { collide: () => ({ x: w.x, y: w.y, nx: 0, ny: -1 }), down: () => null };
  C.step(t, { cx, cy: ground, hw: 1e4, hh: 1e4 }, floor, floor);
  assert.ok(w.vy > -2, `${w.vy.toFixed(1)} px a step`);
});

test('rocks and plants are separate settings, each up to Tons; Terrain Extras saved before carries over', () => {
  const count = (g) => ({ rocks: g.extras.standing.filter((e) => e.kind === 'rock').length, plants: g.extras.standing.filter((e) => e.kind !== 'rock').length });
  let more = 0;
  for (const course of [0, 1, 5, FLAT]) {
    const rocksOnly = count(sandbox(course, 0, { rocks: 3 })), plantsOnly = count(sandbox(course, 0, { plants: 3 }));
    assert.equal(rocksOnly.plants, 0); assert.equal(plantsOnly.rocks, 0);
    const lots = count(sandbox(course, LOTS)), tons = count(sandbox(course, 3));
    assert.ok(tons.rocks >= lots.rocks && tons.plants > lots.plants, `course ${course}: Tons has more`);
    more += tons.rocks + tons.plants - lots.rocks - lots.plants;
    // no plant beside a rock
    const g = sandbox(course, 3);
    for (const e of g.extras.standing) if (e.kind === 'rock') for (const d of [-1, 1]) assert.ok(!g.extras.spots.get(e.key + d), 'nothing beside a rock');
  }
  assert.ok(more > 40, `Tons adds plenty (${more})`);
  const old = new Game(data, { store: { get: (k) => (k === 'sandbox' ? { ...defaultSandbox(), rocks: undefined, plants: undefined, extras: 1 } : null), set() {} } });
  assert.equal(old.sandbox.rocks, 1); assert.equal(old.sandbox.plants, 1);
});

test('one button with the Autopilot on: in the air it only drives (the autopilot levels the truck)', () => {
  for (const autopilot of [0, 1]) {
    const g = sandbox(FLAT, 0, { autopilot });
    g.oneButton = true; g.keys.one = true; g.airSteps = 10;
    const k = g.oneButtonKeys();
    if (autopilot) { assert.equal(k.left, false); assert.equal(k.up, true); }
    else { assert.equal(k.left, true); assert.equal(k.up, false); }
  }
});
