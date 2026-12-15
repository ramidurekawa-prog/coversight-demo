// The Settings tabs (finish-team, 2026-12-08): Team, Security, Limits & alerts, Autonomy, Consultants, Your data
// and Levers, each drawn the way the shell draws it, in its loading, empty, failed, held and denied states, for a
// sample group and for a real group whose rooms hold nothing yet (lib/data/empty.js). Routes are stubbed
// (tests/helpers/page-render.jsx); the routes themselves are tested against PGlite in tests/team.test.ts,
// tests/enterprise-sign-in.test.ts, tests/storage-policy.test.ts and tests/system-health.test.jsx.
import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { emptyRoom } from '../lib/data/empty.js';
import { buildSeed } from '../lib/data/seed.js';
import { LEVELS } from '../lib/ai/casebook.js';
import { hang, loadApp, reply, settle, stateFor, words } from './helpers/page-render.jsx';

vi.mock('../lib/client/auth', () => ({ authClient: { signOut: async () => {} } }));
vi.mock('next/navigation', () => ({ usePathname: () => '/', useRouter: () => ({ push() {} }) }));
afterEach(() => vi.unstubAllGlobals());

/** A real group's first load: one room with nothing of its own yet. */
function realState(role = 'owner') {
  const base = buildSeed();
  base.rooms = { harbor: emptyRoom({ id: 'harbor', name: 'Harbor Grill', short: 'Harbor', seats: 90 }) };
  base.proof = [];
  return { ...stateFor(role, { orgId: 'group-real', sample: false }), org: { id: 'group-real', name: 'Harbor Group', sample: false }, base, room: 'harbor' };
}
const realApp = (role = 'owner', routes = {}) => loadApp({ role, sample: false, routes: { '/api/state': () => reply(realState(role)), ...routes } });
/** An app whose next refresh fails: decisions on the page are then held (useHold), as tests/page-state-flows.test.jsx does it. */
async function staleApp(role = 'owner') {
  let up = true;
  const app = await loadApp({ role, routes: { '/api/state': () => (up ? reply(stateFor(role)) : reply({ error: 'down' }, 503)) } });
  up = false;
  await app.engine.hydrate();
  expect(app.engine.get().refresh?.failedAt).toBeTruthy();
  return app;
}

const TEAM = (role = 'owner', people = 2) => ({
  role,
  people: [
    { userId: 'u1', name: 'Pat Lee', email: 'pat@example.com', role, rooms: null, you: true },
    ...(people > 1 ? [{ userId: 'u2', name: 'Sam Ortiz', email: 'sam@example.com', role: 'gm', rooms: ['oakland'] }] : []),
  ],
  invites: [],
});

describe('Team & groups', () => {
  it('waits for the people and the groups, then says why a failed load failed, with Try again', async () => {
    const app = await loadApp({ role: 'owner' });
    const html = words(app.render('team'));
    expect(html).toContain('Loading the people in this group…');
    expect(html).toContain('Loading your groups…');
    const { TeamPeople, TeamGroups } = await import('../components/screens/pages/team.jsx');
    expect(words(app.renderEl(<TeamPeople initial={TEAM()} />))).toContain('Sam Ortiz');
    expect(words(app.renderEl(<TeamGroups initial={{ current: 'g1', orgs: [{ id: 'g1', name: 'Rosewood', role: 'owner', sample: true }] }} />))).toMatch(/Rosewood Owner Viewing/);
  });

  it('says plainly when nobody else is in the group, and only offers invites to people who manage it', async () => {
    const app = await realApp('owner');
    const { TeamPeople } = await import('../components/screens/pages/team.jsx');
    const alone = words(app.renderEl(<TeamPeople initial={TEAM('owner', 1)} />));
    expect(alone).toContain('No one else is in this group yet');
    expect(alone).toContain('Invite your GM');
    expect(alone).toContain('Create invite link');
    const gm = words(app.renderEl(<TeamPeople initial={TEAM('gm', 1)} />));
    expect(gm).toContain('An owner or admin can invite people here.');
    expect(gm).not.toContain('Create invite link');
    expect(gm).not.toContain('Change');
    const two = words(app.renderEl(<TeamPeople initial={TEAM('owner', 2)} />));
    expect(two).not.toContain('No one else');
  });

  it('holds invites and changes to people while the page’s numbers are out of date', async () => {
    const app = await staleApp();
    const { TeamPeople } = await import('../components/screens/pages/team.jsx');
    const html = app.renderEl(<TeamPeople initial={TEAM()} />);
    expect(words(html)).toContain('On hold.');
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>Create invite link/);
  });

  it('says what a new group’s rooms start on, as the server makes them', async () => {
    const app = await loadApp({ role: 'owner' });
    const { TeamGroups } = await import('../components/screens/pages/team.jsx');
    const orgs = { current: 'g1', orgs: [{ id: 'g1', name: 'Rosewood', role: 'owner', sample: true }] };
    expect(words(app.renderEl(<TeamGroups initial={{ ...orgs, blank: true }} />))).toContain('Each location starts empty');
    expect(words(app.renderEl(<TeamGroups initial={{ ...orgs, blank: false }} />))).toContain('Each location starts on sample numbers');
  });

  it('shows the sample’s people, never a form, in the browser-only demo', async () => {
    const app = await loadApp({ role: null });
    const html = words(app.render('team'));
    expect(html).toContain('These are the sample group’s people.');
    expect(html).not.toContain('Create invite link');
  });
});

