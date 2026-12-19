// Staff, drawn as the shell draws it, in each state (finish-staff, 2026-12-08): loading, the board, held when the
// refresh failed, the sim-user fixes (the register pattern opens here, the job in the chart's title, no jargon),
// and who may see it.
import { afterEach, describe, expect, it, vi } from 'vitest';

import { SEED } from '../lib/data/seed.js';
import { loadApp, reply, words } from './helpers/page-render.jsx';
import { ownDataset } from './helpers/own-rooms.js';

vi.mock('../lib/client/auth', () => ({ authClient: { signOut: async () => {} } }));
vi.mock('next/navigation', () => ({ usePathname: () => '/', useRouter: () => ({ push() {} }) }));
afterEach(() => vi.unstubAllGlobals());

const down = () => reply({ error: 'down' }, 503);

describe('Staff in each state', { timeout: 60_000 }, () => {
  it('loading is drawn as loading, never as an empty team', async () => {
    const app = await loadApp({ role: 'owner' });
    const loaded = app.engine.get();
    app.engine.server = () => ({ ...loaded, mode: 'pending' });
    const w = words(app.render('staff'));
    expect(w).toMatch(/Loading/);
    expect(w).not.toMatch(/Kayla|No one has enough shifts|Connect Toast/);
  });

  it('the board: one answer, the first thing to do, and the register pattern opens right here', async () => {
    const app = await loadApp({ role: 'owner' });
    const html = app.render('staff');
    const w = words(html);
    // Counts come from the sample's rows (they move when the sample is rescaled); the shape of the answer does not.
    expect(w).toMatch(/^\d+ stars?, \d+ to coach, 1 for a closer look\./);
    expect(w).toMatch(/Have a manager OK every (comp|discount|cancel after the kitchen starts an order) for four weeks/);
    // Sous's strip would send this to Giveaways; the page carries the place to do it (components/shell.jsx actHere).
    expect(html).toMatch(/data-agent-here="controls"[^>]*data-agent-label="See Kayla’s numbers"|data-agent-label="See Kayla’s numbers"[^>]*data-agent-here="controls"/);
    // The chart names the job in view, so switching it visibly changes the page.
    expect(w).toMatch(/Which servers sell the most per hour/);
    // Plain words: no claim jargon on the page.
    expect(w).not.toMatch(/\bobserved\b/i);
    expect(w).not.toMatch(/lunchs|fri–sat/);
  });

  it('held: when the refresh failed it says so, with the period the numbers are from, and adds nothing to Today', async () => {
    let up = true;
    const app = await loadApp({ role: 'owner', routes: { '/api/state': () => (up ? reply({ org: { id: 'group-a', name: 'Rosewood', sample: true }, viewer: { userId: 'u1', role: 'owner', name: 'Pat' }, base: SEED, inputs: {}, log: [], actions: {} }) : down()) } });
    up = false;
    await app.engine.hydrate();
    const html = app.render('staff');
    const w = words(html);
    expect(w).toMatch(/On hold\. .*the last refresh failed.*The numbers below are the last good ones: last 4 weeks/i);
    // The first action's button is held, not pressable.
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>Add the rule to Today<\/button>/);
  });

  it('a GM sees names; a floor manager and an accountant are refused the page', async () => {
    expect(words((await loadApp({ role: 'gm' })).render('staff'))).toMatch(/Kayla P\./);
    for (const role of ['floor', 'accountant']) {
      const w = words((await loadApp({ role })).render('staff'));
      expect(w, role).toMatch(/isn’t part of your role/);
      expect(w, role).not.toMatch(/Kayla/);
    }
  });

  it('a real group with no POS rows gets the honest start, never a sample figure', async () => {
    const own = ownDataset();
    const app = await loadApp({ role: 'owner', sample: false, routes: { '/api/state': () => reply({ org: { id: 'group-b', name: 'Own', sample: false }, viewer: { userId: 'u1', role: 'owner', name: 'Pat' }, base: own, inputs: {}, log: [], actions: {} }) } });
    const w = words(app.render('staff'));
    expect(w).toMatch(/Connect Toast, or add its exports/);
    expect(w).not.toMatch(/Kayla|Jess M\./);
  });
});
