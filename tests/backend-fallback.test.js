// The browser-only demo is for a host with no backend. A backend that is there
// and failing must never be answered with the sample (finding F15).
import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import { noBackend } from '../lib/client/backend.js';

describe('when the first load fails', () => {
  it('falls back to the browser demo only when there is no backend', () => {
    expect(noBackend({ status: 404 })).toBe(true);
    expect(noBackend({ status: 503, code: 'unavailable' })).toBe(true);
  });

  it('an outage, a server error, a rate limit or a dropped connection is a failure, never the sample', () => {
    for (const err of [{ status: 500, code: 'internal' }, { status: 503 }, { status: 502 }, { status: 504 }, { status: 429 }, { status: 403, code: 'forbidden' }, {}, null, undefined, new TypeError('Failed to fetch')]) {
      expect(noBackend(err), JSON.stringify(err)).toBe(false);
    }
  });

  it('the engine asks before it falls back, and marks the load failed otherwise', () => {
    const src = readFileSync(new URL('../components/engine.js', import.meta.url), 'utf8');
    const hydrate = src.slice(src.indexOf('async hydrate()'), src.indexOf('dismissNotice()'));
    // Every call to hydrateLocal() in hydrate() is behind noBackend(err).
    const calls = [...hydrate.matchAll(/hydrateLocal\(\)/g)];
    expect(calls).toHaveLength(1);
    expect(hydrate).toMatch(/if \(noBackend\(err\)\) \{ hydrateLocal\(\); return; \}/);
    expect(hydrate).toMatch(/failed: true/);
  });

  it('the server names "no database" so the browser can tell it from an outage', () => {
    const src = readFileSync(new URL('../server/session.ts', import.meta.url), 'utf8');
    expect(src).toMatch(/NoDatabaseError[^\n]+code: 'unavailable'[^\n]+status: 503/);
  });
});
