// make-extras.mjs — Sandbox's terrain extras (src/extras.js): shrinks the full-size art to the size
// the game draws it at, and traces each one's outline.
//
//   node tools/make-extras.mjs [folder of the full-size art]     (assets/terrain-extras by default)
//
// The full-size art (bush, cactus_0, cactus_1, cactus_2, rock: .png) isn't in the repository: it's
// many times bigger than the game needs. This writes assets/extra_<name>.png, at RES px per stage
// px (the ground tiles are 1, the trucks and tumbleweeds about 1.5: any more and the extras look
// sharper than what's round them), and src/extra-shapes.js. Set the sizes in SIZES and rerun it.

import { readFileSync, writeFileSync } from 'node:fs';
import { deflateSync, inflateSync } from 'node:zlib';
import { join } from 'node:path';

const from = process.argv[2] || new URL('../assets/terrain-extras/', import.meta.url).pathname;
const RES = 1.25;
/** How tall each is drawn (stage px, 64 to 2.5 m; at size 1), how it's outlined, and how finely (px). */
const SIZES = {
  rock: { h: 42, hull: true, eps: 0.6 },        // 1.6 m: a big rock, low enough to drive over
  cactus_0: { h: 118, eps: 3.8 },               // 4.6 m: a saguaro
  cactus_1: { h: 33, hull: true, eps: 1.2 },    // 1.3 m: a barrel cactus, low enough to straddle
  cactus_2: { h: 84, eps: 4 },                // 3.3 m: a clump
  bush: { h: 42, hull: true, eps: 1.5, inset: 0.1 },  // 1.6 m
};

// ---- PNG in and out (8-bit RGBA)

function decode(buf) {
  let p = 8, w = 0, h = 0, channels = 4;
  const idat = [];
  while (p < buf.length) {
    const len = buf.readUInt32BE(p), type = buf.toString('latin1', p + 4, p + 8), d = buf.subarray(p + 8, p + 8 + len);
    if (type === 'IHDR') {
      w = d.readUInt32BE(0); h = d.readUInt32BE(4);
      if (d[8] !== 8 || d[9] !== 6 || d[12]) throw new Error('expected an 8-bit RGBA PNG, not interlaced');
    } else if (type === 'IDAT') idat.push(d);
    p += 12 + len;
  }
  const raw = inflateSync(Buffer.concat(idat)), stride = w * channels, out = new Uint8Array(stride * h);
  for (let y = 0; y < h; y++) {
    const f = raw[y * (stride + 1)];
    for (let i = 0; i < stride; i++) {
      const v = raw[y * (stride + 1) + 1 + i];
      const a = i >= channels ? out[y * stride + i - channels] : 0, b = y ? out[(y - 1) * stride + i] : 0;
      const c = y && i >= channels ? out[(y - 1) * stride + i - channels] : 0;
      let add = 0;
      if (f === 1) add = a; else if (f === 2) add = b; else if (f === 3) add = (a + b) >> 1;
      else if (f === 4) { const q = a + b - c, pa = Math.abs(q - a), pb = Math.abs(q - b), pc = Math.abs(q - c); add = pa <= pb && pa <= pc ? a : pb <= pc ? b : c; }
      out[y * stride + i] = v + add;
    }
  }
  return { w, h, px: out };
}

