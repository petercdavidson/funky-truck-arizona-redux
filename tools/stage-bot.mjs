// stage-bot.mjs — a bot that finishes the nine stages with damage on, as a Stages run counts.
//
//   node tools/stage-bot.mjs [stage 1-9 ...]     (all nine when none are given)
//
// The game is deterministic (a fixed 70 steps a second; its random numbers only scatter dirt), so
// this bot plans rather than reacts: it copies the whole game (`cloneGame`), tries inputs from a
// copy, and keeps whatever gets somewhere new. It's a search in the style of Go-Explore: the
// places the truck has been are cells (where it is, how fast and which way it's going, how it's
// turned), each keeping the best way found to get there (least damage, then soonest). It picks a
// cell, often one far along, and drives on from it with random inputs held for a while, adding
// the cells that reaches. Backing up for a run-up, easing over a drop, waiting to land level all
// come out of that: they're simply what reaches further without wrecking.
//
// A run found is replayed from the start in a fresh game, in Practice and then as a real Stages
// run (damage on, tricks on), and kept, as its inputs, in tests/fixtures/stage-runs.json, which
// tests/stage-bot.test.mjs replays: every stage must still be finished. (So if the truck's physics
// or a stage changes, rerun this.) `?test=bot&stage=N` in the game plays a run back on screen.

import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { Game } from '../src/game.js';

const data = JSON.parse(readFileSync(new URL('../assets/levels.json', import.meta.url)));
const OUT = new URL('../tests/fixtures/stage-runs.json', import.meta.url);
const memoryStore = () => { const m = new Map(); return { get: (k) => (m.has(k) ? m.get(k) : null), set: (k, v) => m.set(k, v) }; };

/** Inputs: a gas (0 none, 1 up, 2 down) and a lean (0 none, 1 left = back, 2 right = forwards), as one number gas * 3 + lean. */
export const ACTIONS = 9;
export function keysFor(a, keys) {
  const gas = Math.floor(a / 3), lean = a % 3;
  keys.up = gas === 1; keys.down = gas === 2; keys.left = lean === 1; keys.right = lean === 2;
  return keys;
}
/** Steps each input is held for (a tenth of a second). */
export const CHUNK = 7;

/** A game ready to drive stage `s` (0-8) with damage on: Practice (as Stages, without its ghost) or a real Stages run. */
export function newRun(s, mode = 'practice') {
  const g = new Game(data, { store: memoryStore(), random: () => 0.5 });
  g.practiceDamage = true; g.trialRetro = false; g.trialTricks = true; g.ghostOn = false;
  if (mode === 'trial') g.startTrial(s); else g.startPractice(s);
  return g;
}

/**
 * A copy of the whole game that can be driven on without changing the original. What never
 * changes during a run (the levels, the collision worlds, storage) is shared, not copied.
 */
export function cloneGame(g) {
  const seen = new Map();
  for (const o of [g.data, g.levelData, g.world, g.thin, g.weedW, g.store, g.tileTable, g.stats, g.realStats]) if (o && typeof o === 'object') seen.set(o, o);
  const copy = (v) => {
    if (v === null || typeof v !== 'object') return v;
    const s = seen.get(v);
    if (s) return s;
    if (Array.isArray(v)) { const a = new Array(v.length); seen.set(v, a); for (let i = 0; i < v.length; i++) a[i] = copy(v[i]); return a; }
    if (ArrayBuffer.isView(v)) { const c = v.slice(); seen.set(v, c); return c; }
    if (v instanceof Map) { const m = new Map(); seen.set(v, m); for (const [k, x] of v) m.set(k, copy(x)); return m; }
    if (v instanceof Set) { const m = new Set(); seen.set(v, m); for (const x of v) m.add(copy(x)); return m; }
    const o = Object.create(Object.getPrototypeOf(v)); seen.set(v, o);
    for (const k of Object.keys(v)) o[k] = copy(v[k]);
    return o;
  };
  return copy(g);
}

/** Drive `g` on with input `a` for CHUNK steps (fewer if the run ends). */
function chunk(g, a) {
  keysFor(a, g.keys);
  for (let i = 0; i < CHUNK && g.screen === 'playing'; i++) g.step();
}

/** Which cell a game is in. */
function cellOf(g) {
  const t = g.truck, vx = t.T[0] - t.P[0], vy = t.T[1] - t.P[1];
  const bx = Math.floor(t.T[0] / 48), by = Math.floor(t.T[1] / 48);
  const sv = Math.max(-9, Math.min(9, Math.round(vx / 1.5))), sy = Math.max(-3, Math.min(3, Math.round(vy / 3)));
  const rot = Math.round((((t.bodyRot % 360) + 360) % 360) / 45) % 8;
  return `${bx},${by},${sv},${sy},${rot}`;
}

/** A random number generator from a seed (the search's own: the game's never matters). */
function rng(seed) { let s = seed % 2147483647 || 1; return () => (s = (s * 16807) % 2147483647) / 2147483647; }

/**
 * Search for a run that finishes stage `s`. Returns its inputs (one per CHUNK steps), or null.
 * `budget`: steps simulated at most.
 */
