// Connections (components/screens/pages/sources.jsx): what the page says in each state, rendered as the shell renders
// it, on the sample and on a real group's room built on its own data (lib/data/empty.js).
import { afterEach, describe, expect, it, vi } from 'vitest';

import { emptyRoom } from '../lib/data/empty.js';
import { sourcesState } from '../lib/data/page/inputs.js';
import { buildSeed } from '../lib/data/seed.js';
import { DAYS, entry } from './helpers/own-rooms.js';
import { loadApp, reply, words } from './helpers/page-render.jsx';

vi.mock('../lib/client/auth', () => ({ authClient: { signOut: async () => {} } }));
vi.mock('next/navigation', () => ({ usePathname: () => '/', useRouter: () => ({ push() {} }) }));
afterEach(() => vi.unstubAllGlobals());

/** A real group whose Oakland room is built on its own data, with the given inputs. */
function realGroup(inputs = {}) {
  const base = buildSeed();
  base.rooms.oakland = emptyRoom({ id: 'oakland', name: 'Harbor Grill', short: 'Harbor', seats: 90 });
  base.proof = [];
  return () => reply({ org: { id: 'group-b', name: 'Harbor', sample: false }, viewer: { userId: 'u1', role: 'owner', name: 'Pat' }, base, inputs: { oakland: inputs }, log: [], actions: {} });
}

describe('sourcesState: never "up to date" when nothing is coming in', () => {
  const h = (o) => ({ total: 10, healthy: 0, stale: 0, partial: 0, off: 0, ...o });
  it('a room with every feed off and no typed day has nothing coming in', () => {
    expect(sourcesState({ health: h({ off: 10 }), ownBase: true })).toMatchObject({ state: 'nothing', q: 'Nothing is coming in yet.' });
  });
  it('typed days with no feed say so, with the count', () => {
    expect(sourcesState({ health: h({ off: 10 }), typedDays: 14 }).q).toBe('Your days are typed in by hand: 14 so far.');
  });
  it('a stale feed names the money on hold; a failed check comes first', () => {
    expect(sourcesState({ health: h({ healthy: 8, stale: 1, off: 1 }), total: 420 }).q).toMatch(/^1 feed is out of date\. \$420 a week is on hold\.$/);
    expect(sourcesState({ health: h({ healthy: 9, stale: 1 }), refreshFailed: true }).state).toBe('failed');
  });
  it('only every feed healthy is "up to date"; feeds off are counted apart', () => {
    expect(sourcesState({ health: h({ healthy: 10 }) }).state).toBe('fine');
    const p = sourcesState({ health: h({ healthy: 7, partial: 1, off: 2 }) });
    expect(p.state).toBe('partial');
    expect(p.q).toBe('8 of 10 feeds are bringing in data, none out of date.');
    expect(p.sub).toMatch(/1 only partly and 2 not connected/);
  });
});

describe('Connections, drawn', () => {
  it('the sample: the stale feeds and the money they hold, never every feed up to date', async () => {
    const app = await loadApp({ role: 'owner' });
    const w = words(app.render('sources'));
    expect(w).toMatch(/2 feeds are out of date\. \$[\d,]+ a week is on hold\./);
    expect(w).not.toMatch(/Every feed is up to date/);
    expect(w).toMatch(/Waste log/);
    // What a simulated owner tripped on (2026-12-08): a typed-in time guess, a bookkeeping word, the page name said twice.
    expect(w).not.toMatch(/about \d+ minutes|Ledger|Sources · /);
  });

  it('Add today says its name once, says what the sample button does, and leads with one line', async () => {
    const app = await loadApp({ role: 'owner' });
    const w = words(app.render('inputs'));
    expect(w).toMatch(/About the sample/);
    expect(w).not.toMatch(/Add & Manage Data · |Add it any way that’s easy/);
  });

  it('a real group with nothing yet: the empty state and one way in, no feed list and no sample line', async () => {
    const app = await loadApp({ role: 'owner', sample: false, routes: { '/api/state': realGroup() } });
    const w = words(app.render('sources'));
    expect(w).toMatch(/Nothing is coming in yet/);
    expect(w).toMatch(/No feed is connected for this restaurant/);
    expect(w).toMatch(/Add today’s numbers/);
    expect(w).not.toMatch(/Weekly value at risk|on sample data|You can trust these numbers/);
  });

  it('a real group with two weeks typed in: says the days are typed, not that feeds are fine', async () => {
    const app = await loadApp({ role: 'owner', sample: false, routes: { '/api/state': realGroup({ days: entry(DAYS) }) } });
    const w = words(app.render('sources'));
    expect(w).toMatch(/Your days are typed in by hand: 14 so far/);
    expect(w).not.toMatch(/You can trust these numbers|on sample data|Weekly value at risk|\$0/);
  });

  it('a stale feed: on hold until it updates, with what waits on it', async () => {
    const base = buildSeed();
    base.rooms.oakland.feeds = { ...base.rooms.oakland.feeds, Invoices: ['stale', '9 days ago', 0, 'No invoice since the 3rd.'] };
    const app = await loadApp({ role: 'owner', routes: { '/api/state': () => reply({ org: { id: 'group-a', name: 'Rosewood', sample: true }, viewer: { userId: 'u1', role: 'owner', name: 'Pat' }, base, inputs: {}, log: [], actions: {} }) } });
    const w = words(app.render('sources'));
    expect(w).toMatch(/3 feeds are out of date/);
    expect(w).toMatch(/On hold until it updates: Supplier price and food-used moves/);
  });
});

describe('a real room with Toast exports', () => {
  it('lists its feeds, and shows no money at risk it never measured', async () => {
    const { toastSummary } = await import('./helpers/own-rooms.js');
    const s = toastSummary();
    const { unknown, ...summary } = s;
    const app = await loadApp({ role: 'owner', sample: false, routes: { '/api/state': realGroup({ toast: entry([summary]) }) } });
    const w = words(app.render('sources'));
    expect(w).toMatch(/Toast/);
    expect(w).toMatch(/Need updating/);
    expect(w).not.toMatch(/Weekly value at risk|Fixes that clear it|on sample data/);
  });
});
