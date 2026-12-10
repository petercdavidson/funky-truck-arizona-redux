// telemetry.js — sends anonymous play results to the game's own server (/api/play, the Worker in
// server/worker.js): Stages runs (for medal times), Classic and Endless runs, stunt track runs and
// Sandbox sessions, each with where it ended, how long it was played, the score and (Sandbox) its
// settings. No DOM access: main.js gives it the store and a `send` function. Nothing personal is
// sent: a random player id made on this device (so one keen player's hundred runs count as one
// player), the game's version, and how the run went. Off with Options > Share Play Stats
// (`game.shareStats`); the server keeps no IP addresses.
//
// Runs wait in a small saved queue (`funkytruck.playQueue`) until they're sent, so a run finished
// offline goes the next time the game is open. A run under way when the page is hidden is kept
// aside (`funkytruck.openRun`, `hold`): back on the page it's dropped (`unhold`; the run goes on),
// and if the page never comes back (closed, or the phone gave up on it) it's sent next time as a
// 'close' (`resume`). Failures never reach the game.

/** The most runs kept waiting; older ones are dropped first. */
export const QUEUE_MAX = 50;

/** What a run is from (Game.runInfo): */
export const PLAY_MODES = ['stages', 'classic', 'endless', 'sandbox', 'stunt'];
/** How it ended: over the finish line, wrecked, left (quit, restarted, Endless's End Run), or the page closed mid-run. */
export const PLAY_RESULTS = ['finish', 'wreck', 'quit', 'close'];

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const int = (v, lo, hi) => Number.isInteger(v) && v >= lo && v <= hi;
const intOrNull = (v, lo, hi) => v === null || int(v, lo, hi);
/** The longest run or session, in steps (a day). */
export const MAX_STEPS = 70 * 3600 * 24;
const BIG = 2_000_000_000;
const FLAGS = ['damage', 'tricks', 'retro', 'ghost', 'self'];
/** Which of a payload's numbers each mode has (the others are null). */
const HAS = {
  stages: { track: [0, 9], level: true, clock: true, metres: false },
  classic: { track: null, level: true, clock: false, metres: false },
  endless: { track: null, level: false, clock: false, metres: true },
  sandbox: { track: [0, 999], level: false, clock: false, metres: 'maybe' },
  stunt: { track: [0, 63], level: false, clock: true, metres: false },
};

/** Sandbox's settings as sent: choice indices by key. */
function validSettings(s) {
  if (!s || typeof s !== 'object' || Array.isArray(s)) return false;
  const keys = Object.keys(s);
  return keys.length <= 40 && keys.every((k) => /^[a-z][a-zA-Z0-9]{0,19}$/.test(k) && int(s[k], 0, 999));
}

/**
 * Whether `p` is a well-formed payload, as the server takes it (server/worker.js uses this too).
 * Returns it, or null.
 */
export function checkPlay(p) {
  if (!p || typeof p !== 'object' || Array.isArray(p)) return null;
  if (typeof p.v !== 'string' || !/^\d+\.\d+\.\d+$/.test(p.v) || typeof p.pid !== 'string' || !UUID.test(p.pid)) return null;
  const has = HAS[p.mode];
  if (!PLAY_MODES.includes(p.mode) || !PLAY_RESULTS.includes(p.result)) return null;
  if (has.track ? !int(p.track, ...has.track) : p.track !== null) return null;
  if (has.level ? !int(p.level, 0, 8) : p.level !== null) return null;
  if (has.clock ? !int(p.clock, 0, MAX_STEPS) : p.clock !== null) return null;
  // (a finishing time only for a finished Stages run)
  if (p.mode === 'stages' && p.result === 'finish' ? !int(p.time, 1, MAX_STEPS) : p.time !== null) return null;
  if (has.metres === true ? !int(p.metres, 0, BIG) : has.metres ? !intOrNull(p.metres, 0, BIG) : p.metres !== null) return null;
  if (!intOrNull(p.steps, 0, MAX_STEPS) || !intOrNull(p.score, 0, BIG) || !intOrNull(p.x, -BIG, BIG) || !intOrNull(p.y, -BIG, BIG)) return null;
  for (const k of FLAGS) if (typeof p[k] !== 'boolean') return null;
  if (p.mode === 'sandbox' ? !validSettings(p.settings) : p.settings !== null) return null;
  return p;
}

