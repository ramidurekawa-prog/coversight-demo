// The engine and a stale save (founder, 2026-12-04: when two people save the same saved list at once, the later
// save is refused and the person reloads; never merged, never last save wins). engine.act / useSaved is the one
// path a screen saves a decision by:
//   - every save carries the version its value was read at (from /api/state, then from each save's own reply);
//   - a 409 puts the stored value on screen with its version and tells the person; nothing of theirs is merged in;
//   - one request per room and key at a time, so a tab is never refused by its own save;
//   - a reload while a change is waiting never hands that change a version the person did not see.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { SEED } from '../lib/data/seed.js';

vi.mock('../lib/client/auth', () => ({ authClient: { signOut: async () => {} } }));

const reply = (body, status = 200) => ({ ok: status < 400, status, json: async () => body });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const SAYS = 'Someone else changed this since you opened it, so your change was not saved. Reload to see their change, then make yours again.';
const stale = (key, id, value) => reply({ error: SAYS, code: 'conflict', reason: 'stale_version', key, current: { id, value } }, 409);

let engine, STALE_NOTICE, routes, sent, stateBody;
beforeEach(async () => {
  vi.resetModules();
  const store = new Map();
  const localStorage = { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, String(v)), removeItem: (k) => store.delete(k), key: (i) => [...store.keys()][i] ?? null, get length() { return store.size; } };
  vi.stubGlobal('window', { localStorage, location: { pathname: '/today/', search: '', assign: () => {} }, addEventListener: () => {} });
  vi.stubGlobal('document', { visibilityState: 'hidden' });
  vi.stubGlobal('setInterval', () => 1);
  sent = [];
  stateBody = { org: { id: 'g', name: 'G', sample: true }, viewer: { userId: 'u1', role: 'owner' }, base: SEED, inputs: {}, log: [], actions: { oakland: { plan: { hours: 1 } } }, versions: { oakland: { plan: 'v1' } } };
  routes = { '/api/state': () => reply(stateBody) };
  vi.stubGlobal('fetch', async (path, init) => {
    if (path === '/api/actions') sent.push(JSON.parse(init.body));
    return (routes[path] ?? (() => reply({ tasks: [], windows: [], items: [], unread: 0 })))(init);
  });
  ({ engine, STALE_NOTICE } = await import('../components/engine.js'));
  await engine.hydrate();
});
afterEach(() => vi.unstubAllGlobals());

