// sandbox.js — Sandbox Mode's settings, and its traffic (rival and enemy cars). No DOM access
// (runs under Node for tests).
//
// Sandbox is Endless's course, any stage or any stunt track, with no damage, unlimited boost,
// jumps and missiles, and the physics turned up (or down) as you like. Stages keep their finish
// line. Each setting is a list of choices; what's saved is which one is chosen (an index), as
// `funkytruck.sandbox`. They can be changed on the Sandbox screen before a run, and from the pause
// menu's Tweaks during one. Nothing done in Sandbox counts towards the High Scores screen.
//
// Traffic is Battle's trucks (battle.js): rival cars drive your way, like Rally's racers; enemy
// cars come at you, like Battle's. On a stage they're spread along the track. On Endless's course
// and the stunt tracks they loop: one that's been out of sight for a while comes back, just out
// of view (an enemy ahead of you, a rival on the other side from where it went).

import { BATTLE, enemyLook } from './battle.js';

const TILE = 64;
const COUNTS = [0, 1, 2, 3, 4, 6, 8].map((n) => [n, n ? String(n) : 'None']);

/**
 * The settings: key, name, the choices [value, label], the default choice, `live` false for
 * those only set before a run (the track), and `info`: what it does, for its (i) button.
 */
export const SANDBOX_ROWS = [
  { key: 'course', name: 'Track', choices: [], dflt: 0, live: false }, // filled in by the game: Endless, the stages, the stunt tracks
  { key: 'power', name: 'Drive Power', choices: [[0.5, '×½'], [1, '×1'], [1.5, '×1.5'], [2, '×2'], [3, '×3'], [5, '×5']], dflt: 1 },
  { key: 'gravity', name: 'Gravity', choices: [[0, 'None'], [0.17, 'Moon'], [0.5, 'Low'], [1, 'Earth'], [1.6, 'High'], [2.5, 'Jupiter']], dflt: 3 },
  { key: 'spin', name: 'Air Spin', choices: [[0.5, '×½'], [1, '×1'], [2, '×2'], [4, '×4']], dflt: 1 },
  { key: 'springs', name: 'Suspension', choices: [[0.03, 'Floppy'], [0.1, 'Normal'], [0.25, 'Stiff'], [0.7, 'Rigid']], dflt: 1 },
  { key: 'boostPower', name: 'Boost Power', choices: [[1, '×1'], [2, '×2'], [4, '×4'], [8, '×8']], dflt: 0 },
  { key: 'jump', name: 'Jump Power', choices: [[0.5, '×½'], [1, '×1'], [2, '×2'], [3, '×3'], [5, '×5']], dflt: 1 },
  { key: 'airJumps', name: 'Air Jumps', choices: [[false, 'Off'], [true, 'On']], dflt: 0 },
  { key: 'rivals', name: 'Rival Cars', choices: COUNTS, dflt: 0,
    info: 'Trucks going your way, to race. They drive the track as you do, come back over a bump, and back up for a run-up when they\'re stuck. They can\'t be wrecked, but you can bump them about and blow them around with missiles. On Endless, Flat, Battlefield and the stunt tracks, one left behind comes back just out of view ahead.' },
  { key: 'enemies', name: 'Enemy Cars', choices: COUNTS, dflt: 0,
    info: 'Trucks coming at you, firing missiles of their own. Take them out with your missiles, by ramming them, or by landing on them (a stomp). Their missiles can\'t wreck you (Sandbox has no damage) and you can shoot them down. Your missiles go for enemy cars first, then rival cars, then birds.' },
  { key: 'birds', name: 'Birds', choices: [[0, 'None'], [8, 'A Few'], [18, 'Lots'], [40, 'Tons']], dflt: 1 },
  { key: 'weeds', name: 'Tumbleweeds', choices: [[0, 'None'], [3, 'A Few'], [8, 'Lots'], [20, 'Tons']], dflt: 1 },
  { key: 'rocks', name: 'Rocks', choices: [[0, 'None'], [0.1, 'A Few'], [0.25, 'Lots'], [1, 'Tons']], dflt: 0,
    info: 'Rocks standing on the ground. They\'re part of the ground: drive over them. They never stand close enough together to wedge a truck between them. They stand in the same places every time.' },
  { key: 'plants', name: 'Plants', choices: [[0, 'None'], [0.15, 'A Few'], [1, 'Lots'], [2, 'Tons']], dflt: 0,
    info: 'Cactuses and bushes standing on the ground, rooted: hit one too gently and it stops you, hard enough and it comes out, goes flying and drops away behind the ground. A bush gives way to a push, the tallest cactus needs a run at it, and missiles uproot them all. With Tons they stand side by side. They stand in the same places every time.' },
  { key: 'autopilot', name: 'Autopilot', choices: [['off', 'Off'], ['level', 'Land Level'], ['cruise', 'Cruise'], ['drive', 'Drive Itself']], dflt: 0,
    info: 'Land Level tilts the truck in the air so it lands on its wheels. Cruise does that and holds the gas down for you. Drive Itself drives as the rival cars do: it leans to keep its nose down on climbs, backs up for a run-up when it\'s stuck, and turns itself back over. Whatever you press takes over that much of it.' },
  { key: 'slow', name: 'Slow Motion', choices: [[1, 'Off'], [0.5, 'Half'], [0.25, 'Quarter']], dflt: 0 },
  { key: 'hitboxes', name: 'Hitboxes', choices: [[false, 'Hidden'], [true, 'Shown']], dflt: 0 },
];
export const SANDBOX_ROW = Object.fromEntries(SANDBOX_ROWS.map((r) => [r.key, r]));

