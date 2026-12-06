// The truck's looks as it takes damage, and the smoke from a wreck (drawing only: nothing here
// changes the game). Not in 2006 Mode (render.js checks).
//
// Damage: the body's art, copied with marks painted over it where the body is (source-atop):
// scratches, chipped paint, dents, cracks, a cracked window, soot. Each body has its own marks
// (a fixed seed, so they don't jump about), and more of them show the more damage there is, in
// DAMAGE_STAGES steps, each picture made once and kept.

/** Damage (0..1000) at which each stage of marks starts to show. A wreck shows the last. */
export const DAMAGE_STAGES = [120, 300, 500, 700, 880];
export const WRECKED_STAGE = DAMAGE_STAGES.length;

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
 * Where the body's art is solid enough to mark (alpha), so marks are only placed on the body, and
 * the window: the bluish-green glass up top (the art's own pixels).
 */
function bodyMap(img) {
  const w = img.width, h = img.height;
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  const g = c.getContext('2d', { willReadFrequently: true });
  g.drawImage(img, 0, 0);
  const d = g.getImageData(0, 0, w, h).data;
  const solid = [], glass = [];
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      if (d[i + 3] < 200) continue;
      solid.push([x, y]);
      // (the windows are dark olive glass in the unpainted (yellow) art: greener and darker than it)
      const r = d[i], gr = d[i + 1];
      if (y < h * 0.55 && gr > r + 12 && r + gr + d[i + 2] < 450) glass.push([x, y]);
    }
  }
  return { w, h, solid, glass };
}

/** The marks for one body: each stage's list of things to paint. */
function marksFor(map, seed) {
  const rnd = seeded(seed);
  const pick = (list) => list[Math.floor(rnd() * list.length)];
  const stages = Array.from({ length: WRECKED_STAGE }, () => []);
  if (!map.solid.length) return stages;
  const scratch = (n) => {
    const [x, y] = pick(map.solid), a = (rnd() - 0.5) * 0.9, len = 6 + rnd() * 14;
    return { kind: 'scratch', x, y, dx: Math.cos(a) * len, dy: Math.sin(a) * len, n };
  };
  const chip = () => { const [x, y] = pick(map.solid); return { kind: 'chip', x, y, r: 1.5 + rnd() * 2.5, seed: rnd() }; };
  const dent = (big) => { const [x, y] = pick(map.solid); return { kind: 'dent', x, y, r: (big ? 9 : 5) + rnd() * (big ? 7 : 4) }; };
  const crack = () => {
    const [x, y] = pick(map.solid), pts = [[x, y]];
    let a = rnd() * Math.PI * 2, px = x, py = y;
    for (let k = 0, n = 3 + Math.floor(rnd() * 4); k < n; k++) {
      a += (rnd() - 0.5) * 1.4;
      px += Math.cos(a) * (3 + rnd() * 5); py += Math.sin(a) * (3 + rnd() * 5);
      pts.push([px, py]);
    }
    return { kind: 'crack', pts };
  };
  const soot = (r) => { const [x, y] = pick(map.solid); return { kind: 'soot', x, y, r: r + rnd() * r }; };
  // stage 1: a few scratches
  for (let k = 0; k < 4; k++) stages[0].push(scratch(1 + Math.floor(rnd() * 2)));
  // 2: more, chipped paint, small dents
  for (let k = 0; k < 4; k++) stages[1].push(scratch(2));
  for (let k = 0; k < 5; k++) stages[1].push(chip());
  for (let k = 0; k < 2; k++) stages[1].push(dent(false));
  // 3: big dents, cracks, the window cracks
  for (let k = 0; k < 3; k++) stages[2].push(dent(true));
  for (let k = 0; k < 3; k++) stages[2].push(crack());
  for (let k = 0; k < 6; k++) stages[2].push(chip());
  if (map.glass.length) {
    const [x, y] = pick(map.glass);
    stages[2].push({ kind: 'glass', x, y, rays: 5 + Math.floor(rnd() * 3), seed: rnd() });
  }
  // 4: soot and more of everything
  for (let k = 0; k < 4; k++) stages[3].push(soot(7));
  for (let k = 0; k < 3; k++) stages[3].push(crack());
  for (let k = 0; k < 3; k++) stages[3].push(dent(true));
  for (let k = 0; k < 6; k++) stages[3].push(scratch(2));
  // 5: nearly done for: darkened all over, heavy soot
  stages[4].push({ kind: 'grime', a: 0.18 });
  for (let k = 0; k < 5; k++) stages[4].push(soot(10));
  for (let k = 0; k < 8; k++) stages[4].push(chip());
  // (wrecked: burnt)
  return stages.concat([[{ kind: 'grime', a: 0.22 }, ...Array.from({ length: 6 }, () => soot(12))]]);
}

