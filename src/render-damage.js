// The truck's looks as it takes damage, and the smoke from a wreck (drawing only: nothing here
// changes the game). Not in 2006 Mode (render.js checks).
//
// Damage: the body's art, copied with marks painted over it where the body is (source-atop), kept
// soft and low-key, as a truck that's been tumbling about in the desert would look: scuffs and
// scrapes of bare metal along its edges, dust, big shallow dents, corners crumpled in with soft
// folds, and late on a cracked window. Each body has its own marks (a fixed seed, so they don't
// jump about), more showing the more damage there is, in DAMAGE_STAGES steps, each picture made
// once and kept. tools/damage-review.html shows them all.

/** Damage (0..1000) at which each stage of marks starts to show. A wreck shows the last. */
export const DAMAGE_STAGES = [120, 300, 500, 700, 880];
export const WRECKED_STAGE = DAMAGE_STAGES.length + 1;

/** The stage of marks for this much damage (0: none). */
export function damageStage(damage, wrecked = false) {
  if (wrecked) return WRECKED_STAGE;
  let s = 0;
  for (const at of DAMAGE_STAGES) if (damage >= at) s++;
  return s;
}

function seeded(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * The body's art as places to put marks: `solid` (inside, well clear of the outline), `edge`
 * (just inside the outline, with the way out, `nx`/`ny`) and `glass` (the windows: dark olive in
 * the unpainted, yellow, art).
 */
function bodyMap(img) {
  const w = img.width, h = img.height;
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  const g = c.getContext('2d', { willReadFrequently: true });
  g.drawImage(img, 0, 0);
  const d = g.getImageData(0, 0, w, h).data;
  const A = (x, y) => (x < 0 || y < 0 || x >= w || y >= h ? 0 : d[(y * w + x) * 4 + 3]);
  const solid = [], edge = [], glass = [];
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (A(x, y) < 200) continue;
      const i = (y * w + x) * 4, r = d[i], gr = d[i + 1];
      const isGlass = y < h * 0.55 && gr > r + 12 && r + gr + d[i + 2] < 450;
      if (isGlass) { glass.push([x, y]); continue; }
      // how open it is round about (3 px out): the way to the outside, and how close it is
      let nx = 0, ny = 0, open = 0;
      for (let dy = -3; dy <= 3; dy++) for (let dx = -3; dx <= 3; dx++) {
        if (A(x + dx, y + dy) < 100) { nx += dx; ny += dy; open++; }
      }
      if (open === 0) solid.push([x, y]);
      else if (open >= 3) { const l = Math.hypot(nx, ny) || 1; edge.push([x, y, nx / l, ny / l]); }
    }
  }
  // corners: edge points out at the ends and the top, where a tumbling truck lands
  const xs = edge.map((p) => p[0]), lo = Math.min(...xs), hi = Math.max(...xs);
  const corner = edge.filter(([x, y]) => x < lo + w * 0.15 || x > hi - w * 0.15 || y < h * 0.3);
  // (the windows as a mask, so a cracked window's cracks stay on the glass)
  const glassMask = document.createElement('canvas');
  glassMask.width = w; glassMask.height = h;
  const gm = glassMask.getContext('2d');
  gm.fillStyle = '#fff';
  for (const [x, y] of glass) gm.fillRect(x, y, 1, 1);
  return { w, h, solid, edge, corner: corner.length ? corner : edge, glass, glassMask };
}

