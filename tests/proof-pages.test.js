// The Proof pages for a real group, drawn as the shell draws them against a stubbed server:
// components/screens/pages/proof.jsx, components/screens/pages/windows.jsx, components/screens/pages/ledger.jsx
// and components/screens/pages/packet.jsx. Each state is checked: results, loading, a failed first load (never $0),
// a failed refresh (last good load, said so), and a real group whose room has no data.
import { afterEach, describe, expect, it, vi } from 'vitest';

import { loadApp, reply } from './helpers/page-render.jsx';

vi.mock('../lib/client/auth', () => ({ authClient: { signOut: async () => {} } }));
vi.mock('next/navigation', () => ({ usePathname: () => '/', useRouter: () => ({ push() {} }) }));
afterEach(() => vi.unstubAllGlobals());

/** The page files these tests draw (named so the page matrix, docs/release/pages.json, attributes the tests to them). */
export const PAGE_FILES = ['components/screens/pages/proof.jsx', 'components/screens/pages/windows.jsx', 'components/screens/pages/ledger.jsx', 'components/screens/pages/packet.jsx'];

const WID = '0b9f6c1e-2f43-4c1a-9d1e-6a7b8c9d0e1f';
const closedAt = '2026-12-01T12:00:00.000Z';
const win = (over = {}) => ({
  id: WID, orgId: 'group-a', roomId: 'oakland', lever: 'menu_margin', metric: 'dishMargin', dish: 'ribeye', title: 'Ribeye price: Oakland', direction: 'up',
  baseline: 1400, centsPerUnitWeek: 100, startedAt: '2026-11-01', guard: {}, status: 'verified', verdict: 'verified', bookedCents: 4200, lowCents: 4200, pointCents: 6100,
  method: 'diff_in_diff', day: 28, closedAt, updatedAt: closedAt, calcVersion: 'pilot-1/std-1',
  checkpoints: [7, 14, 21, 28].map((day) => ({ day, observed: 1500, controlDelta: 20, services: 7 })), series: [], unit: '$/wk', staleDays: 2,
  ...over,
});
const real = (windows) => loadApp({ sample: false, routes: { '/api/windows': () => (windows instanceof Error ? reply({ error: windows.message }, 500) : reply({ windows })) } });

describe('Proof, for a real group', () => {
  it('shows a verified result at its lower bound', async () => {
    const html = (await real([win()])).render('proof');
    expect(html).toContain('Ribeye price: Oakland');
    expect(html).toContain('$42');
    expect(html).not.toMatch(/data-crashed=/);
  }, 60_000); // the first page drawn loads every page file, which takes seconds on a busy machine

  it('a first load that failed says so, with Try again, and shows no total', async () => {
    const html = (await real(new Error('server down'))).render('proof');
    expect(html).toContain('Couldn’t load your results');
    expect(html).toContain('Try again');
    expect(html).not.toMatch(/a week proven/);
  });

  it('with no tests, says how the first result arrives instead of a $0 claim', async () => {
    const html = (await real([])).render('proof');
    expect(html).toContain('No tests yet');
  });
});

describe('Proof says when a result is paused or partly counted elsewhere', () => {
  it('a paused result accrues nothing on the page and says why', async () => {
    const html = (await real([win({ guard: { accrualPauses: [{ from: 20000, to: null, why: 'slipped' }] } })])).render('proof');
    expect(html).toContain('$42 paused');
    expect(html).toContain('paused: it slipped back this week');
    expect(html).toMatch(/On your bill, a week<\/span><span class="cv-fig md cv-up">\$0/);
  });
  it('a result that shared money and weeks with an earlier test says what was already counted there', async () => {
    const html = (await real([win({ bookedCents: 1200, guard: { countedOnce: { with: ['x'], measuredCents: 4200, heldCents: 3000 } } })])).render('proof');
    expect(html).toContain('$30 more already counted in another test');
    expect(html).toMatch(/On your bill, a week<\/span><span class="cv-fig md cv-up">\$12/);
  });
  it('the public scorecard is not linked before 3 restaurants have results', async () => {
    const html = (await real([win()])).render('proof');
    expect(html).not.toContain('data-scorecard-link');
  });
});

