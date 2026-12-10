// telemetry.js — sends anonymous Stages run results to the game's own server (/api/run, the Worker
// in server/worker.js), to set medal times from how real players do. No DOM access: main.js gives
// it the store and a `send` function. Nothing personal is sent: a random player id made on this
// device (so one keen player's hundred runs count as one player), the game's version, and how the
// run went. Off with Options > Share Play Stats (`game.shareStats`); the server keeps no IP addresses.
//
// Runs wait in a small saved queue (`funkytruck.runQueue`) until they're sent, so a run finished
// offline goes the next time the game is open. Failures never reach the game.

/** The most runs kept waiting; older ones are dropped first. */
export const QUEUE_MAX = 50;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const RESULTS = ['finish', 'wreck', 'quit'];
const int = (v, lo, hi) => Number.isInteger(v) && v >= lo && v <= hi;

/**
 * A run as sent: `run` is what Game.reportTrial gives, checked. Returns null if anything is off.
 * (The server checks the same things: keep them in step with server/worker.js.)
 */
export function runPayload(run, version, pid) {
  if (!run || typeof run !== 'object' || !RESULTS.includes(run.result)) return null;
  const time = run.result === 'finish' ? run.time : null;
  if (!int(run.track, 0, 9) || !int(run.clock, 0, 70 * 3600 * 10) || !int(run.level, 0, 8)) return null;
  if (time !== null && !int(time, 1, 70 * 3600 * 10)) return null;
  if (!/^\d+\.\d+\.\d+$/.test(version) || !UUID.test(pid)) return null;
  return {
    v: version, pid, track: run.track, result: run.result, time, clock: run.clock, level: run.level,
    damage: !!run.damage, tricks: !!run.tricks, retro: !!run.retro, ghost: !!run.ghost,
  };
}

/** Whether a saved queue entry still looks like a payload (anything else is dropped). */
const validQueued = (p) => !!p && typeof p === 'object' && UUID.test(p.pid) && runPayload({ ...p }, p.v, p.pid) !== null;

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
    const q = this.store.get('runQueue');
    return Array.isArray(q) ? q.filter(validQueued).slice(-QUEUE_MAX) : [];
  }

  /** A run has ended (Game's onRunEnd): queue it and try sending. */
  report(run) {
    if (!this.enabled()) return;
    const p = runPayload(run, this.version, this.pid);
    if (!p) return;
    this.store.set('runQueue', [...this.queue, p].slice(-QUEUE_MAX));
    return this.flush();
  }

  /** Sharing was switched off: forget the runs not yet sent. */
  clear() { this.store.set('runQueue', []); }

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
        this.store.set('runQueue', q);
      }
    } finally {
      this.busy = false;
    }
  }
}
