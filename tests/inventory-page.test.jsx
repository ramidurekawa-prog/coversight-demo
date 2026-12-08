// Food & drink used drawn as the shell draws it (finish-inventory, 2026-12-08): each state, for a real group on
// its own typed counts as well as the sample, and what each role is offered. A real group's room is built on
// lib/data/empty.js with its counts typed in: no POS counts stock, so the typed lane is the one that carries it.
import { afterEach, describe, expect, it, vi } from 'vitest';

import { emptyRoom } from '../lib/data/empty.js';
import { SEED, buildSeed } from '../lib/data/seed.js';
import { loadApp, reply, words } from './helpers/page-render.jsx';
import { COUNTS, DAYS, MENU } from './helpers/own-rooms.js';

vi.mock('../lib/client/auth', () => ({ authClient: { signOut: async () => {} } }));
vi.mock('next/navigation', () => ({ usePathname: () => '/', useRouter: () => ({ push() {} }) }));
afterEach(() => { vi.unstubAllGlobals(); });

const TEQUILA = { item: 'Tequila', unit: 'oz', open: 100, received: 400, close: 50, unit_cost: 1.1, expected: 380, area: 'Bar' };
const entry = (rows) => ({ rows, n: rows.length, date: '2026-11-30', label: 'typed' });
const down = () => reply({ error: 'The server had a problem.' }, 500);

/** A real group: Oakland on its own data, with the given kinds typed in. */
function realState(role, kinds) {
  const base = buildSeed();
  base.rooms = { oakland: emptyRoom({ id: 'oakland', name: 'Harbor Grill', short: 'Harbor', seats: 90 }) };
  base.proof = [];
  const inputs = { oakland: Object.fromEntries(Object.entries(kinds).map(([k, rows]) => [k, entry(rows)])) };
  return { org: { id: 'group-r', name: 'Harbor', sample: false }, viewer: { userId: 'u1', role, name: 'Pat' }, base, inputs, log: [], actions: {}, room: 'oakland' };
}
const real = (role, kinds, routes = {}) => loadApp({ role, sample: false, routes: { '/api/state': () => reply(realState(role, kinds)), ...routes } });
const SAMPLE_WORDS = /Rosewood|Oakland|Salmon|Romaine|Bourbon|House red|prep pars/;
const BOTH = { days: DAYS, recipes: MENU, counts: [...COUNTS, TEQUILA] };

// The first render loads the whole app once; under a busy runner that can pass the 5 s default.
describe('Food & drink used on a real group’s own counts', { timeout: 30_000 }, () => {
  it('with no count: says what to add, never a sample figure, $0 or “all good”', async () => {
    const w = words((await real('owner', { days: DAYS })).render('inventory'));
    expect(w).toMatch(/No data for this yet/);
    expect(w).toMatch(/Add it on Data/);
    expect(w).not.toMatch(SAMPLE_WORDS);
    expect(w).not.toMatch(/\$0\b|All good|Nothing is going missing/);
  });

  it('with kitchen and bar counts: the owner approves the count; the allowance and proof line are the room’s own', async () => {
    const w = words((await real('owner', BOTH)).render('inventory'));
    expect(w).toMatch(/Approve the count/);
    expect(w).toMatch(/Kitchen Bar/); // both sides counted: the switch is offered
    expect(w).toMatch(/Allowance for counting \(5%\)/);
    expect(w).toMatch(/No test can prove a usage fix yet/);
    expect(w).not.toMatch(SAMPLE_WORDS);
  });

  it('with only a bar count: opens on the bar, not on “add an inventory count”', async () => {
    const w = words((await real('owner', { days: DAYS, counts: [TEQUILA] })).render('inventory'));
    expect(w).toMatch(/of drinks poured, not sold/);
    expect(w).toMatch(/Tequila/);
    expect(w).not.toMatch(/switch food & drink used on|No data for this yet/i);
  });

  it('an accountant reads it and is offered nothing to change', async () => {
    const w = words((await real('accountant', BOTH)).render('inventory'));
    expect(w).toMatch(/A manager enters counts and approves this/);
    expect(w).not.toMatch(/Approve the count|Enter a count|Log waste/);
  });

  it('a floor manager may act on the room', async () => {
    const w = words((await real('floor', BOTH)).render('inventory'));
    expect(w).toMatch(/Approve the count/);
  });
});

describe('Food & drink used when the refresh failed, and on the sample', { timeout: 30_000 }, () => {
  it('when the refresh failed: the call is on hold with why', async () => {
    let up = true;
    const app = await loadApp({ role: 'owner', routes: { '/api/state': () => (up ? reply({ org: { id: 'group-a', name: 'Rosewood', sample: true }, viewer: { userId: 'u1', role: 'owner', name: 'Pat' }, base: SEED, inputs: {}, log: [], actions: {} }) : down()) } });
    up = false;
    await app.engine.hydrate();
    expect(app.engine.get().refresh?.failedAt).toBeTruthy();
    const w = words(app.render('inventory'));
    expect(w).toMatch(/On hold\./);
    expect(w).toMatch(/last refresh failed/);
  });

  it('the sample keeps its story: salmon first, its running test, no “no test” line beside it', async () => {
    const w = words((await loadApp({ role: 'owner' })).render('inventory'));
    expect(w).toMatch(/Too much salmon fillet and romaine hearts used/);
    expect(w).toMatch(/Allowance for counting \(3%\)/);
    expect(w).toMatch(/Being tested/);
    expect(w).not.toMatch(/No test can prove/);
  });
});
