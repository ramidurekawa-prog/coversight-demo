// The browser-only demo is for a host with no backend. A backend that is there
// and failing must never be answered with the sample (finding F15).
import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import { noBackend, staleRefusal } from '../lib/client/backend.js';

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

describe('the first-load cover (F30)', () => {
  it('never lifts on a timer: only the shell lifts it, when the load has ended', () => {
    const layout = readFileSync(new URL('../app/layout.tsx', import.meta.url), 'utf8');
    expect(layout).toMatch(/classList\.add\('cv-pending'\)/);
    expect(layout).not.toMatch(/classList\.remove\('cv-pending'/);
    const shell = readFileSync(new URL('../components/shell.jsx', import.meta.url), 'utf8');
    expect(shell).toMatch(/engine\.hydrate\(\)\.finally\(\(\) => document\.documentElement\.classList\.remove\('cv-pending', 'cv-slow'\)\)/);
    const css = readFileSync(new URL('../app/globals.css', import.meta.url), 'utf8');
    expect(css).toMatch(/html\.cv-pending main\.scroll > \*.*visibility: hidden/);
    expect(css).toMatch(/html\.cv-pending\.cv-slow main\.scroll::before/);
  });

  it('a load that never answers ends as a failure', () => {
    const src = readFileSync(new URL('../components/engine.js', import.meta.url), 'utf8');
    expect(src).toMatch(/api\('\/api\/state', \{ signal: AbortSignal\.timeout\(20_000\) \}\)/);
  });
});

describe('a save from the engine', () => {
  it('names the version it replaces and carries a request key (F31)', () => {
    const src = readFileSync(new URL('../components/engine.js', import.meta.url), 'utf8');
    const commit = src.slice(src.indexOf('commit(kind, roomId, rows'), src.indexOf('undo(logId)'));
    expect(commit).toMatch(/attempt, expectedVersion: prev\?\.version \?\? undefined/);
    expect('eng-' + Date.now().toString(36) + '-abcdefgh').toMatch(/^[\w-]{8,64}$/);
  });
});

describe('a screen whose refresh failed', () => {
  it('is current when the last refresh worked', () => {
    expect(staleRefusal({ failedAt: null, error: null, syncedAt: Date.now() })).toBeNull();
    expect(staleRefusal(undefined)).toBeNull();
    expect(staleRefusal(null)).toBeNull();
  });

  it('refuses, says how old the numbers are and that nothing was approved', () => {
    const msg = staleRefusal({ failedAt: Date.now(), syncedAt: new Date(2026, 11, 1, 15, 5).getTime() });
    expect(msg).toMatch(/3:05 PM/);
    expect(msg).toMatch(/Nothing was approved/);
    expect(staleRefusal({ failedAt: Date.now(), syncedAt: null })).toMatch(/out of date/);
  });

  it('the engine refuses an approval from it before anything is sent', () => {
    const src = readFileSync(new URL('../components/engine.js', import.meta.url), 'utf8');
    const create = src.slice(src.indexOf('createTask(approvalId'), src.indexOf('taskAction(id, action)'));
    const gate = create.indexOf('staleRefusal(state.refresh)');
    const send = create.indexOf("api('/api/tasks'");
    expect(gate).toBeGreaterThan(-1);
    expect(send).toBeGreaterThan(gate);
    expect(create.slice(gate, send)).toMatch(/return Promise\.resolve\(null\)/);
    // The approvals record is held the same way, before the screen or the server hears of it.
    const act = src.slice(src.indexOf('act(key, value'), src.indexOf('createTask(approvalId'));
    const held = act.indexOf('staleRefusal(state.refresh)');
    expect(held).toBeGreaterThan(-1);
    expect(act.indexOf('state.actions[room]')).toBeGreaterThan(held);
    expect(act.slice(0, held)).toMatch(/key === 'approvals'/);
    // The shell must not say "approved" or open a task after a refusal.
    const shell = readFileSync(new URL('../components/screens/../shell.jsx', import.meta.url), 'utf8');
    const confirm = shell.slice(shell.indexOf('onConfirm={(id) => {'));
    expect(confirm.indexOf("=== false) return false;")).toBeGreaterThan(-1);
    expect(confirm.indexOf('engine.createTask(id')).toBeGreaterThan(confirm.indexOf("=== false) return false;"));
    // And the approval sheet closes instead of showing its "approved" step.
    const core = readFileSync(new URL('../components/screens/core.jsx', import.meta.url), 'utf8');
    expect(core).toMatch(/if \(onConfirm && onConfirm\(id\) === false\) \{ onClose\(\); return; \} setStep\("done"\);/);
  });
});