/** The marks for one body: each stage's list of things to paint. */
function marksFor(map, seed) {
  const rnd = seeded(seed);
  const pick = (list) => list[Math.floor(rnd() * list.length)];
  const stages = Array.from({ length: WRECKED_STAGE }, () => []);
  if (!map.solid.length || !map.edge.length) return stages;
  // a scuff: dirt rubbed into the paint along an edge, in fine streaks running along it
  const scuff = () => {
    const [x, y, nx, ny] = pick(map.edge);
    return { kind: 'scuff', x: x - nx * 3, y: y - ny * 3, a: Math.atan2(nx, -ny) + (rnd() - 0.5) * 0.4, len: 10 + rnd() * 12, seed: rnd() };
  };
  // a scrape: the paint worn through to bare metal, at an edge
  const scrape = (big) => {
    const [x, y, nx, ny] = pick(map.edge);
    return { kind: 'scrape', x: x - nx * 2, y: y - ny * 2, a: Math.atan2(nx, -ny), len: (big ? 8 : 5) + rnd() * 6, wid: 1.6 + rnd() * 1.6, seed: rnd() };
  };
  // a dent: a shallow, lumpy hollow, mostly near an edge (where things hit a tumbling truck)
  const dent = () => {
    const near = map.solid.filter(([x, y]) => map.edge.some(([ex, ey]) => Math.abs(ex - x) + Math.abs(ey - y) < 9));
    const [x, y] = pick(near.length ? near : map.solid);
    return { kind: 'dent', x, y, r: 6 + rnd() * 4, squash: 0.45 + rnd() * 0.3, a: (rnd() - 0.5) * 1.2, depth: 1, seed: rnd() };
  };
  // a crumple: a corner pushed in, the panel folded in a few soft creases
  const crumple = () => {
    const [x, y, nx, ny] = pick(map.corner);
    return { kind: 'crumple', x: x - nx * 5, y: y - ny * 5, nx, ny, r: 9 + rnd() * 4, folds: 2 + Math.floor(rnd() * 2), seed: rnd() };
  };
  // dust from the desert, mostly low down
  const dust = (r) => {
    const low = map.solid.filter(([, y]) => y > map.h * 0.5);
    const [x, y] = pick(low.length ? low : map.solid);
    return { kind: 'dust', x, y, r: r + rnd() * r };
  };
  stages[0].push(scuff(), scuff(), dust(10));
  stages[1].push(dent(), scrape(false), scuff(), dust(10));
  stages[2].push(crumple(), scrape(true), scuff(), scrape(false));
  stages[3].push(dent(), scuff(), scrape(false), dust(14));
  if (map.glass.length) { const [x, y] = pick(map.glass); stages[3].push({ kind: 'glass', x, y, rays: 4 + Math.floor(rnd() * 3), seed: rnd() }); }
  stages[4].push(crumple(), dent(), scrape(true), { kind: 'film', a: 0.07 });
  stages[5].push(crumple(), dent(), scrape(true), scuff(), { kind: 'film', a: 0.06 });
  return stages;
}

// the desert's dirt, as the dirt the wheels throw up (assets/dirt_*.png), and its lighter grains
const DUST = '143,117,92';
const DUST_LIGHT = '170,133,96';

/** A soft round blob of `rgb` at (x, y), radius r, as strong as `a` in the middle. */
function blob(g, x, y, r, rgb, a) {
  const gr = g.createRadialGradient(x, y, 0, x, y, r);
  gr.addColorStop(0, `rgba(${rgb},${a})`); gr.addColorStop(1, `rgba(${rgb},0)`);
  g.fillStyle = gr;
  g.fillRect(x - r, y - r, r * 2, r * 2);
}

/**
 * A dent: a lumpy hollow (about radius r, its outline wobbling by `seed`, squashed to `squash` of
 * that up and down, turned `a`) lit from above: the top inside wall faces down into shade, the
 * bottom one faces up into the light, and the rim is soft (drawn in a few shrinking passes).
 */
function dent(g, x, y, r, squash, a, depth = 1, seed = 0.5) {
  const N = 11, rim = [];
  for (let i = 0; i < N; i++) {
    const n1 = (seed * 7919 * (i + 1)) % 1, n2 = (seed * 104729 * (i + 3)) % 1;
    // (a few deep notches and bulges, so it's no circle)
    rim.push(0.55 + 0.45 * n1 + (n2 > 0.75 ? 0.25 : 0));
  }
  g.save();
  g.translate(x, y); g.rotate(a); g.scale(1, squash);
  for (const k of [1, 0.86, 0.72]) {
    g.save();
    g.beginPath();
    for (let i = 0; i <= N; i++) {
      const t = (i % N) / N * Math.PI * 2, rr = r * k * rim[i % N];
      const tm = (i - 0.5) / N * Math.PI * 2, rp = r * k * (rim[i % N] + rim[(i + N - 1) % N]) / 2;
      // (corners between straight-ish runs, as crumpled sheet metal is)
      if (i === 0) g.moveTo(Math.cos(t) * rr, Math.sin(t) * rr);
      else g.quadraticCurveTo(Math.cos(tm) * rp, Math.sin(tm) * rp, Math.cos(t) * rr, Math.sin(t) * rr);
    }
    g.closePath(); g.clip();
    // (the light's from above whichever way the dent's turned)
    g.rotate(-a);
    const gr = g.createLinearGradient(0, -r, 0, r);
    gr.addColorStop(0, `rgba(0,0,0,${0.13 * depth * (1 + 0.8 * light)})`);
    gr.addColorStop(0.45, 'rgba(0,0,0,0.03)');
    gr.addColorStop(0.6, 'rgba(255,255,255,0)');
    gr.addColorStop(0.92, `rgba(255,255,255,${0.12 * depth})`);
    gr.addColorStop(1, 'rgba(255,255,255,0)');
    g.fillStyle = gr;
    g.fillRect(-r * 2, -r * 2, r * 4, r * 4);
    g.restore();
  }
  g.restore();
}