/**
 * The default settings: { key: choice index } (and `boost1`: Boost Power's choices start at ×1;
 * `flat1`: the tracks include Flat and Battlefield, before the stages saved into the game).
 */
export function defaultSandbox() { return { ...Object.fromEntries(SANDBOX_ROWS.map((r) => [r.key, r.dflt])), boost1: true, flat1: true }; }

/** Saved settings, checked: anything missing or out of range goes back to its default. `courses` is how many tracks there are. */
export function validSandbox(v, courses = 13) {
  const s = defaultSandbox();
  if (!v || typeof v !== 'object') return s;
  // (saved before 1.24.26, Boost Power had ×½ first: one choice further along)
  if (!v.boost1 && Number.isInteger(v.boostPower)) v = { ...v, boostPower: Math.max(0, v.boostPower - 1) };
  // (saved before 1.26.15, rocks and plants were one setting, Terrain Extras: None, A Few, Lots)
  if (Number.isInteger(v.extras) && v.extras >= 0 && v.extras < 3 && v.rocks === undefined && v.plants === undefined) v = { ...v, rocks: v.extras, plants: v.extras };
  for (const r of SANDBOX_ROWS) {
    const n = r.key === 'course' ? courses : r.choices.length;
    if (Number.isInteger(v[r.key]) && v[r.key] >= 0 && v[r.key] < n) s[r.key] = v[r.key];
  }
  return s;
}

/** The chosen value of setting `key`. */
export const sandboxValue = (settings, key) => SANDBOX_ROW[key].choices[settings[key]]?.[0];

/** Boost, jumps and missiles never run out in Sandbox; these are its weapons' settings. */
function sandboxTune(v) {
  return {
    boostPush: BATTLE.boost.push * v('boostPower'),
    jump: BATTLE.jump * v('jump'),
    unlimitedBoost: true,
    unlimited: true,
    airJumps: v('airJumps'),
    fireCooldown: 9,
  };
}

/**
 * Put the settings into the game: your truck's power, gravity, spin and springs, the weapons'
 * tuning, and the traffic (cars added or taken away to match).
 */
export function applySandbox(game) {
  const S = game.sandbox, v = (k) => sandboxValue(S, k), t = game.truck;
  t.power = v('power');
  t.gravity = 0.11 * v('gravity');
  t.tiltPower = v('spin');
  t.springK = v('springs');
  if (game.wreck) game.wreck.gravity = t.gravity;
  game.critters?.setCounts(v('birds'), v('weeds'));
  game.extras?.set(v('rocks'), v('plants'));
  const b = game.battle;
  if (!b) return;
  Object.assign(b.tune, sandboxTune(v));
  for (const e of b.bots) matchTruck(game, e);
  setTraffic(game, v('rivals'), v('enemies'));
}

/** A car's springs and spin follow yours (its gravity does too: see Battle.stepEnemy). */
function matchTruck(game, e) {
  e.truck.springK = game.truck.springK;
  e.truck.tiltPower = game.truck.tiltPower;
  if (e.racer) e.truck.power = e.skill * game.truck.power;
}

/** Whether the cars loop (Endless's course and the stunt tracks: tracks with no finish). */
export const trafficLoops = (game) => game.onCourse || game.isStunt;

/** The right-hand edge of the view, in the world. */
const viewRight = (game) => game.camX + game.viewW * game.zoom;
/** Whether a car at x (and the room it takes up) would be in the view. */
const inView = (game, x, m = 140) => x > game.camX - m && x < viewRight(game) + m;
/** The cars of a list that are staying (not on their way out: see setTraffic). */
const staying = (list) => list.filter((e) => !e.leaving);

