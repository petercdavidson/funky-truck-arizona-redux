// extras.js — Sandbox's terrain extras: rocks, cactuses and bushes standing on the ground. No DOM
// access (runs under Node for tests).
//
// Where they stand comes from a hash of the track's columns, the same every time (driving back
// finds them where they were), on gentle ground under open sky, clear of the start, the finish and
// the run-ups to steep faces. It uses none of the game's random numbers.
//
// Rocks are part of the ground: their outlines go into the collision worlds (CollisionWorld's
// `lines`), so wheels, cabs, wrecks, tumbleweeds and missiles all meet them as they do the ground.
//
// Cactuses and bushes are rooted. They stop what drives into them, and lean, but each hit strains
// their roots by how hard it is (less for one pressing down on them); the strain dies away, and if it
// passes their `strength` first, they come out and go flying, taking some of the truck's speed. So
// a gentle nudge never uproots a cactus, and a bush gives way to a steady push. Missiles' blasts
// uproot them too. Each solid hit that doesn't uproot one wears its roots down a bit, so a truck
// with no room for a run-up gets through in a few goes (leaning on one never does).
//
// Once uprooted, one is only for show (`Loose`): it goes flying, spinning, touching nothing, then
// falls down behind the ground (it's drawn behind it, as the standing ones are) and is gone. It
// doesn't grow back during the run.

import { circles } from './battle.js';
import { hash2 } from './critters.js';
import { nearestOnPolygon } from './wreck.js';
import { EXTRA_SHAPES } from './extra-shapes.js';

const TILE = 64;

/**
 * The kinds. `slope`: the steepest ground (radians) it stands on, and
 * `climb`, the steepest going up to the right (a truck climbing has no speed to spare); `stands`: the share of the
 * ground's slope it leans with; `base`: how much of its width is its foot. Plants: `strength`, how
 * hard a hit uproots one (px/step of a truck like yours, 1 is 9.8 km/h), and `mass` (a truck is 1).
 * `weight`: how many of the plants are this one.
 */
export const EXTRA_KINDS = {
  rock: { slope: 0.4, stands: 1, base: 0.84 },
  bush: { slope: 0.65, stands: 1, base: 0.6, strength: 1.2, mass: 0.05, weight: 0.36 },
  cactus_1: { slope: 0.6, stands: 0.9, base: 0.7, strength: 2.4, mass: 0.16, weight: 0.24 },
  cactus_2: { slope: 0.5, climb: 0.2, stands: 0.6, base: 0.75, strength: 3, mass: 0.26, weight: 0.18 },
  cactus_0: { slope: 0.6, climb: 0.2, stands: 0.3, base: 0.3, strength: 4.2, mass: 0.34, weight: 0.22 },
};
const PLANTS = Object.keys(EXTRA_KINDS).filter((k) => EXTRA_KINDS[k].strength);

export const EXTRAS = {
  size: [0.85, 0.3],       // how big: at least this (times the art's size), and up to this much more
  rockEvery: 5,            // rocks only stand in every so many columns (so never close enough together to wedge a truck), and no plant beside one
  startClear: 330,         // px either side of the start
  finishClear: 200,        // px before the finish line
  runUp: 7, steep: 90,     // none but bushes this many columns before ground climbing more than this many px a column (54°)
  brow: 3, brisk: 36,      // none with a `climb` this many columns after ground climbing more than this many px a column (29°): just over a hill's top, a truck has no speed left
  sink: 3,                 // px the foot is sunk into the ground (they're drawn behind it)
  rough: 5,                // px the ground under the foot may be off a straight line
  hollow: [[96, 128], 12], // no rock with ground this far either side (px) higher than this over its line: in a dip, a truck's wheels on the rises either side would leave it perched on the rock
  relax: 0.9,              // the share of the strain on its roots a plant keeps each step
  down: 0.35,              // how much a push straight down strains them (a push sideways: 1)
  give: 0.15,              // the share of its speed into a rooted plant a truck bounces back with...
  bounce: 0.25,            // one that's uprooted is sent off faster than what hit it, by this share
  tear: 0.15,              // the speed tearing one out costs a truck: this share of its strength
  perchFor: 60,            // steps a truck may be perched on one, no wheel on the ground, before it gives way
  substep: 14,             // px: anything moving further than this in a step is looked at this often along the way
  wearFrom: 1.2, wear: 0.08, worn: 0.35,   // a hit harder than this (px/step) wears its roots by this much of its strength per px/step, down to this share of it
  maxSpeed: 60, maxSpin: 0.15,  // px and radians a step: the fastest an uprooted one's sent off
  up: 3, toss: 0.35,       // px/step: it always goes up at least this fast, and this share of its speed more
  hidden: 8,               // px into the ground all of it must be to be out of sight behind it (gone)
  away: 300,               // px out of view, to a side or below, it's gone too
};