/**
 * How light the paint is (0: mid or darker, 1: white): on a light paint the shading and bare
 * metal are drawn stronger, as they'd show up as much as on the others. Set for each picture.
 */
let light = 0;

function paint(g, m, w, h, map) {
  const n = (k) => (m.seed * 9301 * (k + 1) + 0.137 * k) % 1;   // (the mark's own numbers)
  g.save();
  switch (m.kind) {
    case 'scuff': {
      g.translate(m.x, m.y); g.rotate(m.a);
      // (dirt rubbed into it, as the dirt the wheels throw up, in streaks along the scuff)
      g.save(); g.scale(1, 0.3); blob(g, 0, 0, m.len * 0.7, DUST, 0.3 + 0.1 * light); g.restore();
      g.lineWidth = 0.6;
      for (let k = 0; k < 6; k++) {
        const y = (n(k) - 0.5) * 4, x0 = (n(k + 7) - 0.5) * m.len, l = 3 + n(k + 3) * m.len * 0.5;
        g.strokeStyle = k % 2 ? `rgba(${DUST_LIGHT},${0.3 + n(k + 11) * 0.25})` : `rgba(${DUST},${0.3 + n(k + 11) * 0.25})`;
        g.beginPath(); g.moveTo(x0, y); g.lineTo(x0 + l, y + (n(k + 5) - 0.5)); g.stroke();
      }
      break;
    }
    case 'scrape': {
      g.translate(m.x, m.y); g.rotate(m.a);
      // bare metal in a ragged streak along the edge, a soft rim of dulled paint round it
      g.save(); g.scale(1, 0.45); blob(g, 0, 0, m.len, '200,198,190', 0.22); g.restore();
      { const v = Math.round(178 - 45 * light); g.fillStyle = `rgba(${v},${v - 2},${v - 8},${0.6 + 0.15 * light})`; }
      g.beginPath();
      const k = 8;
      for (let i = 0; i <= k; i++) { const t = i / k; g.lineTo((t - 0.5) * m.len * 1.6, -m.wid * (0.4 + 0.6 * n(i)) * Math.sin(Math.PI * t)); }
      for (let i = k; i >= 0; i--) { const t = i / k; g.lineTo((t - 0.5) * m.len * 1.6, m.wid * (0.4 + 0.6 * n(i + 9)) * Math.sin(Math.PI * t)); }
      g.closePath(); g.fill();
      g.strokeStyle = 'rgba(230,230,225,0.35)'; g.lineWidth = 0.4;
      g.beginPath(); g.moveTo(-m.len * 0.6, -0.3); g.lineTo(m.len * 0.6, 0.2); g.stroke();
      break;
    }
    case 'dent':
      dent(g, m.x, m.y, m.r, m.squash, m.a, m.depth, m.seed);
      break;
    case 'crumple': {
      // pushed in from the corner: a deep dent half off the body, with soft folds across it
      const out = Math.atan2(m.ny, m.nx);
      dent(g, m.x + m.nx * m.r * 0.4, m.y + m.ny * m.r * 0.4, m.r * 1.1, 0.75, out + Math.PI / 2, 1.3, m.seed);
      g.translate(m.x, m.y); g.rotate(out);
      for (let k = 0; k < m.folds; k++) {
        // a fold: a light ridge with its shadow beside it, running in from the outline
        const off = (k - (m.folds - 1) / 2) * m.r * 0.55 + (n(k) - 0.5) * 2, bend = (n(k + 4) - 0.5) * 4, len = m.r * (0.8 + n(k + 2) * 0.5);
        for (const [dy, col, a] of [[1, '0,0,0', 0.22 * (1 + light)], [0, '255,255,255', 0.3]]) {
          g.strokeStyle = `rgba(${col},${a})`; g.lineWidth = 1.4; g.lineCap = 'round';
          g.beginPath(); g.moveTo(m.r * 0.9, off + dy); g.quadraticCurveTo(m.r * 0.9 - len / 2, off + bend + dy, m.r * 0.9 - len, off + dy * 0.5); g.stroke();
        }
      }
      break;
    }
    case 'dust':
      g.scale(1, 0.6);
      blob(g, m.x, m.y / 0.6, m.r, DUST, 0.18 + 0.1 * light);
      break;
    case 'film':
      g.fillStyle = `rgba(${DUST},${m.a * (1 + light)})`;
      g.fillRect(0, 0, w, h);
      break;
    case 'glass': {
      // drawn apart and cut to the window's shape, then laid on
      const t = document.createElement('canvas');
      t.width = w; t.height = h;
      const tg = t.getContext('2d');
      tg.strokeStyle = 'rgba(255,255,255,0.4)';
      tg.lineWidth = 0.5;
      for (let k = 0; k < m.rays; k++) {
        const a = (k + n(k)) / m.rays * Math.PI * 2, len = 5 + n(k + 3) * 8;
        tg.beginPath(); tg.moveTo(m.x, m.y);
        tg.lineTo(m.x + Math.cos(a) * len * 0.5 + Math.sin(a), m.y + Math.sin(a) * len * 0.5);
        tg.lineTo(m.x + Math.cos(a) * len, m.y + Math.sin(a) * len);
        tg.stroke();
      }
      tg.globalCompositeOperation = 'destination-in';
      tg.drawImage(map.glassMask, 0, 0);
      g.drawImage(t, 0, 0);
      break;
    }
  }
  g.restore();
}

