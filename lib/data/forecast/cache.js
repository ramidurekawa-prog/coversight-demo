/**
 * The one cache Covercast's slow results go through.
 *
 * An entry is keyed by who it belongs to (the scope: a tenant and room on the
 * server, 'browser' in a person's own tab), what was computed, the engine
 * version, and a fingerprint of every input the computation read: each day's
 * and hour's values and every signal. Two groups with the same room name and
 * the same dates can never share an entry, and a correction to any past day
 * changes the fingerprint, so the result is worked out again.
 *
 * With no scope nothing is kept: the caller computes every time. Stored
 * results are frozen so one reader can't change what the next one gets.
 *
 * Pure JS (no React, no Node APIs): the browser, the server and tests share it.
 */

/** Two independent 32-bit hashes of a string, as one base-36 token. */
export function fingerprint(text) {
  let a = 0x811c9dc5, b = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    a = Math.imul(a ^ c, 0x01000193);
    b = (Math.imul(b, 31) + c) | 0;
  }
  return `${(a >>> 0).toString(36)}.${(b >>> 0).toString(36)}.${text.length.toString(36)}`;
}

/**
 * Every value a backtest or a model pick reads from a series: all days, hours
 * and quarter-hours, not just the last day and the count. (Rows are built by
 * the same code in the same field order, so plain JSON is stable here.)
 */
export function seriesPrint(series) {
  return fingerprint(JSON.stringify([series?.days ?? null, series?.hours ?? null, series?.quarters ?? null]));
}

/** Stable JSON: object keys sorted, so the same content always gives the same text. */
export function stable(x) {
  if (x === null || typeof x !== 'object') return JSON.stringify(x ?? null);
  if (Array.isArray(x)) return `[${x.map(stable).join(',')}]`;
  return `{${Object.keys(x).sort().map((k) => `${JSON.stringify(k)}:${stable(x[k])}`).join(',')}}`;
}

/** The scope a caller is allowed to cache under: what it passed, a person's own tab, or none. */
export const scopeOf = (scope) => (typeof scope === 'string' && scope ? scope : typeof window !== 'undefined' ? 'browser' : null);

function deepFreeze(x) {
  if (x && typeof x === 'object' && !Object.isFrozen(x) && !(x instanceof Map) && !(x instanceof Set)) {
    Object.freeze(x);
    for (const v of Object.values(x)) deepFreeze(v);
  }
  return x;
}

/**
 * A bounded, time-limited store. `key(scope, ...parts)` is null when there is
 * no scope, and `get`/`set` with a null key do nothing.
 * @param {{ max?: number, ttlMs?: number, now?: () => number }} [opt]
 */
export function boundedCache({ max = 50, ttlMs = 6 * 3_600_000, now = Date.now } = {}) {
  const m = new Map();
  return {
    key: (scope, ...parts) => { const s = scopeOf(scope); return s ? [s, ...parts].join('|') : null; },
    get(k) {
      if (!k) return undefined;
      const e = m.get(k);
      if (!e) return undefined;
      if (now() - e.at > ttlMs) { m.delete(k); return undefined; }
      m.delete(k); m.set(k, e); // most recently used last
      return e.value;
    },
    set(k, value) {
      if (!k) return value;
      m.delete(k);
      m.set(k, { at: now(), value: deepFreeze(value) });
      while (m.size > max) m.delete(m.keys().next().value);
      return value;
    },
    /** Drop every entry of one scope (a tenant's room), or everything. */
    drop(scope) { if (!scope) m.clear(); else for (const k of [...m.keys()]) if (k.startsWith(`${scope}|`)) m.delete(k); },
    get size() { return m.size; },
  };
}