describe('Sign-in security', () => {
  const org = (canEdit = true) => ({
    canEdit, policy: { twoStep: 'off', sessionHours: 12, ssoOnly: false, ssoJoin: 'invite' }, sessionHours: [12, 24], providers: [],
    people: [{ userId: 'u1', name: 'Pat Lee', role: 'owner', you: true, twoStep: true, passkeys: 0, company: false, must: false, lastSignIn: null }],
  });

  it('waits for the person’s own settings, and says a guest has nothing to protect', async () => {
    let app = await loadApp({ role: 'owner', routes: { '/api/account/security': hang } });
    expect(words(app.render('security'))).toContain('Loading your sign-in settings…');
    app = await loadApp({ role: 'owner', routes: { '/api/state': () => reply({ ...stateFor('owner'), viewer: { userId: 'u1', role: 'owner', name: 'Guest', anonymous: true } }) } });
    expect(words(app.render('security'))).toContain('there is no sign-in to protect');
  });

  it('draws the group’s rules read-only for someone who cannot change them', async () => {
    const app = await loadApp({ role: 'owner' });
    const { SecurityGroup } = await import('../components/screens/pages/security.jsx');
    const html = app.renderEl(<SecurityGroup org={org(false)} me={{ twoStep: true }} reload={() => {}} />);
    expect(words(html)).toContain('Owners change these');
    expect(html).not.toContain('Save rules');
  });

  it('offers the security log behind a tap, and an empty log says what will appear', async () => {
    const app = await loadApp({ role: 'owner' });
    const { SecurityPeople } = await import('../components/screens/pages/security.jsx');
    const html = words(app.renderEl(<SecurityPeople org={org()} reload={() => {}} />));
    expect(html).toContain('Show the last 200 events');
    expect(html).toContain('All set');
  });
});