/** How light the paint drawn on `g` is (see `light`): its solid pixels' average brightness. */
function lightness(g, w, h) {
  const d = g.getImageData(0, 0, w, h).data;
  let sum = 0, n = 0;
  for (let i = 0; i < d.length; i += 4) if (d[i + 3] > 200) { sum += (d[i] + d[i + 1] + d[i + 2]) / 3; n++; }
  return n ? Math.min(1, Math.max(0, (sum / n - 165) / 55)) : 0;
}

const maps = new Map();     // body -> its map and marks
const pictures = new Map(); // body art -> [stage] -> frame

/**
 * The body frame `f` (one paint of one body, as `Renderer.frame` takes it) with the marks of
 * `stage` (1..WRECKED_STAGE) painted on: a frame of the same shape, so it's drawn the same way.
 * `base` is the body's art as drawn (unpainted), where the marks are placed from.
 */
export function damagedFrame(f, bodyIndex, stage, base = f) {
  if (!stage || typeof document === 'undefined') return f;
  let byStage = pictures.get(f.img);
  if (!byStage) pictures.set(f.img, (byStage = []));
  if (byStage[stage]) return byStage[stage];
  let info = maps.get(bodyIndex);
  if (!info) {
    const map = bodyMap(base.img);
    info = { map, marks: marksFor(map, 9137 + bodyIndex * 7919) };
    maps.set(bodyIndex, info);
  }
  const { w, h } = info.map;
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  const g = c.getContext('2d');
  g.drawImage(f.img, 0, 0);
  light = lightness(g, w, h);
  g.globalCompositeOperation = 'source-atop';
  for (let s = 0; s < stage; s++) for (const m of info.marks[s]) paint(g, m, w, h, info.map);
  return (byStage[stage] = { ...f, img: c });
}

// ---- marks where the body hit the ground

/**
 * How much damage taken on one side of the body (`game.hits`) makes each mark there, and the most
 * marks on one side: the first is a scuff, then a scrape, a dent, another scuff, a crumpled-in
 * corner and a deep scrape (HIT_KINDS).
 */
const MARK_EVERY = 30, HIT_KINDS = ['scuff', 'scrape', 'dent', 'scuff', 'crumple', 'bigScrape'];
/** How far in from the outline's furthest point a mark on that side may go (art px). */
const SIDE_DEPTH = 7;

const sides = new Map();   // `${body},${d},${n}` -> the edge points on that side

/** The edge points of the body's outline on the side facing direction d of n (art px). */
function sideOf(map, body, d, n) {
  const key = `${body},${d},${n}`;
  let pts = sides.get(key);
  if (pts) return pts;
  const a = (d / n) * Math.PI * 2, dx = Math.cos(a), dy = Math.sin(a);
  // facing that way, near the furthest that way the body goes
  const facing = map.edge.filter(([, , nx, ny]) => nx * dx + ny * dy > 0.35);
  const from = facing.length ? facing : map.edge;
  const far = Math.max(...from.map(([x, y]) => x * dx + y * dy));
  pts = from.filter(([x, y]) => x * dx + y * dy > far - SIDE_DEPTH);
  sides.set(key, pts);
  return pts;
}

