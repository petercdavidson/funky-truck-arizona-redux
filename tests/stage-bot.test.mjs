// The stage bot (tools/stage-bot.mjs): its runs still finish every stage, with damage on, as a
// Stages run that counts. They're inputs, replayed: if the truck's physics or a stage changes,
// this fails, and the bot is run again to find new ones.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadRuns, replay, cloneGame, newRun, keysFor, CHUNK } from '../tools/stage-bot.mjs';

const runs = loadRuns();

test('the stage bot has a run for each of the nine stages', () => {
  for (let s = 1; s <= 9; s++) assert.ok(runs[s], `stage ${s}`);
});

for (let s = 1; s <= 9; s++) {
  test(`the stage bot finishes stage ${s} with damage on, a time that counts`, { skip: !runs[s] }, () => {
    const r = replay(s - 1, [...runs[s]].map(Number), 'trial');
    assert.ok(r.finished, `stage ${s}: ${JSON.stringify(r)}`);
    assert.equal(r.counts, true);
  });
}

test('a copied game drives on exactly as the original does (what the bot\'s search depends on)', () => {
  const g = newRun(4), acts = [4, 4, 5, 3, 7, 4, 1, 0];
  const drive = (x, from, to) => { for (let i = from; i < to; i++) { keysFor(acts[i % 8], x.keys); for (let k = 0; k < CHUNK && x.screen === 'playing'; k++) x.step(); } };
  drive(g, 0, 30);
  const c = cloneGame(g);
  drive(g, 30, 80); drive(c, 30, 80);
  assert.equal(c.truck.T.join(), g.truck.T.join());
  assert.equal(c.damage, g.damage);
});