/**
 * Add or take away cars until there are `rivals` rival cars and `enemies` enemy cars. Cars never
 * appear or vanish in view: new ones come in just out of view (rivals always to your right), and
 * ones taken away go when they're next out of sight (`leaving`; see stepTraffic).
 */
export function setTraffic(game, rivals, enemies) {
  const b = game.battle, you = game.truck.T[0];
  // too many: the ones furthest from you go (at once if out of view, else once they are)
  const far = (list) => list.sort((p, q) => Math.abs(q.centre[0] - you) - Math.abs(p.centre[0] - you));
  for (const [list, want] of [[b.racers, rivals], [b.enemies, enemies]]) {
    for (const e of list) e.leaving = false;
    const order = far(list.slice());
    for (const e of order.slice(0, Math.max(0, order.length - want))) e.leaving = true;
  }
  for (const e of b.bots.slice()) if (e.leaving && !b.onScreen(e)) dropCar(b, e);
  // too few: rivals just out of view to your right; enemies spread along the track, or just out of view
  for (let n = rivals - staying(b.racers).length, x = Math.max(you + 260, viewRight(game) + 180); n > 0; n--) {
    for (let tries = 0; tries < 8; tries++, x += 140) {
      if (b.racers.some((e) => Math.abs(e.centre[0] - x) < 140)) continue;
      if (addRival(game, x)) break;
    }
    x += 160;
  }
  const missing = enemies - staying(b.enemies).length;
  if (missing <= 0) return;
  if (trafficLoops(game)) { for (let n = 0; n < missing; n++) comeBack(game, null); return; }
  // On a stage: spread evenly between just out of view ahead of you and the finish.
  const from = Math.max(you + 500, viewRight(game) + 200), to = (game.levelData.width - 12) * TILE;
  for (let i = 0; i < missing; i++) {
    const x = to > from ? from + (to - from) * (i + 0.5) / missing : from + 300 * i;
    addFoe(game, x);
  }
}

function addRival(game, x, look = enemyLook(game.look, game.random)) {
  const end = (game.levelData.width - 4) * TILE;
  if (x < 4 * TILE || x > end) return null;
  const e = game.battle.addRacer(look, x);
  if (e) { e.skill = 0.9 + game.random() * 0.2; matchTruck(game, e); }
  return e;
}

function addFoe(game, x, kind) {
  const end = (game.levelData.width - 4) * TILE;
  if (x < 4 * TILE || x > end) return null;
  const kinds = ['basher', 'speeder', 'heavy', 'gunner'];
  const e = game.battle.addEnemy(kind || kinds[Math.floor(game.random() * kinds.length)], x);
  if (e) matchTruck(game, e);
  return e;
}

/** How long (steps) a car can be out of sight before it comes back, when the cars loop. */
export const AWAY_FOR = 140;

/** Take car e out of the game. */
function dropCar(b, e) {
  const list = e.racer ? b.racers : b.enemies, i = list.indexOf(e);
  if (i >= 0) list.splice(i, 1);
}

/**
 * Bring a car back just out of view, ahead of you (to the right): an enemy comes at you again,
 * a rival passes you again. `e` null adds a new enemy. On a short track with no room out of view
 * to the right, it comes back wherever is out of view.
 */
export function comeBack(game, e) {
  const b = game.battle, right = viewRight(game);
  const rival = !!e?.racer;
  // Just out of view to the right first; on a short track with no room there, anywhere out of
  // view (furthest right first).
  const spots = rival ? [right + 220, right + 440, right + 700] : [right + 220, right + 520];
  for (let x = (game.levelData.width - 5) * TILE; x > 4 * TILE; x -= 150) if (!spots.includes(x)) spots.push(x);
  if (e) dropCar(b, e);
  for (const x of spots) {
    if (inView(game, x)) continue;
    const busy = b.bots.some((o) => !o.wreck && Math.abs(o.centre[0] - x) < 150);
    if (busy) continue;
    const back = rival ? addRival(game, x, e.look) : addFoe(game, x, e?.kind);
    if (back) return back;
  }
  return null;
}

/** Each step of a Sandbox run: cars on their way out go once out of sight; on looping tracks, cars out of sight for a while come back. */
export function stepTraffic(game) {
  const b = game.battle;
  if (!b) return;
  for (const e of b.bots.slice()) if (e.leaving && !b.onScreen(e)) dropCar(b, e);
  if (!trafficLoops(game)) return;
  for (const e of b.bots.slice()) {
    // (a wreck comes back as a new car once it's out of sight)
    e.away = b.onScreen(e) ? 0 : (e.away || 0) + 1;
    if (e.away > AWAY_FOR) comeBack(game, e);
  }
  // Any that fell out of the world come back too.
  if (b.steps % 35 === 0) {
    const v = (k) => sandboxValue(game.sandbox, k);
    if (staying(b.racers).length < v('rivals') || staying(b.enemies).length < v('enemies')) setTraffic(game, v('rivals'), v('enemies'));
  }
}