/** The k-th mark on the side facing direction d of n: a mark as marksFor makes them, there. */
function hitMark(map, body, d, n, k) {
  const rnd = seeded(body * 7919 + d * 131 + k * 17 + 5);
  const pts = sideOf(map, body, d, n);
  const [x, y, nx, ny] = pts[Math.floor(rnd() * pts.length)];
  const kind = HIT_KINDS[k % HIT_KINDS.length];
  if (kind === 'scuff') return { kind, x: x - nx * 3, y: y - ny * 3, a: Math.atan2(nx, -ny) + (rnd() - 0.5) * 0.4, len: 10 + rnd() * 12, seed: rnd() };
  if (kind === 'scrape' || kind === 'bigScrape') return { kind: 'scrape', x: x - nx * 2, y: y - ny * 2, a: Math.atan2(nx, -ny), len: (kind === 'bigScrape' ? 8 : 5) + rnd() * 6, wid: 1.6 + rnd() * 1.6, seed: rnd() };
  if (kind === 'dent') return { kind, x: x - nx * 6, y: y - ny * 6, r: 6 + rnd() * 4, squash: 0.45 + rnd() * 0.3, a: Math.atan2(ny, nx) + Math.PI / 2 + (rnd() - 0.5) * 0.6, depth: 1, seed: rnd() };
  return { kind: 'crumple', x: x - nx * 5, y: y - ny * 5, nx, ny, r: 9 + rnd() * 4, folds: 2 + Math.floor(rnd() * 2), seed: rnd() };
}

/** The kinds of stage mark that go on whatever hit the body (dust, the dusty film, a cracked window). */
const ALL_OVER = new Set(['dust', 'film', 'glass']);
const hitPictures = new Map(); // body art -> Map(marks shown -> frame)

/**
 * The body frame `f` marked where it has hit the ground (`hits`, game.hits): on each side, a mark
 * for every MARK_EVERY damage taken there; with the dust, film and cracked window of damage
 * `stage` all over. With no hits noted (all damage from elsewhere) it's `damagedFrame`'s marks.
 */
export function hitFrame(f, bodyIndex, stage, hits, base = f) {
  if (typeof document === 'undefined') return f;
  const counts = (hits || []).map((h) => Math.min(HIT_KINDS.length, Math.floor(h / MARK_EVERY)));
  if (!counts.some(Boolean)) return damagedFrame(f, bodyIndex, stage, base);
  const key = `${stage}:${counts.join(',')}`;
  let byKey = hitPictures.get(f.img);
  if (!byKey) hitPictures.set(f.img, (byKey = new Map()));
  const have = byKey.get(key);
  if (have) return have;
  let info = maps.get(bodyIndex);
  if (!info) {
    const map = bodyMap(base.img);
    info = { map, marks: marksFor(map, 9137 + bodyIndex * 7919) };
    maps.set(bodyIndex, info);
  }
  const { w, h } = info.map;
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  const g = c.getContext('2d');
  g.drawImage(f.img, 0, 0);
  light = lightness(g, w, h);
  g.globalCompositeOperation = 'source-atop';
  for (let s = 0; s < stage; s++) for (const m of info.marks[s]) if (ALL_OVER.has(m.kind) && m.kind !== 'film') paint(g, m, w, h, info.map);
  counts.forEach((c, d) => { for (let k = 0; k < c; k++) paint(g, hitMark(info.map, bodyIndex, d, counts.length, k), w, h, info.map); });
  for (let s = 0; s < stage; s++) for (const m of info.marks[s]) if (m.kind === 'film') paint(g, m, w, h, info.map);
  const frame = { ...f, img: c };
  // (only the latest few kept: a run makes a new one each time a mark is added)
  if (byKey.size >= 6) byKey.delete(byKey.keys().next().value);
  byKey.set(key, frame);
  return frame;
}

// ---- smoke

/** Where the smoke comes from, in the body art's own pixels (as a share of its size): the engine. */
const ENGINE = [0.82, 0.35];
const SMOKE = {
  delay: 0.5,     // seconds after the wreck before it starts (the pieces fly apart first)
  ramp: 1.2,      // seconds over which it thickens to full
  every: 0.045,   // seconds between puffs
  life: 2.6,      // seconds a puff lasts
  rise: 34,       // px a second, up
  drift: 10,      // px a second, sideways (wind)
  grow: 22,       // px a second its radius grows
  r0: 5,
  max: 90,
};