/** The outline of a `kind` (its points in its own frame), at `size`, flipped or not. */
function outlineOf(kind, size, flip) {
  return EXTRA_SHAPES[kind].outline.map(([x, y]) => [(flip ? -x : x) * size, y * size]);
}

/** Where the ground's surface is straight down from the sky at x (a world y), or null. */
export function surfaceAt(level, table, x) {
  const gx = Math.floor(x / TILE);
  if (gx < 0 || gx >= level.width) return null;
  const lx = Math.min(63, x - gx * TILE);
  let gy = 0;
  while (gy < level.height && !level.tiles[gy][gx]) gy++;
  let best = null;
  for (let r = gy; r < Math.min(level.height, gy + 3); r++) {
    const d = table[level.tiles[r][gx]] || [];
    for (let i = 0; i < d.length; i += 5) {
      // (lines facing up run right to left)
      const [x1, y1, x2, y2] = [d[i], d[i + 1], d[i + 2], d[i + 3]];
      if (x1 <= x2 || lx < x2 || lx > x1) continue;
      const y = r * TILE + y2 + (y1 - y2) * (lx - x2) / (x1 - x2);
      if (best === null || y < best) best = y;
    }
    if (best !== null) return best;
  }
  return null;
}

/** The deepest overlap of any of `cs` (circles, moved by (ox, oy)) with the outline: { pen, nx, ny (out of it), x, y, c }, or null. */
function deepest(poly, cs, ox = 0, oy = 0) {
  let best = null;
  for (const c of cs) {
    const x = c.x + ox, y = c.y + oy, q = nearestOnPolygon(poly, x, y);
    const pen = q.inside ? c.r + q.d : c.r - q.d;
    if (pen <= 0.01 || (best && pen <= best.pen)) continue;
    const s = (q.inside ? -1 : 1) / (q.d || 1e-6);
    best = { pen, nx: (x - q.x) * s, ny: (y - q.y) * s, x: q.x, y: q.y, c };
    if (q.d < 1e-6) { best.nx = 0; best.ny = -1; }
  }
  return best;
}

/**
 * A plant that's been uprooted: its middle (x, y; px, py a step ago, for drawing between steps),
 * how it's turned (ang; pang), and its velocity and spin. It flies and falls, hitting nothing.
 */
export class Loose {
  constructor({ kind, size, flip, x, y, ang, lean }) {
    const half = EXTRA_SHAPES[kind].h * size / 2, a = ang + lean;
    Object.assign(this, { kind, size, flip, half, x: x + Math.sin(a) * half, y: y - Math.cos(a) * half, ang: a, vx: 0, vy: 0, spin: 0 });
    this.px = this.x; this.py = this.y; this.pang = a;
    // (its outline about its middle, to tell when all of it's behind the ground)
    this.outline = outlineOf(kind, size, flip).map(([ox, oy]) => [ox, oy + half]);
  }

  /** Its outline's points in the world. */
  get pts() {
    const c = Math.cos(this.ang), s = Math.sin(this.ang);
    return this.outline.map(([x, y]) => [this.x + x * c - y * s, this.y + x * s + y * c]);
  }

