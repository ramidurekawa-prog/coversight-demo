// The engine against a stubbed server: which requests name the group a tab is
// showing, and what happens to a reply once the browser is in another group
// (release item B1.8b). The server half is in tests/team.test.ts.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { GROUP_HEADER } from '../lib/client/backend.js';
import { OWNER_KEY } from '../lib/client/tenant-storage.js';
import { SEED } from '../lib/data/seed.js';

// The engine imports the sign-in client only for signOut(); it needs a browser URL to load, and no test here signs out.
vi.mock('../lib/client/auth', () => ({ authClient: { signOut: async () => {} } }));

const reply = (body, status = 200) => ({ ok: status < 400, status, json: async () => body });
const stateOf = (orgId) => ({ org: { id: orgId, name: 'G', sample: true }, viewer: { userId: 'u1', role: 'owner' }, base: SEED, inputs: {}, log: [], actions: {} });
const settled = async (p) => Promise.race([p.then(() => 'resolved', () => 'rejected'), new Promise((r) => setTimeout(() => r('pending'), 30))]);

let engine, calls, routes, assigned, listeners;
beforeEach(async () => {
  vi.resetModules();
  calls = []; assigned = []; listeners = {};
  const store = new Map();
  const localStorage = { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, String(v)), removeItem: (k) => store.delete(k), key: (i) => [...store.keys()][i] ?? null, get length() { return store.size; } };
  vi.stubGlobal('window', { localStorage, location: { pathname: '/today/', search: '', assign: (to) => assigned.push(to) }, addEventListener: (name, f) => { listeners[name] = f; } });
  vi.stubGlobal('document', { visibilityState: 'hidden' });
  vi.stubGlobal('setInterval', () => 1);
  routes = { '/api/state': () => reply(stateOf('group-a')) };
  vi.stubGlobal('fetch', async (path, init) => {
    calls.push({ path, group: init.headers[GROUP_HEADER] ?? null });
    return (routes[path] ?? (() => reply({ tasks: [], windows: [], items: [], unread: 0 })))(init);
  });
  ({ engine } = await import('../components/engine.js'));
});
afterEach(() => vi.unstubAllGlobals());

