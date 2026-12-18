// Giveaways (page id `controls`, components/screens/pages/controls.jsx) drawn in each state: the sample, a role that
// sees no names, the register feed gone stale, a real group's own team, a real group with nothing yet.
import { afterEach, describe, expect, it, vi } from 'vitest';

import { applyInputs } from '../lib/data/apply.js';
import { emptyRoom } from '../lib/data/empty.js';
import { deriveRoom } from '../lib/data/model.js';
import { reducePeople } from '../lib/data/people.js';
import { buildSeed } from '../lib/data/seed.js';
import { DAYS, TEAM, entry } from './helpers/own-rooms.js';
import { loadApp, reply, stateFor, words } from './helpers/page-render.jsx';

vi.mock('../lib/client/auth', () => ({ authClient: { signOut: async () => {} } }));
vi.mock('next/navigation', () => ({ usePathname: () => '/', useRouter: () => ({ push() {} }) }));
afterEach(() => vi.unstubAllGlobals());

const POS_WORDS = /\bvoids?\b|\bcomps?\b|exceptions?\b|post-send/i;

describe('the page, drawn', { timeout: 60_000 }, () => {
  it('sample, owner: the call, its estimated range, names, plain words', async () => {
    const app = await loadApp({ role: 'owner' });
    const html = app.render('controls');
    const w = words(html);
    expect(html).not.toMatch(/data-crashed=/);
    expect(w).toContain('Ask for a manager code to cancel a cooked order');
    expect(w).toMatch(/Could add about \$\d+ a week \(\$\d+ to \$\d+\)/);
    expect(w).toContain('Estimated');
    expect(w).toContain('Kayla P.');
    expect(w).not.toMatch(/Infinity|NaN|undefined/);
    expect(w).not.toMatch(POS_WORDS);
  });

  it('floor role: this location’s totals, no person’s name or numbers', async () => {
    /* The server sends a floor manager the group with every person's rows taken out (lib/data/people.js). */
    const { base } = reducePeople(buildSeed(), {}, { schedule: true });
    const app = await loadApp({ role: 'floor', routes: { '/api/state': () => reply({ ...stateFor('floor'), base }) } });
    const w = words(app.render('controls', { demoRole: 'floor' }));
    expect(w).toMatch(/One person is past their limit|\d people are past their limit/);
    expect(w).not.toContain('Kayla P.');
    expect(w).toContain('What this location gives away');
  });

  it('the register feed gone stale: the call is on hold and its button is off', async () => {
    const base = buildSeed();
    base.rooms.oakland.feeds = { ...base.rooms.oakland.feeds, Toast: ['stale', '3 days ago', 0, 'No data since Friday.'] };
    const app = await loadApp({ role: 'owner', routes: { '/api/state': () => reply({ ...stateFor('owner'), base }) } });
    const html = app.render('controls');
    expect(words(html)).toContain('On hold.');
    expect(words(html)).toContain('Needs current Toast (last 3 days ago)');
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>Review the rule<\/button>/);
  });

  it('the register feed gone stale with nobody over: no all-clear on old numbers', async () => {
    const base = buildSeed();
    base.rooms.berkeley.feeds = { ...base.rooms.berkeley.feeds, Toast: ['stale', '3 days ago', 0, 'No data since Friday.'] };
    const app = await loadApp({ role: 'owner', routes: { '/api/state': () => reply({ ...stateFor('owner'), base }) } });
    /* The sample's Berkeley has nobody over their limit. */
    expect(deriveRoom(applyInputs(buildSeed(), {}), 'berkeley').staff.signalCount).toBe(0);
    app.engine.setRoom('berkeley');
    const w = words(app.render('controls'));
    expect(w).not.toContain('Everyone is inside their limit');
    expect(w).toContain('On hold.');
  });

  it('a real group with its own team typed in: their people only', async () => {
    const base = buildSeed();
    base.rooms = { oakland: emptyRoom({ id: 'oakland', name: 'Harbor Grill', short: 'Harbor', seats: 90 }) };
    base.proof = [];
    const inputs = { oakland: { exceptions: entry(TEAM), days: entry(DAYS) } };
    const app = await loadApp({ role: 'owner', sample: false, routes: { '/api/state': () => reply({ ...stateFor('owner', { sample: false }), base, inputs }) } });
    const html = app.render('controls');
    const w = words(html);
    expect(html).not.toMatch(/data-crashed=/);
    expect(w).toContain('Ana');
    expect(w).not.toContain('Kayla P.');
    expect(w).not.toContain('Walnut Creek');
    expect(w).not.toMatch(/Infinity|NaN|undefined/);
  });

  it('a real group with nothing yet: the honest empty state, never a sample figure or an all-clear', async () => {
    const base = buildSeed();
    base.rooms = { oakland: emptyRoom({ id: 'oakland', name: 'Harbor Grill', short: 'Harbor', seats: 90 }) };
    base.proof = [];
    const app = await loadApp({ role: 'owner', sample: false, routes: { '/api/state': () => reply({ ...stateFor('owner', { sample: false }), base, inputs: {} }) } });
    const html = app.render('controls');
    const w = words(html);
    expect(html).not.toMatch(/data-crashed=/);
    expect(w).not.toContain('Everyone is inside their limit');
    expect(w).not.toContain('Kayla P.');
    expect(w).not.toMatch(/\$\d/);
  });
});
