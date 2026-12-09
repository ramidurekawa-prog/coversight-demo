// The states behind the page audit (2026-12-05), one workflow at a time: a list that is loading or failed never
// reads as empty or $0, each test outcome says what it is, a failed save says what failed and what still holds,
// numbers that couldn't refresh hold the decisions that rest on them, and a role is refused a page it may not open.
// Pages are rendered the way the shell renders them, against a stubbed server (tests/helpers/page-render.jsx).
import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { SEED } from '../lib/data/seed.js';
import { deriveGroup } from '../lib/data/model.js';
import { hang, loadApp, reply, settle, words } from './helpers/page-render.jsx';

vi.mock('../lib/client/auth', () => ({ authClient: { signOut: async () => {} } }));
vi.mock('next/navigation', () => ({ usePathname: () => '/', useRouter: () => ({ push() {} }) }));
afterEach(() => vi.unstubAllGlobals());

const down = () => reply({ error: 'The server had a problem.' }, 500);
const ID = (n) => `00000000-0000-4000-8000-00000000000${n}`;
const win = (n, status, extra = {}) => ({
  id: ID(n), roomId: 'oakland', lever: 'labour', title: `Test ${n}`, metric: 'labour_pct', direction: 'down', status, day: 28,
  baseline: 31.2, startedAt: '2026-09-01', checkpoints: [{ day: 7, observed: 30.1 }, { day: 14, observed: 29.8 }, { day: 21, observed: 29.5 }, { day: 28, observed: 29.4 }],
  lowCents: status === 'verified' ? 12_000 : 0, pointCents: 18_000, bookedCents: status === 'verified' ? 12_000 : 0, updatedAt: '2026-10-20T12:00:00Z', ...extra,
});

describe('a list that is loading or failed never reads as empty or $0', () => {
  it('the ledger waits for the verified tests, and says so when they fail, before showing any total', async () => {
    let app = await loadApp({ role: 'owner', sample: false, routes: { '/api/windows': hang } });
    let w = words(app.render('ledger'));
    expect(w).toMatch(/Loading the verified tests behind the ledger/);
    expect(w).not.toMatch(/\$0\.00/);

    app = await loadApp({ role: 'owner', sample: false, routes: { '/api/windows': down } });
    w = words(app.render('ledger'));
    expect(w).toMatch(/Couldn’t load the verified tests behind the ledger/);
    expect(w).toMatch(/Try again/);
    expect(w).not.toMatch(/\$0\.00/);
  });

  it('Proof says its results didn’t load instead of “no results yet”', async () => {
    const app = await loadApp({ role: 'owner', sample: false, routes: { '/api/windows': down } });
    const w = words(app.render('proof'));
    expect(w).toMatch(/Couldn’t load your results/);
    expect(w).not.toMatch(/No verified results yet/);
  });

  it('Getting started marks a step it couldn’t check as not checked, never as not done', async () => {
    const app = await loadApp({ role: 'owner', sample: false, routes: { '/api/windows': down } });
    const w = words(app.render('start'));
    expect(w).toMatch(/Couldn’t load your tests/);
    expect(w).toMatch(/Couldn’t check/);
    // Team and email reads are still out on the first paint.
    expect(w).toMatch(/Checking…/);
  });

  it('Today’s to-do says it is loading, never “caught up”, until its list arrives', async () => {
    const app = await loadApp({ role: 'owner', routes: { '/api/queue': hang, '/api/tasks': down } });
    const w = words(app.render('today'));
    expect(w).not.toMatch(/caught up|Nothing needs you/i);
    expect(w).toMatch(/Loading your to-do/);
  });

  it('a group whose room fails to compute names it and leaves it out, never as zero', () => {
    const ds = { ...SEED, rooms: { ...SEED.rooms } };
    const broken = { ...SEED.rooms.berkeley };
    Object.defineProperty(broken, 'menu', { get() { throw new Error('menu unreadable'); }, enumerable: true });
    ds.rooms.berkeley = broken;
    const g = deriveGroup(ds);
    expect(g.failed.map((f) => f.id)).toEqual(['berkeley']);
    expect(g.rooms.map((r) => r.id)).not.toContain('berkeley');
  });
});

describe('each test outcome says what it is', () => {
  const ws = [win(1, 'running', { day: 12, checkpoints: [{ day: 7, observed: 30.1 }] }), win(2, 'verified'), win(3, 'rejected'), win(4, 'waiting'), win(5, 'reversed'), win(6, 'stopped')];
  const said = { 1: /Testing/, 2: /Verified/, 3: /Inconclusive: the change wasn’t proven/, 4: /Waiting for a new week of data/, 5: /Reversed after it verified/, 6: /Stopped before it finished/ };
  it('in its packet, in words beside each gate', async () => {
    const app = await loadApp({ role: 'owner', sample: false, routes: { '/api/windows': () => reply({ windows: ws }) } });
    for (const w of ws) {
      const text = words(app.render('packet', { id: w.id }));
      expect(text, w.status).toMatch(said[Number(w.id.slice(-1))]);
      expect(text, w.status).toMatch(/Passed|Failed|Not yet/);
    }
    expect(words(app.render('packet', { id: ID(2) }))).toMatch(/Booked at the lower bound only .*\$120\.00\/wk/);
  });

  it('a packet that isn’t in the list is loading, failed, or not found, never another packet', async () => {
    let app = await loadApp({ role: 'owner', sample: false, routes: { '/api/windows': hang } });
    expect(words(app.render('packet', { id: ID(9) }))).toMatch(/Loading the packet/);
    app = await loadApp({ role: 'owner', sample: false, routes: { '/api/windows': down } });
    expect(words(app.render('packet', { id: ID(9) }))).toMatch(/Couldn’t load the packet/);
    app = await loadApp({ role: 'owner', sample: false, routes: { '/api/windows': () => reply({ windows: ws }) } });
    expect(words(app.render('packet', { id: ID(9) }))).toMatch(/couldn’t find that verification packet/);
  });

  it('Test windows holds a new test while the list of running tests is unknown', async () => {
    const app = await loadApp({ role: 'owner', sample: false, routes: { '/api/windows': down } });
    const w = words(app.render('windows'));
    expect(w).toMatch(/Couldn’t load/);
  });
});