  /** Send it off at (vx, vy), always upwards some, spinning `spin` radians a step. */
  launch(vx, vy, spin) {
    const X = EXTRAS, v = Math.hypot(vx, vy), k = Math.min(1, X.maxSpeed / (v || 1));
    this.vx = vx * k;
    this.vy = Math.min(vy * k, 0) - X.up - X.toss * v * k;
    this.spin = Math.max(-X.maxSpin, Math.min(X.maxSpin, spin));
  }

  step(gravity) {
    this.px = this.x; this.py = this.y; this.pang = this.ang;
    this.vy += gravity;
    this.x += this.vx; this.y += this.vy; this.ang += this.spin;
  }
}

export class Extras {
  /** @param game  the Game (its level, worlds, trucks and view) */
  constructor(game) {
    this.game = game;
    this.rocks = 0;              // how likely each rock's column is to have one
    this.plants = 0;             // how likely each column is to have a plant (over 1: and side by side too)
    this.spots = new Map();      // what stands in each column looked at so far: an extra, or null (see `key`)
    this.gone = new Set();       // the columns whose plant has been uprooted
    this.loose = [];             // uprooted plants on their way out of sight (Loose)
  }

  /** On a made-up course, columns are counted from the course's own start, so they keep their numbers as it scrolls. */
  get offset() { return this.game.onCourse ? Math.round(this.game.shiftTotal[0] / TILE) : 0; }

  /** What's standing: rocks and rooted plants. */
  get standing() { return [...this.spots.values()].filter(Boolean); }

  /** Whether there are any (rocks or plants). */
  get on() { return this.rocks > 0 || this.plants > 0; }

  /**
   * How many there are: `rocks`, how likely each of rocks' columns is to have one, and `plants`,
   * how likely any column is to have a plant (with no plant beside it; over 1, side by side too).
   * 0 plants: none, and any still flying go too.
   */
  set(rocks, plants) {
    if (rocks === this.rocks && plants === this.plants) return;
    const before = new Set(this.standing.map((e) => e.key));
    this.rocks = rocks; this.plants = plants;
    this.spots.clear();
    if (!plants) { this.gone.clear(); this.loose = []; }
    this.fill();
    // Switched on (or turned up) during a run: no plant comes in on top of a truck.
    if (plants) for (const car of this.cars()) for (const [k, e] of this.spots) {
      if (e && !before.has(k) && e.kind !== 'rock' && deepest(e.pts, car.circles)) { this.spots.set(k, null); this.gone.add(k); }
    }
    this.game.remakeWorlds();
  }

  /** Put extras in the columns of the level as it is now that haven't been looked at yet. */
  fill() {
    if (!this.on) return;
    const L = this.game.levelData, off = this.offset;
    for (let gx = 3; gx < L.width - 12; gx++) if (!this.spots.has(gx + off)) this.spots.set(gx + off, this.place(gx, gx + off));
  }

