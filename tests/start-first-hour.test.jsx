// Getting started's first hour (components/screens/pages/start.jsx): each step read from what happened, and the
// number check (lib/data/tieout.js) offered on the room's own newest week, never on the sample.
import { afterEach, describe, expect, it, vi } from 'vitest';

import { loadApp, reply, stateFor, words } from './helpers/page-render.jsx';
import { DAYS, ownDataset } from './helpers/own-rooms.js';

vi.mock('../lib/client/auth', () => ({ authClient: { signOut: async () => {} } }));
vi.mock('next/navigation', () => ({ usePathname: () => '/', useRouter: () => ({ push() {} }) }));
afterEach(() => vi.unstubAllGlobals());

const own = (actions = {}) => ({ '/api/state': () => reply({ ...stateFor('owner', { sample: false }), base: ownDataset({ days: DAYS }), actions }) });

describe('the first hour', { timeout: 60_000 }, () => {
  it('opens on checking the numbers once the sales are in, on the room’s own week', async () => {
    const app = await loadApp({ role: 'owner', sample: false, routes: own() });
    const w = words(app.render('start'));
    expect(w).toMatch(/Your first hour: \d+ minutes left/);
    expect(w).toMatch(/2\. Check the numbers match your POS/);
    expect(w).toMatch(/Open your POS’s report for Mon, Nov 23 to Sun, Nov 29/);
    expect(w).toMatch(/\$8,400/);
  });

  it('a check that matched on this week is done; one from an older week asks again', async () => {
    const at = '2026-12-01T10:00:00Z';
    const done = await loadApp({ role: 'owner', sample: false, routes: own({ oakland: { 'start.check': { week: '2026-11-23', entered: { net: 8400 }, state: 'match', at } } }) });
    expect(words(done.render('start'))).not.toMatch(/Open your POS’s report/);
    const old = await loadApp({ role: 'owner', sample: false, routes: own({ oakland: { 'start.check': { week: '2026-11-16', entered: { net: 7000 }, state: 'match', at } } }) });
    expect(words(old.render('start'))).toMatch(/Open your POS’s report for Mon, Nov 23/);
  });

  it('a room with no sales yet starts at bringing them in, and the check waits', async () => {
    const app = await loadApp({ role: 'owner', sample: false });
    const w = words(app.render('start'));
    expect(w).toMatch(/1\. Bring in .*’s data/);
    // Every file at once, right here, and the whole first hour fits in half an hour.
    expect(w).toMatch(/Drop all your files here/);
    expect(Number(w.match(/Your first hour: (\d+) minutes left/)[1])).toBeLessThanOrEqual(30);
    expect(w).toMatch(/Connect Toast/);
    expect(w).not.toMatch(/Open your POS’s report/);
  });

  it('a GM is not offered Toast’s connection, only the upload', async () => {
    const app = await loadApp({ role: 'gm', sample: false });
    const html = app.render('start');
    expect(html).not.toMatch(/>Connect Toast</);
    expect(words(html)).toMatch(/Drop all your files here/);
    expect(words(html)).toMatch(/type in a week/);
  });
});

describe('the first hour on Today', { timeout: 60_000 }, () => {
  it('a new group sees the checklist on Today, with the same steps and count as Getting started', async () => {
    const app = await loadApp({ role: 'owner', sample: false, routes: own() });
    const today = words(app.render('today'));
    const start = words(app.render('start'));
    expect(today).toMatch(/Getting started: \d+ minutes left/);
    expect(today).toMatch(/2\. Check the numbers match your POS/);
    const count = (w) => w.match(/(\d) of 6 done/)?.[1];
    expect(count(today)).toBe(count(start));
    expect(today).toMatch(/see your first six weeks/);
  });

  it('the sample group sees no checklist', async () => {
    const sample = await loadApp({ role: 'owner', sample: true });
    expect(words(sample.render('today'))).not.toMatch(/Getting started:/);
  });
});