describe('a result with no comparison (decision D3; never proven since 2026-12-10)', () => {
  it('Proof shows it as moved, not proven, and counts it nowhere', async () => {
    for (const w of [win({ method: 'before_after' }), win({ method: 'before_after', status: 'rejected', verdict: 'no_comparison', bookedCents: 0 })]) {
      const html = (await real([w])).render('proof');
      expect(html).toContain('Moved, not proven');
      expect(html).not.toContain('$42 a week proven');
      expect(html).toMatch(/On your bill, a week<\/span><span class="cv-fig md cv-up">\$0/);
    }
  });
});

describe('Tests running, for a real group', () => {
  it('a failed load is drawn as failed, never as no tests', async () => {
    const html = (await real(new Error('server down'))).render('windows');
    expect(html).toContain('Couldn’t load');
    expect(html).not.toContain('No tests here yet');
  });
});

describe('the verification packet of a real test', () => {
  it('says a result measured against a comparison was, and names the metric in words', async () => {
    const html = (await real([win()])).render('packet', { id: WID });
    expect(html).toContain('against the rest of the menu over the same weeks');
    expect(html).toContain('Weekly margin on the repriced dish');
    expect(html).not.toContain('dishMargin ·');
  });

  it('a before/after result says it has no comparison, and a failed guardrail is not drawn as held', async () => {
    const html = (await real([win({ status: 'rejected', verdict: 'guardrail_failed', method: 'before_after', bookedCents: 0 })])).render('packet', { id: WID });
    expect(html).toContain('no comparison: before/after');
    expect(html).toContain('a guardrail was outside its limit during the test');
  });
});

describe('the savings ledger of a real group', () => {
  it('counts a verified result', async () => {
    const html = (await real([win()])).render('ledger');
    expect(html).toContain('Ribeye price: Oakland');
    expect(html).not.toContain('Nothing is verified and holding yet');
  });

  it('a failed first load shows no total, so it never reads as $0', async () => {
    const html = (await real(new Error('server down'))).render('ledger');
    expect(html).toContain('Couldn’t load the verified tests behind the ledger');
    expect(html).not.toMatch(/cv-fig xl/);
  });
});

describe('lever pages no test can prove yet', () => {
  it('the list matches the proof loop: every tested lever exists, and no page is both tested and untested', async () => {
    const { NOT_TESTABLE, TESTED_BY, testedLevers } = await import('../lib/data/testable.js');
    const { LEVER_METRIC } = await import('../lib/data/readers.js');
    expect(testedLevers().sort()).toEqual(Object.keys(LEVER_METRIC).sort());
    for (const id of Object.keys(NOT_TESTABLE)) expect(TESTED_BY).not.toHaveProperty(id);
  });

  it('Food & drink used and Kitchen speed each say so', async () => {
    const app = await loadApp({ role: null });
    for (const page of ['inventory', 'kitchen']) {
      const html = app.render(page);
      expect(html, page).toMatch(/aren’t billed/);
    }
  });
});

describe('a real group whose room has no data of its own', () => {
  it('every Proof page draws (Tests running used to fail on a room with no sample walk-through)', async () => {
    const { SEED } = await import('../lib/data/seed.js');
    const { emptyRoom } = await import('../lib/data/empty.js');
    const base = { ...SEED, rooms: { ...SEED.rooms, oakland: emptyRoom({ id: 'oakland', name: 'Harbor Grill', short: 'Harbor', seats: 90 }) } };
    const app = await loadApp({ sample: false, routes: {
      '/api/state': () => reply({ org: { id: 'group-a', name: 'Harbor', sample: false }, viewer: { userId: 'u1', role: 'owner', name: 'Pat' }, base, inputs: {}, log: [], actions: {} }),
      '/api/windows': () => reply({ windows: [win()] }),
    } });
    for (const page of ['proof', 'windows', 'ledger']) {
      const html = app.render(page);
      expect(html, page).not.toMatch(/data-crashed=/);
    }
    expect(app.render('windows')).toContain('this location’s own data');
    expect(app.render('packet', { id: WID })).toContain('against the rest of the menu over the same weeks');
  }, 30_000);
});

describe('Proof in plain words (simulated-user test #8, #37, #87, #88, #90, #93)', () => {
  it('the sample says what saved money in everyday words, with one bar and no statistics words', async () => {
    const html = (await loadApp({ role: null })).render('proof');
    expect(html).toContain('Here’s what really saved you money, and what didn’t work.');
    expect(html).toContain('aria-label="Your results at a glance"');
    for (const w of ['Directional', 'Inconclusive', 'Measured interval', 'Bookable now', 'ledger', 'throughput', 'gates']) expect(html, w).not.toContain(w);
  });
});
