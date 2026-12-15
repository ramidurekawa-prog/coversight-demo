// The Scoreboard tabs as the shell draws them (tests/helpers/page-render.jsx), for a real one-room group on its own
// data: nothing typed yet, and the days typed on the Data page. Loading and failed never read as $0, an empty room
// never as a chart of zeros, one room never as a comparison, and old days are said to be old.
import { afterEach, describe, expect, it, vi } from 'vitest';

import { emptyRoom } from '../lib/data/empty.js';
import { SEED } from '../lib/data/seed.js';
import { hang, loadApp, reply, words } from './helpers/page-render.jsx';
import { scoreboardDays } from './helpers/scoreboard-days.js';
import { ownRoom } from './helpers/own-rooms.js';
import { leaksOf, trendsCtx, trendsFor, trendsMoveId } from '../lib/data/page/trends.js';

// Each test renders whole pages over SSR (about a second each alone); a busy runner can take several times that.
vi.setConfig({ testTimeout: 30000 });

vi.mock('../lib/client/auth', () => ({ authClient: { signOut: async () => {} } }));
vi.mock('next/navigation', () => ({ usePathname: () => '/', useRouter: () => ({ push() {} }) }));
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

const down = () => reply({ error: 'The server had a problem.' }, 500);
/* The labor change the typed days hold (tests/scoreboard-finish.test.js reads the same one from the model). */
const LABOR_ID = (() => {
  const d = ownRoom({ days: scoreboardDays() });
  const t = trendsFor(d.hist.rows);
  return trendsMoveId(leaksOf(t, trendsCtx(d)).leaks.find((e) => e.s.metric === 'labour' && e.s.ongoing).s, t.rows);
})();

/** A blank group's first load, as /api/state answers it (server/team.ts createOwnOrg with blank: true). */
function ownState({ days = null } = {}) {
  const room = emptyRoom({ id: 'harbor', name: 'Harbor Grill', short: 'Harbor', seats: 90 });
  const base = {
    version: SEED.version, now: SEED.now, own: true, ownBase: true, proof: [], matchedWeeks: [], vendors: [], recipes: {}, weeks: [], ledgerWeeks: [], originals: { menu: [] },
    locs: [{ id: 'all', name: 'All of Harbor', short: 'All rooms', seats: 90, addr: 'Harbor' }, { id: 'harbor', name: 'Harbor Grill', short: 'Harbor', seats: 90, addr: '', city: '', state: '', gm: '' }],
    rooms: { harbor: room },
  };
  const inputs = days ? { harbor: { days: { rows: days, n: days.length, date: '2026-12-07', label: 'typed' } } } : {};
  return { org: { id: 'group-h', name: 'Harbor Hospitality', sample: false }, viewer: { userId: 'u1', role: 'owner', name: 'Pat' }, base, inputs, log: [], actions: {} };
}
const own = (opts, routes = {}) => loadApp({ role: 'owner', sample: false, routes: { '/api/state': () => reply(ownState(opts)), ...routes } });

