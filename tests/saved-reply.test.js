// The engine and the reply to a save (fifth review of B1.7, finding A). The server settles the room's notebook
// before storing it (it keeps the notes held back from the saver's role and trims what was sent to the room left)
// and replies with the list as that role reads it. The screen shows that list, unless something newer was typed.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { SEED } from '../lib/data/seed.js';

vi.mock('../lib/client/auth', () => ({ authClient: { signOut: async () => {} } }));

const reply = (body, status = 200) => ({ ok: status < 400, status, json: async () => body });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const note = (id, text) => ({ id, text, at: '2026-12-04T10:00:00.000Z' });

let engine, routes;
beforeEach(async () => {
  vi.resetModules();
  const store = new Map();
  const localStorage = { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, String(v)), removeItem: (k) => store.delete(k), key: (i) => [...store.keys()][i] ?? null, get length() { return store.size; } };
  vi.stubGlobal('window', { localStorage, location: { pathname: '/today/', search: '', assign: () => {} }, addEventListener: () => {} });
  vi.stubGlobal('document', { visibilityState: 'hidden' });
  vi.stubGlobal('setInterval', () => 1);
  routes = { '/api/state': () => reply({ org: { id: 'g', name: 'G', sample: true }, viewer: { userId: 'u1', role: 'floor' }, base: SEED, inputs: {}, log: [], actions: {} }) };
  vi.stubGlobal('fetch', async (path, init) => (routes[path] ?? (() => reply({ tasks: [], windows: [], items: [], unread: 0 })))(init));
  ({ engine } = await import('../components/engine.js'));
  await engine.hydrate();
});
afterEach(() => vi.unstubAllGlobals());

describe('the reply to a saved notebook', () => {
  it('is shown when the server settled the list differently from what was sent', async () => {
    const sent = [note('n3', 'Third'), note('n2', 'Second'), note('n1', 'First')];
    // The server had room for two of them beside the notes it holds back from this role.
    routes['/api/actions'] = () => reply({ id: 1, at: 'x', value: sent.slice(0, 2) });
    engine.act('sous.notes', sent, { room: 'oakland' });
    expect(engine.saved('sous.notes', 'oakland')).toEqual(sent);
    await wait(450);
    expect(engine.saved('sous.notes', 'oakland')).toEqual(sent.slice(0, 2));
    expect(engine.get().saving).toBe(false);
  });

  it('is left alone when it is what was sent, and never replaces something typed since', async () => {
    const sent = [note('n1', 'First')];
    routes['/api/actions'] = () => reply({ id: 1, at: 'x', value: [note('n1', 'First')] });
    engine.act('sous.notes', sent, { room: 'oakland' });
    await wait(450);
    expect(engine.saved('sous.notes', 'oakland')).toBe(sent);
    // A slow reply, and a newer note typed before it lands: the newer list stays on screen.
    let release;
    routes['/api/actions'] = () => new Promise((r) => { release = () => r(reply({ id: 2, at: 'x', value: [] })); });
    engine.act('sous.notes', [note('n2', 'Second'), ...sent], { room: 'oakland' });
    await wait(400);
    const newer = [note('n3', 'Third'), note('n2', 'Second'), ...sent];
    engine.act('sous.notes', newer, { room: 'oakland' });
    release();
    await wait(20);
    expect(engine.saved('sous.notes', 'oakland')).toBe(newer);
  });

  it('any other key keeps what the screen sent', async () => {
    routes['/api/actions'] = () => reply({ id: 1, at: 'x', value: [{ id: 'kept' }] });
    const sent = [{ id: 'a' }, { id: 'kept' }];
    engine.act('sous.calls', sent, { room: 'oakland' });
    await wait(450);
    expect(engine.saved('sous.calls', 'oakland')).toBe(sent);
  });
});