export function search(s, { budget = 6e6, seed = 1, log = () => {}, onEnd = null } = {}) {
  const R = rng(seed);
  const start = newRun(s);
  const finishX = start.levelData.finish ?? start.levelData.width * 64;
  const cells = new Map();
  const node = (g, parent, a) => ({ g, parent, a, depth: parent ? parent.depth + 1 : 0, damage: g.damage, x: g.truck.T[0], visits: 0 });
  const root = node(start, null, -1);
  cells.set(cellOf(start), root);
  const better = (n, o) => n.damage < o.damage - 30 || (n.damage <= o.damage + 30 && n.depth < o.depth);
  let steps = 0, front = root.x, list = [root], dirty = false, round = 0;
  const inputs = (n) => { const out = []; for (let p = n; p.parent; p = p.parent) out.push(p.a); return out.reverse(); };
  while (steps < budget) {
    round++;
    if (dirty) { list = [...cells.values()]; dirty = false; }
    // Pick where to go from: mostly near the front, sometimes anywhere (fewer visits first).
    let from;
    if (R() < 0.6) {
      // (of three picked at random near the front: the least damaged, then the least tried)
      const near = list.filter((n) => n.x > front - 400);
      for (let k = 0; k < 3; k++) {
        const c = near[Math.floor(R() * near.length)];
        if (!from || c.damage + c.visits * 15 < from.damage + from.visits * 15) from = c;
      }
    } else {
      const a = list[Math.floor(R() * list.length)], b = list[Math.floor(R() * list.length)];
      from = a.visits <= b.visits ? a : b;
    }
    from.visits++;
    // Drive on from there: half the time random inputs, each held a while; half the time as a
    // decent player would (full gas, leaning to keep level, each time with its own idea of level),
    // with now and then something else for a moment.
    let g = cloneGame(from.g), parent = from, a = Math.floor(R() * ACTIONS);
    const len = 4 + Math.floor(R() * 30), player = R() < 0.5;
    const noseUp = -5 - R() * 30, noseDown = 10 + R() * 40, gas = R() < 0.85 ? 1 : 0, slip = R() * 0.15;
    for (let k = 0; k < len; k++) {
      if (player) {
        const rot = g.truck.bodyRot;
        a = R() < slip ? Math.floor(R() * ACTIONS) : gas * 3 + (rot < noseUp ? 2 : rot > noseDown ? 1 : 0);
      } else if (R() < 0.35) a = Math.floor(R() * ACTIONS);
      chunk(g, a); steps += CHUNK;
      if (g.screen !== 'playing') {
        if (g.finished && !g.wrecked) {
          const run = [...inputs(parent), a];
          log(`stage ${s + 1}: finished after ${steps} steps searched, ${cells.size} cells, a run of ${run.length * CHUNK} steps`);
          return run;
        }
        break;   // wrecked: nothing to keep
      }
      const n = node(g, parent, a), key = cellOf(g), old = cells.get(key);
      if (!old || better(n, old)) {
        if (old) n.visits = old.visits;
        cells.set(key, n); dirty = true;
        if (n.x > front) front = n.x;
        // (the next step goes on from a copy: this one is kept as the cell's)
        g = cloneGame(g);
      }
      parent = n;
    }
    if (round % 2000 === 0) log(`stage ${s + 1}: ${steps} steps, ${cells.size} cells, front ${Math.round(front)} of ${finishX}`);
  }
  onEnd?.(cells);
  return null;
}

/** Play `run` (inputs) from the start of stage s in a fresh game: { finished, wrecked, damage, steps, clock, counts }. */
export function replay(s, run, mode = 'practice') {
  const g = newRun(s, mode);
  let steps = 0;
  for (const a of run) {
    keysFor(a, g.keys);
    for (let i = 0; i < CHUNK && g.screen === 'playing'; i++) { g.step(); steps++; }
    if (g.screen !== 'playing') break;
  }
  // (let it roll on over the line, in case the last input ended just short)
  keysFor(0, g.keys);
  for (let i = 0; i < 200 && g.screen === 'playing'; i++) { g.step(); steps++; }
  return { finished: !!g.finished && !g.wrecked, wrecked: !!g.wrecked, damage: g.damage, steps, clock: g.clock, counts: mode === 'trial' ? g.timeCounts : undefined };
}

/** The runs, packed: each a string of digits (an input per CHUNK steps). */
export function loadRuns() {
  if (!existsSync(OUT)) return {};
  return JSON.parse(readFileSync(OUT, 'utf8')).runs;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const want = process.argv.slice(2).map((v) => Number(v) - 1).filter((v) => v >= 0 && v < 9);
  const stages = want.length ? want : [0, 1, 2, 3, 4, 5, 6, 7, 8];
  const runs = loadRuns();
  for (const s of stages) {
    const t0 = Date.now();
    let run = null;
    for (let seed = 1; !run && seed <= 5; seed++) run = search(s, { seed, log: (m) => console.log(m) });
    if (!run) { console.log(`stage ${s + 1}: no run found`); continue; }
    const p = replay(s, run), t = replay(s, run, 'trial');
    console.log(`stage ${s + 1}: replayed: practice ${JSON.stringify(p)}; stages run ${JSON.stringify(t)} (${((Date.now() - t0) / 1000).toFixed(0)} s)`);
    if (p.finished && t.finished) runs[s + 1] = run.join('');
  }
  writeFileSync(OUT, JSON.stringify({
    about: 'Runs that finish each stage with damage on, found by tools/stage-bot.mjs: an input every 7 steps (gas * 3 + lean; gas 0 none, 1 up, 2 down; lean 0 none, 1 back, 2 forwards). Rerun the tool if the physics or the stages change.',
    runs,
  }, null, 1) + '\n');
}