  /**
   * What stands in column gx of the level (`key` in `spots`), or null. On a looping track it's
   * the same in every repeat, so jumping back a repeat changes nothing.
   */
  place(gx, key) {
    const g = this.game, L = g.levelData, table = g.tileTable, X = EXTRAS, loop = L.loop;
    if (this.gone.has(key)) return null;
    const name = (c) => (loop && c >= loop.from ? loop.from + (c - loop.from) % loop.period : c);
    if (loop && name(gx) < loop.from + 2) return null;
    const seed = 70 + (g.onCourse ? 0 : g.level), H = (n, c = key) => hash2(name(c), n, seed);
    // A rock: only in every so many columns. Otherwise a plant, never beside a rock, and unless
    // there are more than 1, the lowest of its neighbours' too: never two side by side.
    const rock = (c) => (((name(c) % X.rockEvery) + X.rockEvery) % X.rockEvery) === 2 && H(2, c) < this.rocks;
    let kind = 'rock';
    if (!rock(key)) {
      const h = H(1);
      if (h >= this.plants || rock(key - 1) || rock(key + 1)) return null;
      if (this.plants <= 1 && (H(1, key - 1) < h || H(1, key + 1) <= h)) return null;
      let pick = H(3);
      kind = PLANTS.find((k) => (pick -= EXTRA_KINDS[k].weight) < 0) || PLANTS[0];
    }
    const K = EXTRA_KINDS[kind], S = EXTRA_SHAPES[kind], size = X.size[0] + X.size[1] * H(4), flip = H(5) < 0.5;
    const x = (gx + 0.5 + (H(6) - 0.5) * 0.5) * TILE, half = S.w * size * K.base / 2;
    if (Math.abs(x - (L.start[0] - this.offset * TILE)) < X.startClear) return null;
    if (!g.onCourse && !g.isStunt && x > g.finishX - X.finishClear) return null;
    const at = (dx) => surfaceAt(L, table, x + dx);
    // The ground under its foot: near enough straight, and not too steep...
    const yl = at(-half), yr = at(half);
    if (yl === null || yr === null) return null;
    const slope = Math.atan2(yr - yl, 2 * half), mid = (yl + yr) / 2;
    if (Math.abs(slope) > K.slope || -slope > (K.climb ?? K.slope)) return null;
    let off = 0;
    for (const f of [-0.5, 0, 0.5]) {
      const y = at(half * f);
      if (y === null) return null;
      off = Math.max(off, Math.abs(y - (mid + (yr - yl) / 2 * f)));
    }
    if (off > X.rough) return null;
    // ...going on a bit either side, neither dropping away nor rising over it...
    for (const d of [-1, 1]) for (const reach of [half + 12, half + 34]) {
      const y = at(d * reach);
      if (y === null || Math.abs(y - (mid + Math.tan(slope) * d * reach)) > 26) return null;
    }
    // ...not a rock in a dip...
    if (kind === 'rock') for (const d of [-1, 1]) for (const reach of X.hollow[0]) {
      const y = at(d * reach);
      if (y !== null && mid + Math.tan(slope) * d * reach - y > X.hollow[1]) return null;
    }
    // ...and not where trucks need a run-up.
    for (let c = 0; c < X.runUp && kind !== 'bush'; c++) {
      const a = at(c * TILE), b = at((c + 1) * TILE);
      if (a !== null && (b === null || a - b > X.steep)) return null;
    }
    if (K.climb) for (let c = -X.brow; c < 0; c++) {
      const a = at((c - 0.5) * TILE), b = at((c + 0.5) * TILE);
      if (a !== null && b !== null && a - b > X.brisk) return null;
    }
    const ang = slope * K.stands;
    const y = mid + X.sink + off + Math.abs(Math.tan(slope) - Math.tan(ang)) * half;
    const c = Math.cos(ang), s = Math.sin(ang);
    const put = ([px, py]) => [x + px * c - py * s, y + px * s + py * c];
    return { kind, key, x, y, ang, size, flip, pts: outlineOf(kind, size, flip).map(put), strain: 0, worn: 0, lean: 0, leanV: 0, perched: 0, cool: 0 };
  }

  /**
   * The rocks' outlines for the collision worlds: each over its top from its right side to its
   * left (as ground facing up runs), its sides carried on down into the ground.
   */
  get lines() {
    const out = [];
    for (const e of this.standing) {
      if (e.kind !== 'rock') continue;
      const p = e.pts, n = p.length, c = Math.cos(e.ang), s = Math.sin(e.ang);
      const along = p.map(([x, y]) => (x - e.x) * c + (y - e.y) * s);
      let right = 0, left = 0;
      along.forEach((v, i) => { if (v > along[right]) right = i; if (v < along[left]) left = i; });
      // (the way round that goes over the top: the outline's clockwise, or the other way if it's flipped)
      const step = e.flip ? 1 : n - 1, line = [];
      for (let i = right; ; i = (i + step) % n) { line.push(p[i]); if (i === left) break; }
      const deep = ([x, y]) => [x - s * 40, y + c * 40];
      out.push([deep(p[right]), ...line, deep(p[left])]);
    }
    return out;
  }