function paint(g, m, w, h) {
  switch (m.kind) {
    case 'scratch':
      for (let k = 0; k < m.n; k++) {
        const o = k * 1.6;
        g.strokeStyle = 'rgba(40,30,25,0.55)';
        g.lineWidth = 1;
        g.beginPath(); g.moveTo(m.x + o, m.y + o + 0.7); g.lineTo(m.x + m.dx + o, m.y + m.dy + o + 0.7); g.stroke();
        g.strokeStyle = 'rgba(235,235,230,0.75)';
        g.beginPath(); g.moveTo(m.x + o, m.y + o); g.lineTo(m.x + m.dx + o, m.y + m.dy + o); g.stroke();
      }
      break;
    case 'chip': {
      // bare metal showing through, an uneven blob
      g.fillStyle = 'rgba(150,150,145,0.95)';
      g.beginPath();
      for (let k = 0; k < 7; k++) {
        const a = k / 7 * Math.PI * 2, r = m.r * (0.6 + 0.6 * ((m.seed * 97 * (k + 1)) % 1));
        const px = m.x + Math.cos(a) * r, py = m.y + Math.sin(a) * r;
        if (k) g.lineTo(px, py); else g.moveTo(px, py);
      }
      g.closePath(); g.fill();
      g.fillStyle = 'rgba(120,60,30,0.6)';   // (a little rust in it)
      g.beginPath(); g.arc(m.x + m.r * 0.2, m.y + m.r * 0.2, m.r * 0.45, 0, Math.PI * 2); g.fill();
      break;
    }
    case 'dent': {
      // shadow on the top-left, light on the bottom-right: a hollow
      const sh = g.createRadialGradient(m.x - m.r * 0.3, m.y - m.r * 0.3, 0, m.x, m.y, m.r);
      sh.addColorStop(0, 'rgba(0,0,0,0.45)'); sh.addColorStop(0.6, 'rgba(0,0,0,0.18)'); sh.addColorStop(1, 'rgba(0,0,0,0)');
      g.fillStyle = sh;
      g.beginPath(); g.arc(m.x, m.y, m.r, 0, Math.PI * 2); g.fill();
      const li = g.createRadialGradient(m.x + m.r * 0.45, m.y + m.r * 0.45, 0, m.x + m.r * 0.45, m.y + m.r * 0.45, m.r * 0.6);
      li.addColorStop(0, 'rgba(255,255,255,0.3)'); li.addColorStop(1, 'rgba(255,255,255,0)');
      g.fillStyle = li;
      g.beginPath(); g.arc(m.x + m.r * 0.45, m.y + m.r * 0.45, m.r * 0.6, 0, Math.PI * 2); g.fill();
      break;
    }
    case 'crack':
      g.strokeStyle = 'rgba(20,15,10,0.8)';
      g.lineWidth = 1.2;
      g.beginPath();
      m.pts.forEach(([x, y], k) => (k ? g.lineTo(x, y) : g.moveTo(x, y)));
      g.stroke();
      break;
    case 'glass':
      g.strokeStyle = 'rgba(255,255,255,0.85)';
      g.lineWidth = 0.8;
      for (let k = 0; k < m.rays; k++) {
        const a = (k + m.seed) / m.rays * Math.PI * 2, len = 8 + ((m.seed * 53 * (k + 1)) % 1) * 10;
        g.beginPath(); g.moveTo(m.x, m.y);
        g.lineTo(m.x + Math.cos(a) * len * 0.5 + Math.sin(a) * 1.5, m.y + Math.sin(a) * len * 0.5);
        g.lineTo(m.x + Math.cos(a) * len, m.y + Math.sin(a) * len);
        g.stroke();
      }
      g.beginPath(); g.arc(m.x, m.y, 3, 0, Math.PI * 2); g.stroke();
      break;
    case 'soot': {
      const s = g.createRadialGradient(m.x, m.y, 0, m.x, m.y, m.r);
      s.addColorStop(0, 'rgba(15,10,8,0.6)'); s.addColorStop(1, 'rgba(15,10,8,0)');
      g.fillStyle = s;
      g.beginPath(); g.arc(m.x, m.y, m.r, 0, Math.PI * 2); g.fill();
      break;
    }
    case 'grime':
      g.fillStyle = `rgba(25,18,12,${m.a})`;
      g.fillRect(0, 0, w, h);
      break;
  }
}

const maps = new Map();     // body art -> its map and marks
const pictures = new Map(); // body art -> [stage] -> canvas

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
  g.globalCompositeOperation = 'source-atop';
  for (let s = 0; s < stage; s++) for (const m of info.marks[s]) paint(g, m, w, h);
  return (byStage[stage] = { ...f, img: c });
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

/**
 * A wreck's smoke: puffs from its engine that rise, spread and fade. Kept in the world without
 * its scrolling (`shift`: game.shiftTotal), so they stay put as the world moves. Timed by real
 * seconds, only while `running`.
 */
export class Smoke {
  constructor() { this.puffs = []; this.wait = 0; this.puff = null; this.seed = seeded(77); }

  clear() { this.puffs.length = 0; this.wait = 0; this.time = 0; }

  /** Move on by dt seconds, putting out puffs at (x, y) (world px, with the shift added). */
  step(dt, at) {
    for (const p of this.puffs) {
      p.age += dt;
      p.x += (SMOKE.drift + p.vx) * dt;
      p.y -= SMOKE.rise * (1 - p.age / SMOKE.life * 0.5) * dt;
      p.r += SMOKE.grow * dt;
    }
    this.puffs = this.puffs.filter((p) => p.age < SMOKE.life);
    this.time = (this.time || 0) + dt;
    if (!at || this.time < SMOKE.delay) return;
    const thick = Math.min(1, (this.time - SMOKE.delay) / SMOKE.ramp);
    this.wait -= dt;
    while (this.wait <= 0 && this.puffs.length < SMOKE.max) {
      this.wait += SMOKE.every / (0.35 + 0.65 * thick);
      const r = this.seed;
      this.puffs.push({ x: at[0] + (r() - 0.5) * 6, y: at[1] + (r() - 0.5) * 4, vx: (r() - 0.5) * 14, r: SMOKE.r0 + r() * 3, age: 0, dark: 0.3 + r() * 0.5 });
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
      const t = p.age / SMOKE.life;
      // thick and dark from the engine, greyer and thinner as it rises
      const a = Math.min(1, p.age / 0.15) * (1 - t) ** 1.4 * 0.75;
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
