// Where the body hits the ground is noted for its damage marks (game.hits, render-damage.js hitFrame).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Game, HIT_DIRS } from '../src/game.js';
import { turnOver } from './helpers.mjs';

const data = JSON.parse(readFileSync(new URL('../assets/levels.json', import.meta.url)));

test('a truck dropped on its roof takes its damage on the roof side of the body', () => {
  const g = new Game(data);
  g.practiceDamage = true;
  g.startPractice(0);
  for (let i = 0; i < 150; i++) g.step();
  assert.ok(g.hits.every((h) => h === 0), 'no hits from driving along');
  turnOver(g.truck);
  for (let i = 0; i < 60; i++) g.step();
  const total = g.hits.reduce((a, b) => a + b, 0);
  assert.ok(total > 0 && total <= g.damage, `hits noted (${total} of ${g.damage} damage)`);
  // the roof faces up in the body's own frame: a quarter turn anticlockwise from the front
  const roof = (HIT_DIRS * 3) / 4;
  const near = g.hits.reduce((a, h, d) => a + (Math.min(Math.abs(d - roof), HIT_DIRS - Math.abs(d - roof)) <= 4 ? h : 0), 0);
  assert.ok(near / total > 0.8, `on the roof (${near} of ${total})`);
  g.startPractice(0);
  assert.ok(g.hits.every((h) => h === 0), 'a new run starts clean');
});

test('no hits are noted without damage', () => {
  const g = new Game(data);
  g.practiceDamage = false;
  g.startPractice(0);
  for (let i = 0; i < 150; i++) g.step();
  turnOver(g.truck);
  for (let i = 0; i < 60; i++) g.step();
  assert.ok(g.hits.every((h) => h === 0));
});