  /** Move everything left by dx and up by dy (Endless scrolling, or a looping track jumping back a repeat). */
  shift(dx, dy) {
    const move = (e) => { e.x -= dx; e.y -= dy; for (const p of e.pts) { p[0] -= dx; p[1] -= dy; } };
    for (const l of this.loose) { l.x -= dx; l.px -= dx; l.y -= dy; l.py -= dy; }
    const loop = this.game.levelData.loop;
    if (!loop || this.game.onCourse) { for (const e of this.standing) move(e); return; }
    // A repeat back: each repeat takes over the next one's extras as they are (some uprooted), and
    // the last one's are new. What's before the first repeat stays.
    const spots = new Map(), gone = new Set(), P = loop.period;
    for (const [k, e] of this.spots) {
      if (k < loop.from) spots.set(k, e);
      else if (k >= loop.from + P) { if (e) { move(e); e.key = k - P; } spots.set(k - P, e); }
    }
    for (const k of this.gone) if (k < loop.from) gone.add(k); else if (k >= loop.from + P) gone.add(k - P);
    this.spots = spots; this.gone = gone;
    this.fill();
  }

  // ---- what hits them

  /**
   * Everything that can hit one: your truck and the cars, and the loose pieces of wrecks. Each is
   * a body (T, P, its mirror sign `s`, its points `pts`, its `mass`), its `circles`, and
   * `worldOf(p)`: what its point p collides with, if anything.
   */
  cars() {
    const g = this.game, out = [];
    const all = [0, 1, 2, 3, 4];
    const add = (t, s, mass, world) => out.push({ T: t.T, P: t.P, s, pts: all, mass, circles: circles(t.T, s), worldOf: (p) => (p === 1 || p === 2 ? world : null), truck: t });
    const pieces = (w, s) => {
      for (const { p } of w.wheels) out.push({ T: w.T, P: w.P, s, pts: [p], mass: 0.15, circles: [{ x: s * w.T[p * 2], y: w.T[p * 2 + 1], r: 22, pts: [p] }], worldOf: () => w.wheelWorld });
      out.push({ T: w.T, P: w.P, s, pts: w.body, mass: 0.6, circles: w.bodyCircles.map((c) => ({ ...c, x: s * c.x })), worldOf: () => w.thinWorld });
    };
    if (g.wreck) pieces(g.wreck, 1); else add(g.truck, 1, 1, g.world);
    const b = g.battle;
    if (b) for (const e of b.bots) {
      if (e.wreck) pieces(e.wreck, e.s); else add(e.truck, e.s, e.type.mass, e.s === 1 ? g.world : b.mirror);
    }
    for (const c of out) {
      // its velocity, in the world
      let vx = 0, vy = 0, x = 0, y = 0;
      for (const p of c.pts) { vx += c.T[p * 2] - c.P[p * 2]; vy += c.T[p * 2 + 1] - c.P[p * 2 + 1]; x += c.T[p * 2]; y += c.T[p * 2 + 1]; }
      const n = c.pts.length;
      Object.assign(c, { vx: c.s * vx / n, vy: vy / n, x: c.s * x / n, y: y / n });
    }
    return out;
  }

  /** The rooted plants between x0 and x1. */
  *rooted(x0, x1) {
    const off = this.offset;
    for (let c = Math.floor(x0 / TILE) - 1; c <= Math.floor(x1 / TILE) + 1; c++) {
      const e = this.spots.get(c + off);
      if (e && e.kind !== 'rock') yield e;
    }
  }

  /** Add (vx, vy) to a car's velocity. */
  push(car, vx, vy) {
    for (const p of car.pts) { car.P[p * 2] -= car.s * vx; car.P[p * 2 + 1] -= vy; }
    car.vx += vx; car.vy += vy;
  }

