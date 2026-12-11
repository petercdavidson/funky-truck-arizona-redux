/**
 * A stand-in for a canvas's 2D context that writes nothing: it notes every call and setting, so
 * a screen can be drawn once into it, compared with the last time (`key`), and only then drawn
 * for real (`replay`) onto a canvas of its own. Text and rounded shapes drawn straight onto the
 * game's big canvas every frame cost Chrome on a 120 Hz Mac half its frame rate; a screen that
 * hasn't changed is just copied in, or, while the game is paused, not drawn at all.
 *
 * Measurements and the like (`measureText`, `getTransform`) come from a real 1x1 canvas that
 * follows every setting, so drawing code behaves as it would on the real one. Images and other
 * objects count as the same if they're the same object: draw only images that don't change
 * (sprites, `Renderer.boxImage`'s boxes) through it.
 */
const DRAWS = new Set(['fill', 'stroke', 'fillRect', 'strokeRect', 'clearRect', 'fillText', 'strokeText', 'drawImage', 'putImageData']);
const QUERIES = new Set(['measureText', 'getTransform', 'isPointInPath', 'isPointInStroke', 'getImageData', 'getLineDash', 'getContextAttributes']);

export class RecordingContext {
  constructor() {
    const c = document.createElement('canvas');
    c.width = c.height = 1;
    this.real = c.getContext('2d');
    this.ids = new WeakMap();
    this.nextId = 1;
    this.ops = [];
    this.ctx = new Proxy(this.real, {
      get: (t, name) => {
        const v = t[name];
        if (typeof v !== 'function') return v;
        if (QUERIES.has(name)) return v.bind(t);
        return (...args) => {
          this.ops.push([name, args]);
          return DRAWS.has(name) ? undefined : v.apply(t, args);
        };
      },
      set: (t, name, value) => { this.ops.push(['=', name, value]); t[name] = value; return true; },
    });
  }

  /** Start a fresh recording, from the context's defaults. */
  begin() {
    this.ops = [];
    this.real.reset?.();
    this.real.setTransform(1, 0, 0, 1, 0, 0);
  }

  /** A string that's the same only if the recorded drawing is. */
  key() {
    const id = (o) => {
      if (!this.ids.has(o)) this.ids.set(o, this.nextId++);
      return `#${this.ids.get(o)}`;
    };
    return JSON.stringify(this.ops, (k, v) => {
      if (v && typeof v === 'object' && !Array.isArray(v)) return 'a' in v && 'f' in v && 'e' in v ? [v.a, v.b, v.c, v.d, v.e, v.f] : id(v);
      return v;
    });
  }

  /** Draw what was recorded onto `ctx` (left as it was found). */
  replay(ctx) {
    ctx.save();
    try {
      for (const [name, a, b] of this.ops) {
        if (name === '=') ctx[a] = b;
        else ctx[name](...a);
      }
    } finally { ctx.restore(); }
  }
}