/** A damaged truck's wisps of smoke (Smoke.wisp), from WISP.from damage up to a wreck. */
export const WISP = {
  from: 550,           // damage at which they start
  gap: 1.8,            // seconds between bursts at the start (a fifth of that near a wreck)
  burst: 0.09,         // seconds between the puffs of a burst
  life: 1.5,
  grow: 12,
  r0: 3,
  alpha: [0.3, 0.6],   // how thick: at the start, near a wreck
};

/** How near a wreck the damage is, for the wisps (0: none yet, 1: about to be wrecked). */
export const wispShare = (damage) => Math.max(0, Math.min(1, (damage - WISP.from) / (1000 - WISP.from)));

/**
 * A wreck's smoke: puffs from its engine that rise, spread and fade. Kept in the world without
 * its scrolling (`shift`: game.shiftTotal), so they stay put as the world moves. Timed by real
 * seconds, only while `running`.
 */
export class Smoke {
  constructor() { this.puffs = []; this.wait = 0; this.left = 0; this.puff = null; this.seed = seeded(77); }

  clear() { this.puffs.length = 0; this.wait = 0; this.time = 0; }

  /** Move the puffs on by dt seconds, and drop the old ones. */
  advance(dt) {
    for (const p of this.puffs) {
      p.age += dt;
      p.x += (SMOKE.drift + p.vx) * dt;
      p.y -= SMOKE.rise * (1 - p.age / p.life * 0.5) * dt;
      p.r += p.grow * dt;
    }
    this.puffs = this.puffs.filter((p) => p.age < p.life);
  }

  /** A wreck's smoke: move on by dt seconds, putting out puffs at (x, y) (world px, with the shift added). */
  step(dt, at) {
    this.advance(dt);
    this.time = (this.time || 0) + dt;
    if (!at || this.time < SMOKE.delay) return;
    const thick = Math.min(1, (this.time - SMOKE.delay) / SMOKE.ramp);
    this.wait -= dt;
    while (this.wait <= 0 && this.puffs.length < SMOKE.max) {
      this.wait += SMOKE.every / (0.35 + 0.65 * thick);
      const r = this.seed;
      this.puffs.push({ x: at[0] + (r() - 0.5) * 6, y: at[1] + (r() - 0.5) * 4, vx: (r() - 0.5) * 14, r: SMOKE.r0 + r() * 3, age: 0, dark: 0.3 + r() * 0.5, life: SMOKE.life, grow: SMOKE.grow, a: 1 });
    }
  }

  /**
   * A badly damaged truck's smoke, before it's wrecked: now and then a thin wisp from the engine,
   * more often and a little darker the nearer it is to a wreck (`q`, 0..1: wispShare).
   */
  wisp(dt, at, q) {
    this.advance(dt);
    this.time = 0;
    if (!at || q <= 0) { this.wait = 0.4; return; }
    this.wait -= dt;
    while (this.wait <= 0 && this.puffs.length < SMOKE.max) {
      const r = this.seed;
      // (bursts of a few puffs, with gaps between that shrink as the damage grows)
      if (this.left > 0) { this.left--; this.wait += WISP.burst; } else {
        this.left = Math.floor(r() * (1 + 2.5 * q));
        this.wait += WISP.gap * (1 - 0.8 * q) * (0.6 + 0.8 * r());
      }
      this.puffs.push({ x: at[0] + (r() - 0.5) * 4, y: at[1] + (r() - 0.5) * 3, vx: (r() - 0.5) * 8, r: WISP.r0 + r() * 2, age: 0, dark: (0.1 + 0.5 * q) * r(), life: WISP.life * (0.7 + 0.6 * r()), grow: WISP.grow, a: WISP.alpha[0] + (WISP.alpha[1] - WISP.alpha[0]) * q });
    }
  }

  /** A soft round puff, white, drawn once and tinted by alpha. */
  sprite() {
    if (this.puff) return this.puff;
    const c = document.createElement('canvas');
    c.width = c.height = 64;
    const g = c.getContext('2d');
    const gr = g.createRadialGradient(32, 32, 0, 32, 32, 32);
    gr.addColorStop(0, 'rgba(255,255,255,1)'); gr.addColorStop(0.5, 'rgba(255,255,255,0.6)'); gr.addColorStop(1, 'rgba(255,255,255,0)');
    g.fillStyle = gr; g.fillRect(0, 0, 64, 64);
    const dark = document.createElement('canvas');
    dark.width = dark.height = 64;
    const d = dark.getContext('2d');
    d.drawImage(c, 0, 0);
    d.globalCompositeOperation = 'source-atop';
    d.fillStyle = '#2a2522'; d.fillRect(0, 0, 64, 64);
    const light = document.createElement('canvas');
    light.width = light.height = 64;
    const l = light.getContext('2d');
    l.drawImage(c, 0, 0);
    l.globalCompositeOperation = 'source-atop';
    l.fillStyle = '#8d8781'; l.fillRect(0, 0, 64, 64);
    return (this.puff = { dark, light });
  }