  /** Move a car's circles out of a rooted plant's outline (only the points they're on, as trucks do with each other). */
  separate(car, poly) {
    for (const c of car.circles) {
      const o = deepest(poly, [c]);
      if (!o || o.pen < 0.5) continue;
      const dx = o.nx * (o.pen - 0.3), dy = o.ny * (o.pen - 0.3);
      for (const p of c.pts) {
        const i = p * 2, w = car.worldOf(p);
        let x = car.T[i] + car.s * dx, y = car.T[i + 1] + dy;
        const h = w && w.collide(car.T[i], car.T[i + 1], x, y);   // (never into the ground)
        if (h) { x = h.x; y = h.y; }
        car.P[i] += x - car.T[i]; car.P[i + 1] += y - car.T[i + 1];
        car.T[i] = x; car.T[i + 1] = y;
      }
      c.x += dx; c.y += dy;
    }
  }

  /** One step: what's hit, and the uprooted ones flying and falling. */
  step() {
    if (!this.on) return;
    const g = this.game, X = EXTRAS;
    for (const e of this.spots.values()) {
      if (!e || e.kind === 'rock' || (!e.strain && !e.lean && !e.leanV && !e.perched)) continue;
      if (e.perched) e.perched--;
      e.strain = e.strain < 0.01 ? 0 : e.strain * X.relax;
      e.leanV = (e.leanV - e.lean * 0.12) * 0.86; e.lean += e.leanV;
      if (Math.abs(e.lean) + Math.abs(e.leanV) < 0.001) e.lean = e.leanV = 0;
      if (e.cool) e.cool--;
    }
    for (const l of this.loose) l.step(g.truck.gravity);
    this.loose = this.loose.filter((l) => !this.outOfSight(l));
    for (const car of this.cars()) {
      const reach = 120, x0 = Math.min(car.x, car.x - car.vx) - reach, x1 = Math.max(car.x, car.x - car.vx) + reach;
      for (const e of this.rooted(x0, x1)) this.hitRooted(car, e);
    }
  }

  hitRooted(car, e) {
    const X = EXTRAS, K = EXTRA_KINDS[e.kind];
    // (a fast one is looked at along its way, so it can't jump past)
    const n = Math.max(1, Math.ceil(Math.hypot(car.vx, car.vy) / X.substep));
    let o = null;
    for (let i = 1; i <= n && !o; i++) o = deepest(e.pts, car.circles, -car.vx * (1 - i / n), -car.vy * (1 - i / n));
    if (!o) return;
    const into = -(car.vx * o.nx + car.vy * o.ny);
    // how much of the push is across the plant, and how much down onto its roots
    const c = Math.cos(e.ang), s = Math.sin(e.ang), across = -(o.nx * c + o.ny * s), down = Math.max(0, o.nx * s - o.ny * c);
    // (a truck sitting still on top of it, its wheels off the ground, can't drive off: that counts up, see perchFor)
    if (car.truck && o.ny < -0.2 && !car.truck.rearContact && !car.truck.frontContact && Math.hypot(car.vx, car.vy) < 1) e.perched += 2;
    const strength = K.strength * (1 - e.worn);
    if (into > 0) {
      const hit = into * car.mass;
      e.strain += hit * Math.hypot(across, down * X.down);
      e.leanV += Math.sign(across) * Math.min(0.05, Math.abs(across) * hit * 0.03);
      if (e.strain < strength && e.perched < X.perchFor) {
        if (into > 0.8 && !e.cool) this.sound(e.kind, o, into);
        if (into > 0.8) e.cool = 12;
        if (hit > X.wearFrom) e.worn = Math.min(1 - X.worn, e.worn + hit * Math.abs(across) * X.wear);
        this.push(car, o.nx * into * (1 + X.give), o.ny * into * (1 + X.give));
      }
    }
    if (e.strain >= strength || e.perched >= X.perchFor) {
      // Out it comes, taking some of the car's speed with it: its share of their weight, and what
      // tearing it out takes.
      const l = this.uproot(e);
      this.knock(l, o, Math.max(into, 0.5) * car.mass / (car.mass + K.mass));
      const lost = (1 + X.bounce) * Math.max(0, into) * K.mass / (car.mass + K.mass);
      this.push(car, o.nx * lost, o.ny * lost);
      const tear = Math.min(K.strength * X.tear / car.mass, Math.max(0, -(car.vx * o.nx + car.vy * o.ny)));
      this.push(car, o.nx * tear, o.ny * tear);
      this.sound(e.kind, o, Math.max(into, 3), true);
      return;
    }
    this.separate(car, e.pts);
  }

