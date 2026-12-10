// server/worker.js — the game's only server code (Cloudflare Workers). Everything else on the site
// is static files (wrangler.jsonc's assets); this runs only for /api/* (`run_worker_first`).
//
// POST /api/run: one Stages run's result from src/telemetry.js, checked and stored in D1 (the
// `runs` table, made here on first use). No IP address or anything else about the sender is kept.
// A rate limit (by IP, not stored) keeps one sender from flooding it.

const SCHEMA = `CREATE TABLE IF NOT EXISTS runs (
  id INTEGER PRIMARY KEY,
  at INTEGER NOT NULL,      -- when it arrived (ms since 1970)
  v TEXT NOT NULL,          -- the game's version
  pid TEXT NOT NULL,        -- the device's random player id
  track INTEGER NOT NULL,   -- 0-8 a stage, 9 All Nine
  result TEXT NOT NULL,     -- finish | wreck | quit
  time INTEGER,             -- finish: the time in 1/70 s steps (else null)
  clock INTEGER NOT NULL,   -- the clock when the run ended (steps)
  level INTEGER NOT NULL,   -- the stage the run ended on (0-8; All Nine goes through them all)
  damage INTEGER NOT NULL, tricks INTEGER NOT NULL, retro INTEGER NOT NULL, ghost INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS runs_track ON runs (track, v);`;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const int = (v, lo, hi) => Number.isInteger(v) && v >= lo && v <= hi;
const MAX_STEPS = 70 * 3600 * 10;

/** The run if it's well formed (the same checks as runPayload in src/telemetry.js), else null. */
export function checkRun(r) {
  if (!r || typeof r !== 'object' || Array.isArray(r)) return null;
  if (!['finish', 'wreck', 'quit'].includes(r.result)) return null;
  if (!int(r.track, 0, 9) || !int(r.clock, 0, MAX_STEPS) || !int(r.level, 0, 8)) return null;
  if (r.result === 'finish' ? !int(r.time, 1, MAX_STEPS) : r.time !== null) return null;
  if (typeof r.v !== 'string' || !/^\d+\.\d+\.\d+$/.test(r.v) || typeof r.pid !== 'string' || !UUID.test(r.pid)) return null;
  for (const k of ['damage', 'tricks', 'retro', 'ghost']) if (typeof r[k] !== 'boolean') return null;
  return r;
}

let schemaReady = null; // once per Worker instance

const reply = (status, body = null) => new Response(body, { status, headers: { 'Cache-Control': 'no-store' } });

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname !== '/api/run') return reply(404, 'Not found');
    if (request.method !== 'POST') return reply(405, 'POST only');
    if (env.LIMITER) {
      const { success } = await env.LIMITER.limit({ key: request.headers.get('CF-Connecting-IP') || 'unknown' });
      if (!success) return reply(429, 'Slow down');
    }
    const text = await request.text();
    if (text.length > 2000) return reply(413, 'Too big');
    let run;
    try { run = checkRun(JSON.parse(text)); } catch { run = null; }
    if (!run) return reply(400, 'Bad run');
    try {
      schemaReady ??= env.DB.exec(SCHEMA.replace(/\s*--[^\n]*/g, '').replace(/\n\s*/g, ' ').replace(/;\s*/g, ';\n'));
      await schemaReady;
    } catch (e) {
      schemaReady = null;
      throw e;
    }
    await env.DB.prepare(
      'INSERT INTO runs (at, v, pid, track, result, time, clock, level, damage, tricks, retro, ghost) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    ).bind(Date.now(), run.v, run.pid, run.track, run.result, run.time, run.clock, run.level,
      +run.damage, +run.tricks, +run.retro, +run.ghost).run();
    return reply(204);
  },
};