/**
 * Sandbox's Autopilot: 'level' tilts the truck in the air to land on its wheels; 'cruise' holds the
 * gas too; 'drive' drives itself as the rival cars do (leaning to keep its nose down on climbs,
 * backing up for a run-up when it's stuck, flipping back over when it's on its roof). Whatever you
 * press yourself wins: the gas or brake, or a tilt either way, takes over that much of it.
 * `updateAutopilot` runs once a step (it keeps what it needs: game.auto); `autopilotKeys` only reads.
 */
/**
 * Backing up: by distance, not time. `backUp` is how far (tiles) for each try at the same spot, in
 * turn: first the run-up Endless puts before every steep face (FACE.runUp in endless.js: from a
 * standstill there, holding the gas gets over), then shorter and longer ones (backing too far
 * down a hill behind can bring it in too fast, so it bounces off). `backFor` is the most steps
 * a back-up may take.
 */
export const AUTO = { level: 8, lookAhead: 10, stuckFor: 280, backUp: [6.5, 4.5, 8, 3.5, 5.5, 7], backFor: 280, flipAfter: 70 };

export function updateAutopilot(game) {
  const mode = game.mode === 'sandbox' ? sandboxValue(game.sandbox, 'autopilot') : 'off';
  const t = game.truck, a = (game.auto ||= { best: -Infinity, since: 0, backFor: 0, backTo: 0, tries: 0, roof: 0, rot: t.bodyRot, spin: 0 });
  // how fast it's turning (degrees a step, smoothed; across ±180 the short way)
  const d = ((t.bodyRot - a.rot + 540) % 360) - 180;
  a.spin += (d - a.spin) * 0.5; a.rot = t.bodyRot;
  // (how far along it is: the world's scrolling, on Endless, taken out)
  const x = t.T[0] + (game.shiftTotal?.[0] || 0);
  if (mode !== 'drive' || game.wreck || !game.landed) { a.since = 0; a.backFor = 0; a.roof = 0; a.best = x; return; }
  if (a.backFor > 0) { if (--a.backFor > 0 && x <= a.backTo) a.backFor = 0; }   // (far enough back: go)
  else if (x > a.best + 1) { if (x > a.best + 2 * 64) a.tries = 0; a.best = x; a.since = 0; }
  else if (++a.since > AUTO.stuckFor) {
    // stuck: back up for a run-up (a different length each try here, from the furthest it got,
    // as it may have rolled back since), then go again
    a.backTo = Math.max(x, a.best) - AUTO.backUp[a.tries++ % AUTO.backUp.length] * 64;
    a.backFor = AUTO.backFor; a.since = 0; a.best = x;
  }
  a.roof = Math.abs(t.bodyRot) > 100 ? a.roof + 1 : 0;
  if (a.roof > AUTO.flipAfter && game.canUpright) { a.roof = 0; game.upright(); }
}

/** Whether Sandbox's Autopilot is on (any of its settings: they all level the truck in the air). */
export const autopilotOn = (game) => game.mode === 'sandbox' && sandboxValue(game.sandbox, 'autopilot') !== 'off';

export function autopilotKeys(game, k) {
  const mode = game.mode === 'sandbox' ? sandboxValue(game.sandbox, 'autopilot') : 'off';
  if (!mode || mode === 'off' || game.wreck) return k;
  const t = game.truck, a = game.auto || { spin: 0, backFor: 0 };
  const air = !t.rearContact && !t.frontContact && game.airSteps > 2;
  const out = { ...k };
  const tilting = k.left || k.right, pedal = k.up || k.down;
  if (!tilting) {
    // where it'll be pointing in a moment (so it doesn't swing past level)
    const rot = t.bodyRot + a.spin * AUTO.lookAhead;
    if (air) { out.right = rot < -AUTO.level; out.left = rot > AUTO.level; }
    else if (mode === 'drive') {
      if (a.backFor > 0) { out.left = t.bodyRot > 25; out.right = t.bodyRot < -25; }
      else { out.right = t.bodyRot < -15; out.left = t.bodyRot > 35; }
    }
  }
  if (!pedal && (mode === 'cruise' || mode === 'drive')) {
    if (mode === 'drive' && a.backFor > 0) out.down = true; else out.up = true;
  }
  return out;
}
