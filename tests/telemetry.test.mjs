// Anonymous Stages run results: the game's hook (Game.reportTrial), the sending queue
// (src/telemetry.js) and the server's endpoint (server/worker.js). Nothing here touches the network.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Game, unpackLevel } from '../src/game.js';
import { TRIAL_ALL, TRIAL_STUNTS } from '../src/trial.js';
import { Telemetry, runPayload, QUEUE_MAX } from '../src/telemetry.js';
import worker, { checkRun } from '../server/worker.js';
import { memoryStore } from './helpers.mjs';
import { drive } from './bot.mjs';

const data = JSON.parse(readFileSync(new URL('../assets/levels.json', import.meta.url)));
data.stunts = JSON.parse(readFileSync(new URL('../assets/stunts.json', import.meta.url))).map(unpackLevel);

const PID = '0f8fad5b-d9cb-469f-a165-70867728950e';
const run = (o = {}) => ({ track: 2, result: 'finish', time: 4000, clock: 4000, level: 2, damage: true, tricks: true, retro: false, ghost: false, ...o });

/** A game whose run endings are collected in `ends`. */
function watched() {
  const g = new Game(data, { store: memoryStore() });
  const ends = [];
  g.onRunEnd = (r) => ends.push(r);
  return { g, ends };
}

test('Share Play Stats is on by default, and its switch is saved', () => {
  const store = memoryStore();
  const g = new Game(data, { store });
  assert.equal(g.shareStats, true);
  g.toggle('shareStats');
  assert.equal(g.shareStats, false);
  assert.equal(store.get('shareStats'), false);
  assert.equal(new Game(data, { store }).shareStats, false, 'read back');
  const old = memoryStore();
  old.set('shareRuns', false); // (switched off in 1.27.3, when it was Share Run Times)
  assert.equal(new Game(data, { store: old }).shareStats, false, 'the old setting is kept');
});

test('a finished Stages run is reported once, with its time', () => {
  const { g, ends } = watched();
  g.startTrial(0);
  g.rules = { ...g.rules, damage: false }; // (the simulated driver isn't careful enough for damage)
  drive(g, { steps: 6000 });
  for (let i = 0; i < 400 && g.screen === 'playing'; i++) g.step();
  assert.equal(g.screen, 'gameOver');
  assert.equal(ends.length, 1);
  const [r] = ends;
  assert.equal(r.result, 'finish');
  assert.equal(r.time, g.trialResult.time);
  assert.deepEqual({ track: r.track, level: r.level, damage: r.damage, tricks: r.tricks, retro: r.retro, ghost: r.ghost },
    { track: 0, level: 0, damage: false, tricks: false, retro: false, ghost: false });
  g.restart(); // (after the finish: not reported again)
  g.showMenu(g.quitScreen);
  assert.equal(ends.length, 1);
  assert.ok(runPayload(r, '1.0.0', PID), 'it makes a valid payload');
});

test('a Stages run left part-way is reported as a quit once the clock has started; not before', () => {
  const { g, ends } = watched();
  g.startTrial(3);
  g.step();
  g.showMenu(g.quitScreen);
  assert.equal(ends.length, 0, 'quit before landing: nothing');

  g.startTrial(3);
  for (let i = 0; i < 300 && g.clock === 0; i++) g.step();
  for (let i = 0; i < 50; i++) g.step();
  assert.ok(g.clock > 0);
  const clock = g.clock;
  g.restart(); // restarting from the pause menu leaves the run too
  assert.equal(ends.length, 1);
  assert.deepEqual([ends[0].result, ends[0].time, ends[0].clock, ends[0].track], ['quit', null, clock, 3]);
});

test('a wreck in Stages is reported as a wreck', () => {
  const { g, ends } = watched();
  g.startTrial(TRIAL_ALL);
  for (let i = 0; i < 300 && g.clock === 0; i++) g.step();
  g.damage = 1000;
  g.finishStage();
  assert.equal(ends.length, 1);
  assert.equal(ends[0].result, 'wreck');
  assert.equal(ends[0].track, TRIAL_ALL);
  assert.equal(ends[0].time, null);
});

test('stunt tracks and other modes report nothing', () => {
  const { g, ends } = watched();
  g.startTrial(TRIAL_STUNTS);
  for (let i = 0; i < 400; i++) g.step();
  g.showMenu(g.quitScreen);
  g.startPractice(0);
  for (let i = 0; i < 400; i++) g.step();
  g.showMenu(g.quitScreen);
  g.startCampaign({ tricks: true, retro: false });
  for (let i = 0; i < 400; i++) g.step();
  g.showMenu(g.quitScreen);
  assert.equal(ends.length, 0);
});

test('only well-formed runs make a payload', () => {
  assert.equal(runPayload(run(), '1.27.3', PID).time, 4000);
  assert.equal(runPayload(run({ result: 'wreck', time: 99 }), '1.27.3', PID).time, null, 'only a finish has a time');
  for (const bad of [run({ track: 10 }), run({ result: 'win' }), run({ time: 0 }), run({ time: 1.5 }), run({ level: 9 }), run({ clock: -1 }), null, 'x'])
    assert.equal(runPayload(bad, '1.27.3', PID), null, JSON.stringify(bad));
  assert.equal(runPayload(run(), 'dev', PID), null, 'a version');
  assert.equal(runPayload(run(), '1.27.3', 'me'), null, 'a random id');
});