  /**
   * Whether an uprooted one is out of sight for good: all of it well into the ground (so it can't
   * come out again further down a hill), or far enough out of view to a side or below. (Above, it's
   * coming back down; with no gravity it isn't, so there counts too.)
   */
  outOfSight(l) {
    const g = this.game, X = EXTRAS, L = g.levelData, z = g.zoom, m = X.away;
    if (l.x < g.camX - m || l.x > g.camX + g.viewW * z + m || l.y > g.camY + g.viewH * z + m) return true;
    if (g.truck.gravity <= 0 && l.y < g.camY - m) return true;
    if (l.vy <= 0) return false;
    return l.pts.every(([x, y]) => {
      const top = surfaceAt(L, g.tileTable, x), row = Math.floor(y / TILE);
      return top !== null && y > top + X.hidden && (row >= L.height || L.tiles[row][Math.floor(x / TILE)] !== 0);
    });
  }

  /** Uprooted plant l, hit at `into` px a step (o: where, and which way out of it), is sent off, turning by where it was hit. */
  knock(l, o, into) {
    const v = Math.min(EXTRAS.maxSpeed, (1 + EXTRAS.bounce) * into);
    // how hard it is to turn: its outline's average distance from its middle, squared
    const r2 = l.outline.reduce((n, [x, y]) => n + x * x + y * y, 0) / l.outline.length;
    l.launch(-o.nx * v, -o.ny * v, ((o.x - l.x) * -o.ny + (o.y - l.y) * o.nx) * v / r2 * 0.5);
  }

  /** Plant e comes out of the ground: returns it, loose, in a spray of dirt. */
  uproot(e) {
    const g = this.game, l = new Loose(e);
    this.spots.set(e.key, null);
    this.gone.add(e.key);
    this.loose.push(l);
    if (g.battle) for (let n = 0; n < 8; n++) g.battle.bit('dirt', e.x + (hash2(n, e.key, 5) - 0.5) * 24, e.y - 6, (hash2(n, e.key, 6) - 0.5) * 4, -1 - 3 * hash2(n, e.key, 7), 40 + 20 * hash2(n, e.key, 8));
    return l;
  }

  sound(kind, { x, y }, speed, uprooted = false) {
    this.game.battle?.events.push({ type: 'plant', x, y, force: Math.min(1, speed / 8), soft: kind === 'bush', uprooted });
  }

  /** An explosion: plants near enough are uprooted. */
  blast(x, y, radius, power) {
    if (!this.plants) return;
    for (const e of [...this.rooted(x - radius - 60, x + radius + 60)]) {
      const q = nearestOnPolygon(e.pts, x, y), d = q.inside ? 0 : q.d;
      if (d >= radius) continue;
      const k = power * (1 - d / radius);
      e.strain += k;
      const dx = e.x - x, dy = e.y - EXTRA_SHAPES[e.kind].h * e.size / 2 - y, l = Math.hypot(dx, dy) || 1;
      e.leanV += Math.sign(dx) * Math.min(0.05, k * 0.02);
      if (e.strain < EXTRA_KINDS[e.kind].strength) continue;
      const v = k * (1 - 0.8 * EXTRA_KINDS[e.kind].mass);
      this.uproot(e).launch(dx / l * v, dy / l * v, Math.sign(dx || 1) * 0.04);
    }
  }

  /** The rooted plant within r of (x, y): { pen, nx, ny (out of it) }, or null. `rocks`: rocks count too. */
  at(x, y, r, rocks = false) {
    if (!this.on) return null;
    const c = [{ x, y, r }], off = this.offset;
    for (let gx = Math.floor((x - r) / TILE) - 1; gx <= Math.floor((x + r) / TILE) + 1; gx++) {
      const e = this.spots.get(gx + off), o = e && (rocks || e.kind !== 'rock') ? deepest(e.pts, c) : null;
      if (o) return o;
    }
    return null;
  }
}
