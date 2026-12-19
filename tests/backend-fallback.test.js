// The browser-only demo is for a host with no backend. A backend that is there
// and failing must never be answered with the sample (finding F15).
import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import { GROUP_HEADER, HELD_WHEN_STALE, heldWhenStale, lateResponse, noBackend, staleRefusal } from '../lib/client/backend.js';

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
    // (2026-12-03: the call gained a second argument, `bind: false`; the 20 s limit is unchanged.)
    expect(src).toMatch(/api\('\/api\/state', \{ signal: AbortSignal\.timeout\(20_000\) \}, \{ bind: false \}\)/);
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
    const held = act.indexOf('staleRefusal(state.refresh, held)');
    expect(held).toBeGreaterThan(-1);
    expect(act.indexOf('state.actions[room]')).toBeGreaterThan(held);
    // (2026-12-03, B3.5c: the gate was `key === 'approvals'`; it now covers every held key, approvals among them.)
    expect(act.slice(0, held)).toMatch(/const held = heldWhenStale\(key\);\s+if \(held && state\.mode === 'server'\)/);
    expect(act.slice(held, act.indexOf('state.actions[room]'))).toMatch(/return false;/);
    expect(heldWhenStale('approvals')).toBe('approve');
    // The shell must not say "approved" after a refusal. Changed on purpose (B4.3b3e, 2026-12-19): it asks for the task
    // first (createTask holds a stale screen, above) and records "approved" only when a task came back.
    const shell = readFileSync(new URL('../components/screens/../shell.jsx', import.meta.url), 'utf8');
    const confirm = shell.slice(shell.indexOf('onConfirm={async (id) => {'));
    const asked = confirm.indexOf('await engine.createTask(id');
    expect(asked).toBeGreaterThan(-1);
    expect(confirm.indexOf('if (!task) return refusal || false;')).toBeGreaterThan(asked);
    expect(confirm.indexOf("engine.act('approvals'")).toBeGreaterThan(confirm.indexOf('if (!task) return refusal || false;'));
    // And the approval sheet shows its "approved" step only when the server made the task: a refusal stays in the sheet.
    const core = readFileSync(new URL('../components/screens/core.jsx', import.meta.url), 'utf8');
    expect(core).toMatch(/if \(r === false\) \{ onClose\(\); return; \}\s+if \(typeof r === "string"\) \{ setRefused\(r\); return; \}\s+setStep\("done"\);/);
  });
});

describe('decisions held while the last refresh failed (B3.5c)', () => {
  const actions = readFileSync(new URL('../server/actions.ts', import.meta.url), 'utf8');
  const engineSrc = readFileSync(new URL('../components/engine.js', import.meta.url), 'utf8');

  it('holds approvals and rule changes, and words each refusal for what was tried', () => {
    expect(Object.keys(HELD_WHEN_STALE).sort()).toEqual(['approvals', 'autonomy', 'billing', 'brain.switchback', 'fences', 'kitchen.trials', 'labour.moves', 'labour.roster', 'meeting', 'menu.deals', 'menu.rollout', 'plan', 'pricing', 'receiving.credits', 'staffing.adjust']);
    const refresh = { failedAt: Date.now(), syncedAt: null };
    for (const key of ['approvals', 'billing']) expect(staleRefusal(refresh, heldWhenStale(key)), key).toMatch(/Nothing was approved/);
    for (const key of ['autonomy', 'pricing', 'fences']) expect(staleRefusal(refresh, heldWhenStale(key)), key).toMatch(/Nothing was saved/);
    expect(staleRefusal(refresh, 'test')).toMatch(/No test was started/);
    expect(staleRefusal({ failedAt: null, syncedAt: Date.now() }, 'save')).toBeNull();
  });

  it('does not hold notes, layouts or typed entries: an outage must not lose typing', () => {
    for (const key of ['sous.notes', 'today.layout', 'trends.notes', 'labour.entries', 'forecast.signals', 'queue', 'toString', 'constructor', '']) expect(heldWhenStale(key), key).toBeNull();
  });

  it('every held key is a real saved-decision key on the server', () => {
    for (const key of Object.keys(HELD_WHEN_STALE)) expect(actions, key).toMatch(new RegExp(`\\n  '?${key.replace('.', '\\.')}'?: \\{`));
  });

  it('a test is not started from an old screen: the gate comes before the request', () => {
    const start = engineSrc.slice(engineSrc.indexOf('startWindow(lever'), engineSrc.indexOf('stopWindow(id)'));
    const gate = start.indexOf("staleRefusal(state.refresh, 'test')");
    const send = start.indexOf("api('/api/windows'");
    expect(gate).toBeGreaterThan(-1);
    expect(send).toBeGreaterThan(gate);
    expect(start.slice(gate, send)).toMatch(/return Promise\.resolve\(\{ ok: false, error: stale \}\)/);
  });
});