/** A Telemetry with a fake sender: `outcomes` are what the server answers, in turn. */
function fake({ outcomes = [], enabled = true, store = memoryStore() } = {}) {
  const sent = [];
  let n = 0;
  const t = new Telemetry({
    store, version: '1.27.3', enabled: () => enabled, uuid: () => `0f8fad5b-d9cb-469f-a165-70867728${String(++n).padStart(4, '0')}`,
    send: async (p) => { sent.push(p); return outcomes.shift() ?? 'sent'; },
  });
  return { t, sent, store };
}

test('runs are sent with one lasting random player id', async () => {
  const { t, sent, store } = fake();
  await t.report(run());
  await t.report(run({ track: 4 }));
  assert.equal(sent.length, 2);
  assert.equal(sent[0].pid, sent[1].pid);
  assert.equal(store.get('playerId'), sent[0].pid);
  assert.deepEqual(t.queue, [], 'nothing left waiting');
  assert.deepEqual(Object.keys(sent[0]).sort(), ['clock', 'damage', 'ghost', 'level', 'pid', 'result', 'retro', 'time', 'track', 'tricks', 'v']);
});

test('runs that can\'t be sent wait for next time; ones turned away are dropped', async () => {
  const { t, sent } = fake({ outcomes: ['failed'] });
  await t.report(run({ track: 1 }));
  assert.equal(t.queue.length, 1, 'kept');
  await t.report(run({ track: 2 }));
  assert.deepEqual(sent.map((p) => p.track), [1, 1, 2], 'tried again, oldest first');
  assert.equal(t.queue.length, 0);

  const b = fake({ outcomes: ['rejected'] });
  await b.t.report(run());
  assert.equal(b.t.queue.length, 0, 'bad data is not sent again');

  const c = fake({ outcomes: ['failed', 'failed'] });
  c.t.send = async () => { throw new Error('offline'); };
  await c.t.report(run());
  assert.equal(c.t.queue.length, 1, 'an error keeps it too');
});

test('the queue is capped, checked when read back, and cleared when sharing is switched off', async () => {
  const store = memoryStore();
  const { t } = fake({ store, outcomes: Array(QUEUE_MAX + 10).fill('failed') });
  for (let i = 0; i < QUEUE_MAX + 5; i++) await t.report(run({ clock: i }));
  assert.equal(t.queue.length, QUEUE_MAX);
  assert.equal(t.queue[0].clock, 5, 'the oldest go first');
  store.set('runQueue', [...t.queue, { nonsense: true }, 'x']);
  assert.equal(t.queue.length, QUEUE_MAX, 'junk is ignored');
  t.clear();
  assert.deepEqual(t.queue, []);
  store.set('runQueue', 'garbage');
  assert.deepEqual(t.queue, []);
});

test('with sharing off (or not on the real site), nothing is queued or sent', async () => {
  const { t, sent, store } = fake({ enabled: false });
  await t.report(run());
  await t.flush();
  assert.equal(sent.length, 0);
  assert.equal(store.get('runQueue'), null);
  assert.equal(store.get('playerId'), null, 'no id is even made');
});

// ---- the server

/** A fake D1 database and rate limiter. */
function env({ allow = true } = {}) {
  const rows = [], execs = [];
  return {
    rows, execs,
    DB: {
      exec: async (sql) => { execs.push(sql); },
      prepare: (sql) => ({ bind: (...v) => ({ run: async () => { rows.push({ sql, v }); } }) }),
    },
    LIMITER: { limit: async () => ({ success: allow }) },
  };
}
const post = (body, path = '/api/run', method = 'POST') => new Request(`https://funkytruck.petercdavidson.com${path}`,
  { method, body: method === 'POST' ? (typeof body === 'string' ? body : JSON.stringify(body)) : undefined });

test('the server stores a good run, without anything about the sender', async () => {
  const e = env();
  const p = runPayload(run(), '1.27.3', PID);
  const res = await worker.fetch(post(p), e);
  assert.equal(res.status, 204);
  assert.equal(e.rows.length, 1);
  assert.match(e.execs[0], /CREATE TABLE IF NOT EXISTS runs/);
  const v = e.rows[0].v;
  assert.equal(v.length, 12);
  assert.deepEqual(v.slice(1), ['1.27.3', PID, 2, 'finish', 4000, 4000, 2, 1, 1, 0, 0]);
  assert.equal(typeof v[0], 'number', 'when it arrived');
});

test('the server turns away bad runs, other paths and methods, and floods', async () => {
  const e = env();
  assert.equal((await worker.fetch(post({ ...runPayload(run(), '1.27.3', PID), track: 12 }), e)).status, 400);
  assert.equal((await worker.fetch(post('{not json'), e)).status, 400);
  assert.equal((await worker.fetch(post('x'.repeat(5000)), e)).status, 413);
  assert.equal((await worker.fetch(post(null, '/api/run', 'GET'), e)).status, 405);
  assert.equal((await worker.fetch(post({}, '/api/other'), e)).status, 404);
  assert.equal((await worker.fetch(post(runPayload(run(), '1.27.3', PID)), env({ allow: false }))).status, 429);
  assert.equal(e.rows.length, 0);
});

test('the client and the server agree on what a good run is', () => {
  const good = [run(), run({ result: 'wreck' }), run({ result: 'quit', clock: 1 }), run({ track: 9, level: 8 })];
  for (const r of good) assert.ok(checkRun(runPayload(r, '1.27.3', PID)), JSON.stringify(r));
  assert.equal(checkRun({ ...runPayload(run(), '1.27.3', PID), damage: 1 }), null, 'flags are true or false');
  assert.equal(checkRun({ ...runPayload(run({ result: 'quit' }), '1.27.3', PID), time: 5 }), null, 'only a finish has a time');
  assert.equal(checkRun([]), null);
});