  /** Draw the puffs, under ctx's world transform. */
  draw(ctx, shift) {
    if (!this.puffs.length) return;
    const { dark, light } = this.sprite();
    ctx.save();
    for (const p of this.puffs) {
      const t = p.age / p.life;
      // thick and dark from the engine, greyer and thinner as it rises
      const a = Math.min(1, p.age / 0.15) * (1 - t) ** 1.4 * 0.75 * p.a;
      const x = p.x - shift[0], y = p.y - shift[1];
      ctx.globalAlpha = a * (1 - t) * p.dark;
      ctx.drawImage(dark, x - p.r, y - p.r, p.r * 2, p.r * 2);
      ctx.globalAlpha = a * t;
      ctx.drawImage(light, x - p.r, y - p.r, p.r * 2, p.r * 2);
    }
    ctx.restore();
  }
}

/** The engine's place in the world for a body drawn at (x, y), turned `ang`, at `scale`. */
export function enginePoint(f, x, y, ang, scale) {
  const lx = (f.tx + f.img.width * ENGINE[0]) * scale, ly = (f.ty + f.img.height * ENGINE[1]) * scale;
  const c = Math.cos(ang), s = Math.sin(ang);
  return [x + lx * c - ly * s, y + lx * s + ly * c];
}

// ---- struts, tyres and hubs

/** Each strut's bend (degrees) when wrecked, and the stage of marks it starts bending after. */
const STRUTS = [[28, 1], [-22, 2], [32, 0], [-24, 1]];

/**
 * How far strut `i` (truck()'s order: the body's two, then the rear and front wheels') is bent at
 * damage `stage`, in degrees: a kink in the middle, more at each stage once it's started.
 */
export function strutBend(i, stage) {
  const [most, after] = STRUTS[i % STRUTS.length];
  return stage > after ? most * (stage - after) / (WRECKED_STAGE - after) : 0;
}

/** How hard the struts rattle (degrees, up and down) at damage `stage`, at full speed. */
export const rattle = (stage) => [0, 0, 0, 0.9, 1.6, 2.4, 2.4][stage] || 0;

/** A part's art, copied, with `marks(g, w, h, cx, cy)` painted over it where it's solid. */
function marked(f, marks) {
  const w = f.img.width, h = f.img.height;
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  const g = c.getContext('2d', { willReadFrequently: true });
  g.drawImage(f.img, 0, 0);
  g.globalCompositeOperation = 'source-atop';
  g.lineCap = 'round';
  marks(g, w, h, -f.tx, -f.ty);
  return { ...f, img: c };
}

/** A smear of the desert's dirt along a short arc or line (drawn by `path`), soft-edged. */
function smear(g, path, width, a) {
  g.strokeStyle = `rgba(${DUST},${a * 0.5})`; g.lineWidth = width * 1.8; path(); g.stroke();
  g.strokeStyle = `rgba(${DUST},${a})`; g.lineWidth = width; path(); g.stroke();
  g.strokeStyle = `rgba(${DUST_LIGHT},${a * 0.8})`; g.lineWidth = width * 0.35; path(); g.stroke();
}

/** Fine scratches: a dark groove with a bright edge, along `path`. */
function scratch(g, path, a) {
  g.strokeStyle = `rgba(40,36,30,${a})`; g.lineWidth = 0.7; path(); g.stroke();
  g.save(); g.translate(0.5, 0.5);
  g.strokeStyle = `rgba(235,232,222,${a * 0.8})`; g.lineWidth = 0.4; path(); g.stroke();
  g.restore();
}

const parts = new Map(); // part art -> [which][stage] -> frame

function cached(f, which, stage, make) {
  if (!stage || typeof document === 'undefined') return f;
  let all = parts.get(f.img);
  if (!all) parts.set(f.img, (all = []));
  all[which] ??= [];
  return (all[which][stage] ??= make());
}