describe('Locations', () => {
  it('waits for the verified tests, and says when they failed, never $0', async () => {
    let w = words((await own({ days: scoreboardDays() }, { '/api/windows': hang })).render('portfolio'));
    expect(w).toMatch(/Loading the verified tests/);
    expect(w).not.toMatch(/\$0\/wk|\$0 to date/);
    w = words((await own({ days: scoreboardDays() }, { '/api/windows': down })).render('portfolio'));
    expect(w).toMatch(/Couldn’t load the verified tests/);
    expect(w).not.toMatch(/\$0\/wk/);
  });

  it('a group with no verified test says none yet, not a $0 result', async () => {
    const w = words((await own({ days: scoreboardDays() }, { '/api/windows': () => reply({ windows: [] }) })).render('portfolio'));
    expect(w).toMatch(/Verified savings .*None yet/);
    expect(w).not.toMatch(/\$0\/wk/);
  });

  it('one room typed in by hand reads as one restaurant, with its contribution from the days typed', async () => {
    const days = scoreboardDays();
    const w = words((await own({ days }, { '/api/windows': () => reply({ windows: [] }) })).render('portfolio'));
    expect(w).toMatch(/Your restaurant/);
    expect(w).not.toMatch(/Location by location|Ranked|Group ·/);
    const week = days.filter((r) => r.date >= '2026-11-30');
    const kept = week.reduce((a, r) => a + r.sales - r.food_cost - r.labor_cost, 0);
    expect(w).toContain(`$${kept.toLocaleString('en-US')}`);
    expect(w).not.toMatch(/enter a recipe cost/);
  });

  it('nothing typed yet: says what is missing, never sample numbers', async () => {
    const w = words((await own({}, { '/api/windows': () => reply({ windows: [] }) })).render('portfolio'));
    expect(w).toMatch(/not complete yet/);
    expect(w).toMatch(/Waiting for its first data, not a zero/);
    expect(w).not.toMatch(/Oakland|Berkeley|Walnut|Rosewood/);
  });

  it('days that stopped are held at their last day', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-20T12:00:00Z'));
    const w = words((await own({ days: scoreboardDays() }, { '/api/windows': () => reply({ windows: [] }) })).render('portfolio'));
    expect(w).toMatch(/Held back: Your restaurant’s data stops at Dec 6 \(14 days ago\)/);
  });
});

describe('Over time', () => {
  it('a room with no weeks yet says so and where to add them, never a chart of zeros', async () => {
    const w = words((await own({})).render('trends'));
    expect(w).toMatch(/No weeks for Harbor Grill yet/);
    expect(w).toMatch(/Add sales on Data/);
    expect(w).not.toMatch(/\$0|US\$ per week|through\s*$/);
  });

  it('says the last day its weeks hold, and a change still costing money can go to Today once the work list is in', async () => {
    let w = words((await own({ days: scoreboardDays() }, { '/api/tasks': hang })).render('trends'));
    expect(w).toMatch(/your data through Dec 6, 2026/);
    expect(w).toMatch(/Labor cost .*up for \d+ weeks?|Labor cost (jumped|up)/);
    // Until the work list is in, whether it is already on Today is unknown: held, not offered twice.
    expect(w).toMatch(/On hold\. Checking whether this is already on Today/);
    w = words((await own({ days: scoreboardDays() }, { '/api/tasks': () => reply({ tasks: [] }) })).render('trends'));
    expect(w).toMatch(/Add to Today/);
    expect(w).not.toMatch(/On hold\. Checking/);
  });

  it('shows a change already on Today as on Today, and offers it no second time', async () => {
    const app = await own({ days: scoreboardDays() }, { '/api/tasks': () => reply({ tasks: [{ id: 't1', roomId: 'harbor', approvalId: LABOR_ID, title: 'x', system: 'Over time', steps: [], status: 'open' }] }) });
    const w = words(app.render('trends'));
    expect(w).toMatch(/On Today/);
    expect(w).not.toMatch(/Add to Today/);
  });

  it('nothing verified yet is said in words, not $0', async () => {
    const w = words((await own({ days: scoreboardDays() })).render('trends'));
    expect(w).toMatch(/Verified so far None yet/);
  });
});

describe('Before and after', () => {
  it('one room has nothing to compare, and says so', async () => {
    const w = words((await own({ days: scoreboardDays() })).render('comparison'));
    expect(w).toMatch(/Nothing to compare yet/);
    expect(w).not.toMatch(/ahead, beyond weekly swing/);
  });
});

describe('Day by day', () => {
  it('waits for the room’s days before drawing anything', async () => {
    const w = words((await own({ days: scoreboardDays() }, { '/api/page/daily': hang })).render('daily'));
    expect(w).toMatch(/Loading this location’s days/);
    expect(w).not.toMatch(/Sample/);
  });
});