describe('a failed save says what failed and what still holds', () => {
  it('limits: the version in effect stays, and Try again sends the same change', async () => {
    let fail = true;
    const app = await loadApp({ role: 'owner', routes: { '/api/actions': () => (fail ? down() : reply({ ok: true })) } });
    const before = app.engine.get().actions[app.engine.get().room]?.fences;
    app.engine.act('fences', { version: 4, f: { minDinner: 5 }, al: {} }, { summary: 'Fences saved as version 4' });
    expect(words(app.render('fences'))).toMatch(/Saving…/);
    await settle(400);
    const w = words(app.render('fences'));
    expect(w).toMatch(/Couldn’t save your limits/);
    // Changed on purpose (finish-team, 2026-12-08): a room that never saved limits works to the starting ones, and says so instead of a typed "Version 3".
    expect(w).toMatch(/The starting limits are still in effect/);
    expect(app.engine.get().actions[app.engine.get().room]?.fences).toEqual(before);
    fail = false;
    const posts = app.calls.filter((c) => c.path === '/api/actions').length;
    app.engine.retrySave(`${app.engine.get().room}/fences`);
    await settle(400);
    expect(app.calls.filter((c) => c.path === '/api/actions')).toHaveLength(posts + 1);
    expect(app.calls.at(-1)?.body?.value?.version).toBe(4);
    expect(words(app.render('fences'))).not.toMatch(/Couldn’t save/);
  });

  it('a change someone else replaced asks to reload, instead of saving over it', async () => {
    const app = await loadApp({ role: 'owner', routes: { '/api/actions': () => reply({ error: 'Someone saved a newer version.', reason: 'stale_version' }, 409) } });
    app.engine.act('plan', { hours: 9 }, { summary: 'Plan hours' });
    await settle(400);
    const w = words(app.render('plan'));
    expect(w).toMatch(/Reload/);
  });

  // B9.3j: the stale-save rule puts the other person's value on screen with the refusal, so the page says that instead of Reload.
  it('a change someone else replaced, with their version in the refusal: it is showing, and the page says so', async () => {
    const app = await loadApp({ role: 'owner', routes: { '/api/actions': () => reply({ error: 'Someone else changed this.', code: 'conflict', reason: 'stale_version', key: 'plan', current: { id: 'v9', value: { hours: 4 } } }, 409) } });
    app.engine.act('plan', { hours: 9 }, { summary: 'Plan hours' });
    await settle(400);
    const w = words(app.render('plan'));
    expect(w).toMatch(/Couldn’t save the manager hours/);
    expect(w).toMatch(/Their version is showing now/);
    expect(w).not.toMatch(/Try again/);
    expect(app.engine.get().actions[app.engine.get().room]?.plan).toEqual({ hours: 4 });
  });
});

describe('numbers that couldn’t refresh hold what rests on them', () => {
  it('every page but Today says the refresh failed; Sources says it couldn’t load the feeds’ status', async () => {
    let up = true;
    const app = await loadApp({ role: 'owner', routes: { '/api/state': () => (up ? reply((({ org, viewer }) => ({ org, viewer, base: SEED, inputs: {}, log: [], actions: {} }))({ org: { id: 'group-a', name: 'Rosewood', sample: true }, viewer: { userId: 'u1', role: 'owner', name: 'Pat' } })) : down()) } });
    up = false;
    await app.engine.hydrate();
    expect(app.engine.get().refresh?.failedAt).toBeTruthy();
    expect(words(app.render('sources'))).toMatch(/Couldn’t load the latest status of your feeds/);
    expect(words(app.render('week'))).toMatch(/Couldn’t refresh/);
    // A held decision is refused, not recorded.
    expect(app.engine.act('plan', { hours: 3 }, { summary: 'x' })).toBe(false);
  });
});

describe('a role is refused a page it may not open', () => {
  it('a GM opening Billing sees why, and none of the invoices', async () => {
    const app = await loadApp({ role: 'gm', sample: false });
    const w = words(app.render('billing'));
    expect(w).toMatch(/isn’t part of your role/);
    expect(w).not.toMatch(/What did we charge/);
  });

  it('a floor manager opening Staff sees why, and no one’s figures', async () => {
    const app = await loadApp({ role: 'floor', sample: false });
    const w = words(app.render('staff'));
    expect(w).toMatch(/isn’t part of your role/);
  });

  it('a role without room changes sees that the page is view only', async () => {
    const app = await loadApp({ role: 'accountant', sample: false });
    expect(words(app.render('trends'))).toMatch(/View only/);
  });
});

describe('Build', () => {
  it('a link to a screen that doesn’t exist shows every gap instead of failing', async () => {
    const app = await loadApp({ role: 'owner' });
    const { CvBuild } = await import('../components/screens/pages/build.jsx');
    const w = words(app.renderEl(React.createElement(CvBuild, { focus: 'no-such-page', onOpen() {} })));
    expect(w).toMatch(/Platform gaps/);
    expect(w).not.toMatch(/Showing the/);
  });
});