/** A run as sent: `run` is what Game.runInfo gives. Returns null if anything is off. */
export function runPayload(run, version, pid) {
  if (!run || typeof run !== 'object') return null;
  const n = (v) => (v === undefined ? null : v);
  const p = {
    v: version, pid, mode: run.mode, track: n(run.track), result: run.result,
    steps: n(run.steps), time: run.result === 'finish' ? n(run.time) : null, clock: n(run.clock), level: n(run.level),
    x: n(run.x), y: n(run.y), score: n(run.score), metres: n(run.metres),
    damage: !!run.damage, tricks: !!run.tricks, retro: !!run.retro, ghost: !!run.ghost, self: !!run.self,
    settings: run.settings ? { ...run.settings } : null,
  };
  return checkPlay(p);
}

/** A run left waiting by 1.27.x / 1.28.0-1.28.1 (Stages only, sent to /api/run), as a payload now. */
function fromOldRun(r) {
  if (!r || typeof r !== 'object') return null;
  return checkPlay({
    v: r.v, pid: r.pid, mode: 'stages', track: r.track, result: r.result, steps: null, time: r.time ?? null,
    clock: r.clock, level: r.level, x: null, y: null, score: null, metres: null,
    damage: r.damage, tricks: r.tricks, retro: r.retro, ghost: r.ghost, self: false, settings: null,
  });
}

export class Telemetry {
  /**
   * @param {object} o
   * @param {{get: Function, set: Function}} o.store  the game's store (keys under `funkytruck.`)
   * @param {(payload: object) => Promise<'sent'|'rejected'|'failed'>} o.send  posts one run
   * @param {() => boolean} o.enabled  whether to send now (the option is on, and this is the real site)
   * @param {string} o.version  the game's version
   * @param {() => string} o.uuid  makes a random id (crypto.randomUUID in the browser)
   */
  constructor({ store, send, enabled, version, uuid }) {
    Object.assign(this, { store, send, enabled, version, uuid });
    this.busy = false;
  }

  /** This device's random player id, made and saved the first time it's needed. */
  get pid() {
    let id = this.store.get('playerId');
    if (typeof id !== 'string' || !UUID.test(id)) { id = this.uuid(); this.store.set('playerId', id); }
    return id;
  }

  get queue() {
    const q = this.store.get('playQueue');
    return Array.isArray(q) ? q.filter((p) => checkPlay(p) !== null).slice(-QUEUE_MAX) : [];
  }

  push(p) { this.store.set('playQueue', [...this.queue, p].slice(-QUEUE_MAX)); }

  /** A run has ended (Game's onRunEnd): queue it and try sending. */
  report(run) {
    if (!this.enabled()) return;
    this.unhold();
    const p = runPayload(run, this.version, this.pid);
    if (!p) return;
    this.push(p);
    return this.flush();
  }

  /** The page is being hidden mid-run: keep the run as it is now (a 'close'), in case it never comes back. */
  hold(run) {
    if (!this.enabled()) return;
    const p = run && runPayload({ ...run, result: 'close' }, this.version, this.pid);
    if (p) this.store.set('openRun', p);
  }

  /** Back on the page: the run goes on, so forget the one kept aside. */
  unhold() { if (this.store.get('openRun') !== null) this.store.set('openRun', null); }

  /**
   * The game has just loaded: a run kept aside last time was never finished (a 'close'), and
   * runs left by older versions are brought over. Then send what's waiting.
   */
  resume() {
    if (!this.enabled()) return Promise.resolve();
    const open = checkPlay(this.store.get('openRun'));
    if (open) this.push(open);
    this.unhold();
    const old = this.store.get('runQueue');
    if (Array.isArray(old)) {
      for (const r of old) { const p = fromOldRun(r); if (p) this.push(p); }
      this.store.set('runQueue', null);
    }
    return this.flush();
  }

  /** Sharing was switched off: forget the runs not yet sent. */
  clear() { this.store.set('playQueue', []); this.unhold(); }

  /**
   * Send what's waiting, oldest first. A run the server turns away (bad data) is dropped; one that
   * couldn't get through stays, and sending stops until next time.
   */
  async flush() {
    if (this.busy || !this.enabled()) return;
    this.busy = true;
    try {
      for (;;) {
        const [next] = this.queue;
        if (!next) break;
        let outcome;
        try { outcome = await this.send(next); } catch { outcome = 'failed'; }
        if (outcome === 'failed') break;
        // (taken off by its contents, as the queue may have changed while it was being sent)
        const q = this.queue, i = q.findIndex((p) => JSON.stringify(p) === JSON.stringify(next));
        if (i >= 0) q.splice(i, 1);
        this.store.set('playQueue', q);
      }
    } finally {
      this.busy = false;
    }
  }
}