/**
 * The tyre frame `f` worn by damage `stage`: its shape kept, dirt rubbed into the sidewall in
 * arcs, more of it at each stage, in their own places on each wheel (`which`: 0 rear, 1 front).
 * Drawn once and kept.
 */
export function damagedTyre(f, which, stage) {
  return cached(f, which, stage, () => marked(f, (g, w, h, cx, cy) => {
    const R = Math.min(w, h) / 2;
    const rnd = seeded(4241 + which * 977);
    const n = [0, 2, 3, 5, 6, 8, 10][stage];
    for (let k = 0; k < 10; k++) {
      const a = rnd() * Math.PI * 2, len = 0.35 + rnd() * 0.5, r = R * (0.6 + rnd() * 0.32), wid = 2 + rnd() * 3, al = 0.35 + rnd() * 0.25;
      if (k < n) smear(g, () => { g.beginPath(); g.arc(cx, cy, r, a, a + len); }, wid, al);
    }
  }));
}

/** The hub frame `f` at damage `stage`: scratched and scuffed with dirt (shape and place kept). */
export function damagedHub(f, which, stage) {
  return cached(f, which, stage, () => marked(f, (g, w, h, cx, cy) => {
    const R = Math.min(w, h) / 2;
    const rnd = seeded(7717 + which * 389);
    const nSmear = [0, 1, 2, 3, 4, 5, 6][stage], nScratch = [0, 1, 2, 4, 5, 7, 9][stage];
    for (let k = 0; k < 6; k++) {
      const a = rnd() * Math.PI * 2, len = 0.4 + rnd() * 0.7, r = R * (0.45 + rnd() * 0.4), wid = 1.5 + rnd() * 2;
      if (k < nSmear) smear(g, () => { g.beginPath(); g.arc(cx, cy, r, a, a + len); }, wid, 0.45);
    }
    for (let k = 0; k < 9; k++) {
      // (short straight scratches across the face, as from stones)
      const a = rnd() * Math.PI * 2, r = R * rnd() * 0.7, d = rnd() * Math.PI, l = 4 + rnd() * 7;
      const x = cx + Math.cos(a) * r, y = cy + Math.sin(a) * r, dx = Math.cos(d) * l / 2, dy = Math.sin(d) * l / 2;
      if (k < nScratch) scratch(g, () => { g.beginPath(); g.moveTo(x - dx, y - dy); g.lineTo(x + dx, y + dy); }, 0.55);
    }
  }));
}

/**
 * The strut frame `f` (strut `i`, truck()'s order) at damage `stage`: dirt smeared along it,
 * scratches, and later chips of bare metal and a dark crease at the kink.
 */
export function damagedBar(f, i, stage) {
  return cached(f, i, stage, () => marked(f, (g, w, h) => {
    const rnd = seeded(5153 + i * 613), mid = h / 2;
    const nSmear = [0, 2, 3, 4, 5, 6, 7][stage], nScratch = [0, 1, 3, 4, 6, 7, 9][stage], nChip = [0, 0, 1, 2, 3, 4, 5][stage];
    for (let k = 0; k < 7; k++) {
      const x = 6 + rnd() * (w - 20), l = 8 + rnd() * 16, y = mid + (rnd() - 0.5) * 6, wid = 2 + rnd() * 2.5;
      if (k < nSmear) smear(g, () => { g.beginPath(); g.moveTo(x, y); g.lineTo(x + l, y + (rnd() - 0.5) * 2); }, wid, 0.5);
    }
    for (let k = 0; k < 9; k++) {
      const x = 6 + rnd() * (w - 16), l = 4 + rnd() * 10, y = mid + (rnd() - 0.5) * 7, t = (rnd() - 0.5) * 3;
      if (k < nScratch) scratch(g, () => { g.beginPath(); g.moveTo(x, y); g.lineTo(x + l, y + t); }, 0.6);
    }
    for (let k = 0; k < 5; k++) {
      const x = 6 + rnd() * (w - 16), y = mid + (rnd() - 0.5) * 6, r = 1.2 + rnd() * 1.4;
      if (k < nChip) { g.fillStyle = 'rgba(215,212,204,0.8)'; g.beginPath(); g.ellipse(x, y, r * 1.6, r, 0, 0, Math.PI * 2); g.fill(); }
    }
    if (strutBend(i, stage)) {
      // (the kink, at the bar's middle: x 36 in the art, a dark crease and a bright edge)
      const x = 36 - f.tx;
      scratch(g, () => { g.beginPath(); g.moveTo(x, 0); g.lineTo(x + 1, h); }, 0.7);
    }
  }));
}