const CRC = Array.from({ length: 256 }, (_, n) => { for (let k = 0; k < 8; k++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1; return n >>> 0; });
function encode({ w, h, px }) {
  const chunk = (type, d) => {
    const b = Buffer.alloc(12 + d.length);
    b.writeUInt32BE(d.length, 0); b.write(type, 4, 'latin1'); d.copy(b, 8);
    let c = 0xffffffff;
    for (let i = 4; i < 8 + d.length; i++) c = CRC[(c ^ b[i]) & 255] ^ (c >>> 8);
    b.writeUInt32BE((c ^ 0xffffffff) >>> 0, 8 + d.length);
    return b;
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(w, 0); head.writeUInt32BE(h, 4); head[8] = 8; head[9] = 6;
  const raw = Buffer.alloc((w * 4 + 1) * h);
  for (let y = 0; y < h; y++) Buffer.from(px.buffer, px.byteOffset + y * w * 4, w * 4).copy(raw, y * (w * 4 + 1) + 1);
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', head), chunk('IDAT', deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0))]);
}

// ---- shrinking

/** Only the biggest piece of the picture (with its soft edge), without stray specks, cropped to it. */
function clean({ w, h, px }) {
  const seen = new Int32Array(w * h);
  let best = 0, bestN = 0, n = 0;
  for (let s = 0; s < w * h; s++) {
    if (seen[s] || px[s * 4 + 3] < 128) continue;
    const stack = [s]; let size = 0; seen[s] = ++n;
    while (stack.length) {
      const i = stack.pop(), x = i % w; size++;
      for (const j of [x ? i - 1 : -1, x < w - 1 ? i + 1 : -1, i - w, i + w]) if (j >= 0 && j < w * h && !seen[j] && px[j * 4 + 3] >= 128) { seen[j] = n; stack.push(j); }
    }
    if (size > bestN) { bestN = size; best = n; }
  }
  let x0 = w, y0 = h, x1 = 0, y1 = 0;
  for (let i = 0; i < w * h; i++) if (seen[i] === best) { const x = i % w, y = (i / w) | 0; x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
  const W = x1 - x0 + 1, H = y1 - y0 + 1, out = new Uint8Array(W * H * 4);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const i = (y + y0) * w + x + x0;
    // (a soft edge pixel keeps its alpha if it's beside the piece; its colour is the piece's there)
    let src = seen[i] === best ? i : -1;
    if (src < 0 && px[i * 4 + 3] > 0) for (const j of [i - 1, i + 1, i - w, i + w]) if (seen[j] === best) { src = j; break; }
    if (src < 0) continue;
    const o = (y * W + x) * 4;
    out.set([px[src * 4], px[src * 4 + 1], px[src * 4 + 2], px[i * 4 + 3]], o);
  }
  return { w: W, h: H, px: out };
}

/** Shrunk to W x H by averaging the area each new pixel covers (weighted by alpha, so edges keep their colour). */
function shrink({ w, h, px }, W, H) {
  const out = new Uint8Array(W * H * 4);
  for (let Y = 0; Y < H; Y++) for (let X = 0; X < W; X++) {
    const xa = X * w / W, xb = (X + 1) * w / W, ya = Y * h / H, yb = (Y + 1) * h / H;
    let r = 0, g = 0, b = 0, a = 0, t = 0;
    for (let y = Math.floor(ya); y < Math.min(h, Math.ceil(yb)); y++) for (let x = Math.floor(xa); x < Math.min(w, Math.ceil(xb)); x++) {
      const k = (Math.min(yb, y + 1) - Math.max(ya, y)) * (Math.min(xb, x + 1) - Math.max(xa, x));
      const i = (y * w + x) * 4, ka = k * px[i + 3];
      r += px[i] * ka; g += px[i + 1] * ka; b += px[i + 2] * ka; a += ka; t += k;
    }
    if (a > 0) out.set([r / a, g / a, b / a, a / t].map(Math.round), (Y * W + X) * 4);
  }
  return { w: W, h: H, px: out };
}

// ---- outlines

/** The outline of the picture's solid part, a point per edge pixel, clockwise from the top (Moore tracing). */
function trace({ w, h, px }) {
  const solid = (x, y) => x >= 0 && y >= 0 && x < w && y < h && px[(y * w + x) * 4 + 3] >= 128;
  let sx = 0, sy = 0;
  find: for (sy = 0; sy < h; sy++) for (sx = 0; sx < w; sx++) if (solid(sx, sy)) break find;
  const dirs = [[1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0], [-1, -1], [0, -1], [1, -1]];
  const out = [];
  let x = sx, y = sy, d = 0;
  do {
    out.push([x + 0.5, y + 0.5]);
    let k = 0;
    for (; k < 8; k++) { const e = (d + 6 + k) % 8; if (solid(x + dirs[e][0], y + dirs[e][1])) { x += dirs[e][0]; y += dirs[e][1]; d = e; break; } }
    if (k === 8) break;
  } while ((x !== sx || y !== sy) && out.length < 1e5);
  return out;
}

function hull(points) {
  const P = points.slice().sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const cross = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const half = (list) => { const s = []; for (const p of list) { while (s.length > 1 && cross(s[s.length - 2], s[s.length - 1], p) <= 0) s.pop(); s.push(p); } s.pop(); return s; };
  return [...half(P), ...half(P.reverse())];   // (clockwise on screen, y down)
}

/** Ramer-Douglas-Peucker, round a closed outline. */
function simplify(points, eps) {
  const run = (a, b) => {
    const [ax, ay] = points[a], [bx, by] = points[b % points.length], l = Math.hypot(bx - ax, by - ay) || 1e-9;
    let far = 0, at = -1;
    for (let i = a + 1; i < b; i++) {
      const [x, y] = points[i], d = l < 1e-6 ? Math.hypot(x - ax, y - ay) : Math.abs((bx - ax) * (y - ay) - (by - ay) * (x - ax)) / l;
      if (d > far) { far = d; at = i; }
    }
    return far > eps ? [...run(a, at), ...run(at, b)] : [points[a]];
  };
  let mid = 0;
  points.forEach((p, i) => { if (Math.hypot(p[0] - points[0][0], p[1] - points[0][1]) > Math.hypot(points[mid][0] - points[0][0], points[mid][1] - points[0][1])) mid = i; });
  return [...run(0, mid), ...run(mid, points.length)];
}

const shapes = {};
for (const [name, S] of Object.entries(SIZES)) {
  const art = clean(decode(readFileSync(join(from, `${name}.png`))));
  const H = Math.round(S.h * RES), W = Math.round(art.w / art.h * H);
  const small = shrink(art, W, H);
  writeFileSync(new URL(`../assets/extra_${name}.png`, import.meta.url), encode(small));
  let pts = trace(small);
  if (S.hull) pts = hull(pts);
  pts = simplify(pts, S.eps * RES).map(([x, y]) => [(x - W / 2) / RES, (y - H) / RES]);
  if (S.inset) pts = pts.map(([x, y]) => [x * (1 - S.inset), -H / RES / 2 + (y + H / RES / 2) * (1 - S.inset)]);
  shapes[name] = { w: W / RES, h: H / RES, outline: pts.map((p) => p.map((v) => Math.round(v * 10) / 10)) };
  console.log(`${name}: ${W}x${H} px, ${shapes[name].w.toFixed(0)}x${shapes[name].h.toFixed(0)} on the stage, ${pts.length} points`);
}
writeFileSync(new URL('../src/extra-shapes.js', import.meta.url), `// extra-shapes.js — Sandbox's terrain extras' sizes and outlines, for src/extras.js.
// Made by tools/make-extras.mjs from their art: don't edit by hand, rerun it.
// Each: how big it's drawn (w, h: stage px, at size 1), and its outline, [x, y] points clockwise
// from its top, from the middle of its base (y up is negative).

export const EXTRA_SHAPES = {
${Object.entries(shapes).map(([k, s]) => `  ${k}: { w: ${s.w}, h: ${s.h}, outline: [${s.outline.map((p) => `[${p.join(', ')}]`).join(', ')}] },`).join('\n')}
};
`);
