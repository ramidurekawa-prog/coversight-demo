// The Labor page as a person sees it (finish-labour, 2026-12-08): the first screen
// says one thing per item (simulated-user findings #96 and #97), tonight is
// answered on the page (#30), a role sees only what it may do, and a real
// group's page never borrows the sample's dates or wording.
import { afterEach, describe, expect, it, vi } from 'vitest';

import { trustOf } from '../lib/data/page/labour.js';
import { loadApp, reply, words } from './helpers/page-render.jsx';
import { DAYS, TEAM, ownDataset } from './helpers/own-rooms.js';

vi.mock('../lib/client/auth', () => ({ authClient: { signOut: async () => {} } }));
vi.mock('next/navigation', () => ({ usePathname: () => '/', useRouter: () => ({ push() {} }) }));
afterEach(() => vi.unstubAllGlobals());

const TODAY = '2026-12-01';
const DINNER = [['17:00', 22, 2], ['18:00', 48, 3], ['19:00', 61, 3], ['20:00', 44, 3], ['21:00', 18, 2]];
const FAT = DINNER.map(([h, c, s]) => [h, c, s + 2]);
const back = (n, dow = 0) => Array.from({ length: n }, (_, i) => new Date(Date.parse(`${TODAY}T12:00:00Z`) - dow * 864e5 - (i + 1) * 7 * 864e5).toISOString().slice(0, 10));
const services = (n, shape, dows = [0]) => dows.flatMap((w) => back(n, w).flatMap((date) => shape.map(([hour, covers, servers]) => ({ date, hour, covers, servers }))));

/** The Labor page for a real group on `kinds`, as `role`. */
async function ownPage(kinds, role = 'owner') {
  const base = ownDataset(kinds);
  const app = await loadApp({ role, sample: false, routes: { '/api/state': () => reply({ org: { id: 'g', name: 'Harbor', sample: false }, viewer: { userId: 'u1', role, name: 'Pat' }, base, inputs: {}, log: [], actions: {} }) } });
  // The demo's role picker stays on owner: a signed-in page must go by the viewer's own role.
  return { html: app.render('labour', { demoRole: 'owner' }), app };
}

describe('Labor, first screen', () => {
  it('the sample says each day’s gap and no confidence line above the fold', async () => {
    const app = await loadApp({ role: 'owner' });
    const w = words(app.render('labour'));
    expect(w).toMatch(/^\d+ server hours to spare last week, most on [^.]+\.|^\d of 7 days (was|were) short on servers\. \w+ (dinner|lunch) was the worst\.|^No day was short on servers\./);
    // Each day card says its gap, "On track" or "No data"; a day with both says both, so the seven days add up to the headline.
    const DAY = '(\\d+ h short( \\d+ h spare)?|\\d+ h spare|On track|No data)';
    expect(w).toMatch(new RegExp(['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map((x) => `${x} ${DAY}`).join(' ')));
    const spare = [...w.matchAll(/(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun) (?:\d+ h short )?(\d+) h spare/g)].reduce((t, m) => t + Number(m[1]), 0);
    const said = /^(\d+) server hours to spare/.exec(w);
    if (said) expect(spare).toBe(Number(said[1]));
    expect(w).not.toMatch(/Overstaffed|Understaffed|Needs the most attention|confidence ·/);
    // The compact chart in the hero carries the gap only, not the two bar counts beside it.
    expect(w).toMatch(/Servers (\d{1,2} (AM|PM) (\d+ (short|spare) )?){2,}Scheduled Needed Short Spare/);
  });

  it('a browser-only visitor sees tonight answered on the page, from next week’s own row', async () => {
    const app = await loadApp({ role: null });
    const html = app.render('labour');
    expect(words(html)).toMatch(/on your usual \w+ schedule: (\d+ hours? (short|spare)|enough servers)/);
    expect(html).toMatch(/id="labor-ahead"|class="[^"]*tonight/);
  });
});

describe('Labor on a real group', () => {
  it('with nothing yet: no day strip, no week named, nothing from the sample', async () => {
    const { html } = await ownPage({});
    const w = words(html);
    expect(w).toMatch(/^Labor can’t check your staffing yet\. Harbor Grill Update data/);
    expect(w).not.toMatch(/Week of|Servers, day by day|Rosewood|\$/);
    expect(w).toMatch(/Add guests by hour/);
  });

  it('with dinners typed by hour: names the day as a day and never calls typed hours clock-ins', async () => {
    const { html } = await ownPage({ days: DAYS, services: services(10, DINNER) });
    const w = words(html);
    expect(w).toMatch(/1 of 7 days was short on servers\. Tuesday was the worst\./);
    expect(w).toMatch(/You’re short 1 server on Tuesday\./);
    expect(w).not.toMatch(/at Tuesday|clock-ins/i);
    expect(trustOf({ kind: 'cover', day: 'Tue' }, { weeks: 10, own: true, byHand: true }).quality).toBe('Typed on the Data page; no schedule feed connected');
    expect(trustOf({ kind: 'cover', day: 'Tue' }, { weeks: 10, own: true }).quality).toBe('Clock-ins only; no schedule feed connected');
  });

  it('with too many servers every night: says how many server-hours were spare', async () => {
    const { html } = await ownPage({ days: DAYS, exceptions: TEAM, services: services(10, FAT, [0, 1, 2, 3, 4, 5, 6]) });
    const w = words(html);
    expect(w).toMatch(/\d+ server hours to spare last week, most on [^.]+\./);
    expect(w).toMatch(/had \d+ more server-hours than guests needed\./);
    expect(w).toMatch(/Review and record plan/);
  });
});

describe('Labor by role', () => {
  const kinds = { days: DAYS, exceptions: TEAM, services: services(10, FAT, [0, 1, 2, 3, 4, 5, 6]) };
  it('an accountant reads the page with nothing to change', async () => {
    const { html } = await ownPage(kinds, 'accountant');
    const w = words(html);
    expect(html).not.toMatch(/data-denied=|data-crashed=/);
    expect(w).not.toMatch(/Update data|Review and record plan/);
    expect(w).toMatch(/See why/);
  });
  it('a floor manager and a GM can record plans', async () => {
    for (const role of ['floor', 'gm']) {
      const { html } = await ownPage(kinds, role);
      expect(words(html), role).toMatch(/Update data .*Review and record plan/);
    }
  });
});