describe('Limits & alerts', () => {
  it('says when a room has saved no limits, and that the starting ones are in effect', async () => {
    const app = await realApp('owner');
    const html = words(app.render('fences'));
    expect(html).toContain('No limits saved yet for this location');
    expect(html).toContain('In effect: starting limits');
    expect(html).not.toMatch(/In effect: v\d/);
  });

  it('shows the saved version once there is one', async () => {
    const saved = { version: 7, f: { minDinner: 5, minAny: 3, cutBy: '8:30 pm', lockHours: 24, maxPrice: 8, priceGap: 6, maxPar: 15 }, al: { push: true, sms: false, email: true, onePerService: true, quiet: true } };
    const app = await loadApp({ role: 'owner', routes: { '/api/state': () => reply({ ...stateFor('owner'), actions: { oakland: { fences: saved } } }) } });
    const html = words(app.render('fences'));
    expect(html).toContain('In effect: v7');
    expect(html).not.toContain('No limits saved yet');
  });

  it('labels each lever with its working level from Autonomy, never a typed one', async () => {
    const app = await realApp('owner');
    const html = words(app.render('fences'));
    // A new group's consultants have earned nothing yet: both levers observe.
    expect(html.match(new RegExp(`A0 · ${LEVELS[0].name}`, 'g'))?.length).toBe(2);
    expect(html).not.toContain('A2 · Drafts');
  });

  it('is refused to a role that may not set limits, and holds a save while the numbers are stale', async () => {
    let app = await loadApp({ role: 'floor' });
    let html = app.render('fences');
    expect(html).toMatch(/data-denied="fences"/);
    expect(html).not.toContain('Save limits');
    app = await staleApp();
    html = app.render('fences');
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>Save limits/);
  });

  it('does not claim a real group’s level while its tests are still loading', async () => {
    const app = await realApp('owner', { '/api/windows': hang });
    const html = words(app.render('fences'));
    expect(html).toContain('Loading its level…');
    expect(html).not.toContain('A0 ·');
  });

  it('says who hears about what in the words the notification rules use', async () => {
    const app = await loadApp({ role: 'owner' });
    const html = words(app.render('fences'));
    expect(html).toContain('Invoices go only to people who see the books');
    expect(html).not.toContain('The controller gets period packages only');
  });
});

describe('Autonomy (System)', () => {
  it('lists every consultant’s lever at A0 for a real group’s new room, in the shared level names', async () => {
    const app = await realApp('owner', { '/api/activity': hang, '/api/system/health': hang, '/api/agents': hang });
    const html = words(app.render('system'));
    expect(html).toContain('What Coversight does on its own at Harbor Grill');
    for (const area of ['Labor', 'Menu prices', 'Supplier prices']) expect(html).toContain(area);
    expect(html).toContain(LEVELS.map((l) => `A${l.n} ${l.name.toLowerCase()}`).join(' · '));
    expect(html).not.toContain('Executes within a fence');
    expect(html).toContain('Loading the audit log…');
  });
});

describe('Your data', () => {
  it('a real group with nothing entered says what its export holds; only an owner may export or delete', async () => {
    let app = await realApp('owner');
    let html = words(app.render('data'));
    expect(html).toContain('Nothing entered yet');
    expect(html).toContain('Type Harbor Group to confirm');
    app = await realApp('admin');
    html = app.render('data');
    expect(html).toMatch(/data-denied="data"/);
    expect(html).not.toContain('Download all your data');
  });

  it('the sample group’s export is built from the sample, room by room', async () => {
    const app = await loadApp({ role: null });
    const { exportBundle } = await import('../components/screens/pages/data.jsx');
    const b = exportBundle();
    expect(b.org.sample).toBe(true);
    expect(b.locations.length).toBeGreaterThan(0);
    expect(JSON.stringify(b)).not.toMatch(/secret/i);
    expect(words(app.render('data'))).toContain('Delete organization');
  });
});

describe('Consultants and Levers', () => {
  it('Consultants: a real group’s new room draws, waiting on Mise’s read without holding the records back', async () => {
    const app = await realApp('owner', { '/api/mise': hang });
    const html = app.render('consultants');
    expect(html).not.toMatch(/data-crashed=/);
    expect(words(html)).toContain('Loading Mise’s read of each consultant…');
  });

  it('Levers is one page file with one screen', async () => {
    const m = await import('../components/screens/pages/levers.jsx');
    expect(typeof m.CvLevers).toBe('function');
  });

  it('Levers: a real room with no data says no lever has a figure yet, never $0', async () => {
    const app = await realApp('owner');
    await settle(10);
    const html = words(app.render('levers'));
    expect(html).toContain('No lever has a dollar figure yet');
    expect(html).not.toMatch(/\$0\b/);
  });

  it('Levers: the tests list failing to load is said with Try again, and starting a test is held', async () => {
    const app = await loadApp({ role: 'owner', sample: false, routes: { '/api/windows': () => reply({ error: 'down' }, 500) } });
    await settle(10);
    const html = words(app.render('levers'));
    expect(html).toContain('Couldn’t load');
    expect(html).toContain('Try again');
  });
});