describe('a decision saved from the screen', () => {
  it('carries the version it was read at, then the one its own save was given; null when nothing was stored', async () => {
    routes['/api/actions'] = () => reply({ id: 'v2', at: 'x', value: { hours: 2 } });
    engine.act('plan', { hours: 2 }, { room: 'oakland' });
    await wait(450);
    expect(sent[0]).toMatchObject({ roomId: 'oakland', key: 'plan', value: { hours: 2 }, expected: 'v1' });
    routes['/api/actions'] = () => reply({ id: 'v3', at: 'x', value: { hours: 3 } });
    engine.act('plan', { hours: 3 }, { room: 'oakland' });
    await wait(450);
    expect(sent[1].expected).toBe('v2');
    expect(engine.get().versions.oakland.plan).toBe('v3');
    // A key this tab read nothing for says so, and is not sent as "no version".
    routes['/api/actions'] = () => reply({ id: 'w1', at: 'x', value: 'yes' });
    engine.act('service', 'yes', { room: 'oakland' });
    await wait(450);
    expect(sent[2]).toMatchObject({ key: 'service', expected: null });
    expect('expected' in sent[2]).toBe(true);
    expect(engine.get().notice).toBe(null);
  });

  it('refused because someone else saved first: their value is shown with its version, the person is told, and the next save goes from there', async () => {
    routes['/api/actions'] = () => stale('plan', 'v9', { hours: 4 });
    engine.act('plan', { hours: 2 }, { room: 'oakland' });
    expect(engine.saved('plan', 'oakland')).toEqual({ hours: 2 });
    await wait(450);
    // Not the value that was sent, and not a mix of the two: what is stored.
    expect(engine.saved('plan', 'oakland')).toEqual({ hours: 4 });
    expect(engine.get().versions.oakland.plan).toBe('v9');
    expect(engine.get().notice).toBe(STALE_NOTICE);
    expect(STALE_NOTICE).toMatch(/Someone else changed this/);
    expect(STALE_NOTICE).toMatch(/not saved/);
    expect(engine.get().saving).toBe(false);
    engine.dismissNotice();
    routes['/api/actions'] = () => reply({ id: 'v10', at: 'x', value: { hours: 5 } });
    engine.act('plan', { hours: 5 }, { room: 'oakland' });
    await wait(450);
    expect(sent[1]).toMatchObject({ value: { hours: 5 }, expected: 'v9' });
    expect(engine.saved('plan', 'oakland')).toEqual({ hours: 5 });
    expect(engine.get().notice).toBe(null);
  });

  it('a save the screen made by itself (quiet) takes the stored value without a message', async () => {
    routes['/api/actions'] = () => stale('staffing.seen', 's2', { 'staff:2026-12-05:dinner': { title: 'Add a server', version: '1', at: '2026-12-05T10:00:00.000Z' } });
    engine.act('staffing.seen', {}, { room: 'oakland', quiet: true });
    await wait(450);
    expect(Object.keys(engine.saved('staffing.seen', 'oakland'))).toEqual(['staff:2026-12-05:dinner']);
    expect(engine.get().versions.oakland['staffing.seen']).toBe('s2');
    expect(engine.get().notice).toBe(null);
  });

  it('one request at a time per key: a change made while a save is on its way waits, and goes from that save’s version', async () => {
    let release;
    routes['/api/actions'] = () => new Promise((r) => { release = () => r(reply({ id: 'v2', at: 'x', value: { hours: 2 } })); });
    engine.act('plan', { hours: 2 }, { room: 'oakland' });
    await wait(400);
    expect(sent).toHaveLength(1);
    engine.act('plan', { hours: 3 }, { room: 'oakland' });
    await wait(450);
    // The debounce has run out and the first save has not answered: nothing more is sent yet.
    expect(sent).toHaveLength(1);
    routes['/api/actions'] = () => reply({ id: 'v3', at: 'x', value: { hours: 3 } });
    release();
    await wait(30);
    expect(sent).toHaveLength(2);
    expect(sent[1]).toMatchObject({ value: { hours: 3 }, expected: 'v2' });
    expect(engine.saved('plan', 'oakland')).toEqual({ hours: 3 });
    expect(engine.get().versions.oakland.plan).toBe('v3');
    expect(engine.get().notice).toBe(null);
  });

  it('a reload while a change is waiting keeps the change on screen with the version it was made from, so a colleague’s save in between is not written over', async () => {
    engine.act('plan', { hours: 2 }, { room: 'oakland' });
    // The page reloads its data before the change is sent; a colleague saved in between.
    stateBody = { ...stateBody, actions: { oakland: { plan: { hours: 7 } } }, versions: { oakland: { plan: 'v5' } } };
    await engine.hydrate();
    expect(engine.saved('plan', 'oakland')).toEqual({ hours: 2 });
    routes['/api/actions'] = () => stale('plan', 'v5', { hours: 7 });
    await wait(450);
    expect(sent[0]).toMatchObject({ value: { hours: 2 }, expected: 'v1' });
    expect(engine.saved('plan', 'oakland')).toEqual({ hours: 7 });
    expect(engine.get().notice).toBe(STALE_NOTICE);
  });

  it('any other refusal rolls back to the last saved value and says why, as before', async () => {
    routes['/api/actions'] = () => reply({ error: 'That room is not one of yours.' }, 403);
    engine.act('plan', { hours: 2 }, { room: 'oakland' });
    await wait(450);
    expect(engine.saved('plan', 'oakland')).toEqual({ hours: 1 });
    expect(engine.get().versions.oakland.plan).toBe('v1');
    expect(engine.get().notice).toBe('Not saved: That room is not one of yours.');
  });

  it('a server that hands out no versions is sent none', async () => {
    const { versions: _none, ...old } = stateBody;
    stateBody = old;
    await engine.hydrate();
    routes['/api/actions'] = () => reply({ id: 'v2', at: 'x', value: { hours: 2 } });
    engine.act('plan', { hours: 2 }, { room: 'oakland' });
    await wait(450);
    expect('expected' in sent[0]).toBe(false);
  });
});