describe('the group a tab says it is showing', () => {
  it('is not sent on the first load, then sent on everything after; a refresh never sends it', async () => {
    await engine.hydrate();
    expect(calls[0]).toEqual({ path: '/api/state', group: null });
    expect(engine.get().mode).toBe('server');
    const after = calls.slice(1);
    expect(after.length).toBeGreaterThan(0);
    for (const c of after) expect(c, c.path).toMatchObject({ group: 'group-a' });
    expect(assigned).toEqual([]);
    calls.length = 0;
    await engine.hydrate();
    expect(calls[0]).toEqual({ path: '/api/state', group: null });
    expect(assigned).toEqual([]);
  });

  it('is never sent by the browser-only demo', async () => {
    routes['/api/state'] = () => reply({}, 404);
    await engine.hydrate();
    expect(engine.get().mode).toBe('local');
    expect(calls.every((c) => c.group === null)).toBe(true);
    expect(assigned).toEqual([]);
  });

  it('a save refused because the browser moved group reloads, and neither saves nor rolls back on screen', async () => {
    await engine.hydrate();
    routes['/api/actions'] = () => reply({ error: 'This tab was showing another group. Nothing was saved. Reloading now.', code: 'conflict', reason: 'group_switched' }, 409);
    engine.act('fences', { x: 1 });
    await new Promise((r) => setTimeout(r, 450)); // the write is debounced
    expect(assigned).toEqual(['/']);
    // No "Not saved" roll-back and no "saved": the tab is on its way to a reload.
    expect(engine.get().notice).toBeNull();
    expect(engine.get().saving).toBe(true);
    expect(calls.find((c) => c.path === '/api/actions')).toMatchObject({ group: 'group-a' });
  });

  it('a refresh that comes back as another group reloads and keeps the old group off the new stamp', async () => {
    await engine.hydrate();
    const stamp = window.localStorage.getItem(OWNER_KEY);
    routes['/api/state'] = () => reply(stateOf('group-b'));
    await engine.hydrate();
    expect(assigned).toEqual(['/']);
    expect(engine.get().org.id).toBe('group-a');
    expect(window.localStorage.getItem(OWNER_KEY)).toBe(stamp);
  });

  it('a reply to a request sent for the old group never settles once the tab shows another', async () => {
    await engine.hydrate();
    let release;
    routes['/api/windows'] = () => new Promise((r) => { release = () => r(reply({ windows: [{ id: 'old-group-window' }] })); });
    const p = engine.refreshWindows();
    await new Promise((r) => setTimeout(r, 0));
    // The error screen's reset takes the tab back to "no group yet", and the next load lands in another group.
    routes['/api/state'] = () => reply(stateOf('group-b'));
    const before = routes['/api/windows'];
    engine.hardReset();
    routes['/api/windows'] = () => reply({ windows: [] });
    await new Promise((r) => setTimeout(r, 20));
    expect(engine.get().org.id).toBe('group-b');
    routes['/api/windows'] = before;
    release();
    expect(await settled(p)).toBe('pending');
    expect(engine.get().windows).toEqual([]);
  });

  it('another tab moving the browser to another group or person reloads this one; the same owner does not', async () => {
    await engine.hydrate();
    const mine = window.localStorage.getItem(OWNER_KEY);
    expect(mine).toBe('u1:group-a');
    listeners.storage({ key: OWNER_KEY, newValue: mine });
    listeners.storage({ key: 'theme', newValue: 'dark' });
    listeners.storage({ key: OWNER_KEY, newValue: null });
    expect(assigned).toEqual([]);
    listeners.storage({ key: OWNER_KEY, newValue: 'u1:group-b' });
    expect(assigned).toEqual(['/']);
  });
});

describe('a saved decision says whether it was recorded (review finding F)', () => {
  /* The setter a screen gets from useSaved, taken from one render. */
  async function setterFor(key, initial, opts) {
    const React = await import('react');
    const { renderToString } = await import('react-dom/server');
    const { useSaved } = await import('../components/engine.js');
    let set;
    renderToString(React.createElement(function Probe() { [, set] = useSaved(key, initial, opts); return null; }));
    return set;
  }

  it('answers true when it was shown and queued, and false when it was held on an old screen', async () => {
    await engine.hydrate();
    const setPkg = await setterFor('billing', { status: 'open' }, { group: true });
    const setNote = await setterFor('today.layout', null, { person: true });
    expect(setPkg({ status: 'approved' }, 'October approved')).toBe(true);
    expect(engine.saved('billing', '')).toEqual({ status: 'approved' });
    // The next refresh fails: an approval from this screen is not recorded, and the setter says so.
    routes['/api/state'] = () => reply({ error: 'down' }, 500);
    await engine.hydrate();
    expect(setPkg({ status: 'finalized' }, 'x')).toBe(false);
    expect(engine.saved('billing', '')).toEqual({ status: 'approved' });
    expect(engine.get().notice).toMatch(/Nothing was approved/);
    // An updater is held the same way, and a key that is not held (a layout) is still recorded.
    expect(setPkg((cur) => ({ ...cur, status: 'finalized' }))).toBe(false);
    expect(setNote({ order: ['a'] })).toBe(true);
    expect(engine.saved('today.layout', '@me')).toEqual({ order: ['a'] });
  });

  it('answers true in the browser-only demo, where nothing is held', async () => {
    routes['/api/state'] = () => reply({}, 404);
    await engine.hydrate();
    const set = await setterFor('fences', null);
    expect(set({ f: { maxPrice: 6 } })).toBe(true);
    expect(engine.saved('fences')).toEqual({ f: { maxPrice: 6 } });
  });
});