describe('a reply that arrives after the tab moved to another group (B1.8b)', () => {
  it('is late only when the tab knew its group then and shows a different one now', () => {
    expect(lateResponse('a', 'b')).toBe(true);
    expect(lateResponse('a', 'a')).toBe(false);
    expect(lateResponse(null, 'b')).toBe(false);
    expect(lateResponse('a', null)).toBe(false);
    expect(lateResponse(undefined, undefined)).toBe(false);
    expect(GROUP_HEADER).toBe('x-cv-group');
  });

  const src = readFileSync(new URL('../components/engine.js', import.meta.url), 'utf8');
  const api = src.slice(src.indexOf('async function api('), src.indexOf('function savedRoom()'));
  const hydrate = src.slice(src.indexOf('async hydrate()'), src.indexOf('dismissNotice()'));

  it('every engine request names the group the tab is showing; the load itself and the browser-only demo do not', () => {
    expect(api).toMatch(/async function api\(path, init, \{ bind = true \} = \{\}\)/);
    expect(api).toMatch(/const sentFor = bind && state\.mode === 'server' \? state\.org\?\.id \?\? null : null;/);
    expect(api).toMatch(/\.\.\.\(sentFor \? \{ \[GROUP_HEADER\]: sentFor \} : \{\}\)/);
    // Only the load opts out.
    expect([...src.matchAll(/\{ bind: false \}\)/g)]).toHaveLength(1);
    expect(hydrate).toMatch(/api\('\/api\/state', [^\n]+\{ bind: false \}\)/);
  });

  it('a late reply is dropped before it can be applied or rolled back, and a refusal reloads', () => {
    const late = api.indexOf('if (lateResponse(sentFor, state.org?.id)) return never();');
    expect(late).toBeGreaterThan(api.indexOf('await res.json()'));
    expect(api.indexOf('if (!res.ok)')).toBeGreaterThan(late);
    // Changed on purpose (review finding G): the reload goes through groupSwitched() in lib/client/backend.js, which does not replace a navigation already under way.
    expect(api).toMatch(/body\.reason === 'group_switched'[^\n]+groupSwitched\(\); return never\(\);/);
    const backend = readFileSync(new URL('../lib/client/backend.js', import.meta.url), 'utf8');
    expect(backend.slice(backend.indexOf('export function groupSwitched()'))).toMatch(/if \(leaving \|\| changing > 0 \|\| typeof window === 'undefined'\) return false;\n  leaving = '\/';\n  window\.location\.assign\('\/'\);/);
    expect(src).toMatch(/const never = \(\) => new Promise\(\(\) => \{\}\);/);
  });

  it('a refresh that comes back as another group reloads before anything of it is read or stored', () => {
    const moved = hydrate.indexOf("if (state.mode === 'server' && state.org && body.org?.id !== state.org.id) { groupSwitched(); return; }");
    expect(moved).toBeGreaterThan(-1);
    expect(hydrate.indexOf('claimStorage(')).toBeGreaterThan(moved);
    expect(hydrate.indexOf("mode: 'server'")).toBeGreaterThan(moved);
  });

  it('a tab reloads when another tab moves the browser to another group or person', () => {
    expect(hydrate).toMatch(/window\.addEventListener\('storage', \(e\) => \{ if \(e\.key === OWNER_KEY && e\.newValue && state\.mode === 'server' && e\.newValue !== ownerOf\(state\.viewer, state\.org\)\) window\.location\.assign\('\/'\); \}\);/);
  });

  it('the server reads the same header name, and the switch route does not hold it against the tab', () => {
    const session = readFileSync(new URL('../server/session.ts', import.meta.url), 'utf8');
    expect(session).toMatch(/headers\.get\(GROUP_HEADER\)/);
    const sw = readFileSync(new URL('../app/api/orgs/switch/route.ts', import.meta.url), 'utf8');
    expect(sw).toMatch(/viewerFor\(anyGroup\(req\.headers\), db\)/);
  });
});
