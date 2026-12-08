// Tables, drawn the way the shell draws it: the sample's page, a real room on Toast's export, and a real room that
// only typed in daily totals. The headline never says "free tables 100% of the time" beside a time the room ran
// out, the fix carries one money figure a week, and a room with no table times says what to add.
import { afterEach, describe, expect, it, vi } from 'vitest';

import { loadApp, reply, stateFor, words } from './helpers/page-render.jsx';
import { DAYS, ownDataset, toastSummary } from './helpers/own-rooms.js';
import { freeTablesText } from '../lib/data/page/throughput.js';
import { deriveRoom } from '../lib/data/model.js';
import { SEED } from '../lib/data/seed.js';

vi.mock('../lib/client/auth', () => ({ authClient: { signOut: async () => {} } }));
vi.mock('next/navigation', () => ({ usePathname: () => '/', useRouter: () => ({ push() {} }) }));
afterEach(() => vi.unstubAllGlobals());

const ownApp = (kinds) => loadApp({ role: 'owner', sample: false, routes: { '/api/state': () => reply({ ...stateFor('owner', { sample: false }), base: ownDataset(kinds) }) } });

describe('Tables, drawn', () => {
  it('the sample: no rounded-away "100%" beside a full stretch, and the fix is a week', { timeout: 30_000 }, async () => {
    const { render } = await loadApp();
    const w = words(render('throughput'));
    expect(w).not.toMatch(/100% of the time/);
    expect(w).not.toMatch(/\/mo\b/);
    const v = deriveRoom(SEED, Object.keys(SEED.rooms)[0]).tables;
    if (v.full.lastWeek) {
      expect(w).toContain(freeTablesText(v));
      expect(w).not.toMatch(/\b1 times\b/);
    }
  });

  it('a real room on Toast’s export reads its own tables', async () => {
    const { render } = await ownApp({ toast: [toastSummary()] });
    const w = words(render('throughput'));
    expect(w).not.toMatch(/No table times yet/);
    expect(w).not.toMatch(/sample/i);
    expect(w).not.toMatch(/100% of the time/);
  });

  it('a real room with daily totals only says what to add, never a zero', async () => {
    const { render } = await ownApp({ days: DAYS });
    const w = words(render('throughput'));
    expect(w).toMatch(/No table times yet/);
    expect(w).toMatch(/daily totals show how much you sold/);
    expect(w).toMatch(/Order Details export/);
    expect(w).not.toMatch(/\$0|Free tables/);
  });

  it('a real room with nothing yet gets the same honest empty state', async () => {
    const { render } = await ownApp({});
    const w = words(render('throughput'));
    expect(w).toMatch(/No table times yet/);
    expect(w).not.toMatch(/daily totals/);
  });
});

describe('the free-table words', () => {
  const v = (lastWeek, lastWeekSlots) => ({ ready: true, full: { lastWeek, lastWeekSlots } });
  it('never round a full stretch away', () => {
    expect(freeTablesText(v(0, 176))).toBe('A free table all of last week');
    expect(freeTablesText(v(1, 176))).toBe('Free tables except one 15-minute stretch');
    expect(freeTablesText(v(3, 176))).toBe('Free tables except 3 15-minute stretches');
    expect(freeTablesText(v(20, 176))).toBe('Full 11% of open hours last week');
    expect(freeTablesText({ ready: false })).toBe(null);
  });
  it('the weekly potential is the monthly one in days', () => {
    for (const id of Object.keys(SEED.rooms)) {
      const t = deriveRoom(SEED, id).tables;
      // Both come from the same daily figure: a month is 365/12 days, a week 7.
      expect(Math.abs(t.ceilingWeek - (t.ceiling * 12 * 7) / 365)).toBeLessThanOrEqual(1);
    }
  });
});

describe('Lever Check’s Tables card on a room nobody counted waits for', () => {
  it('says what it needs instead of $0', async () => {
    const { leverSummary } = await import('../lib/data/page/summary.js');
    const { ownDataset: own } = await import('./helpers/own-rooms.js');
    const d = deriveRoom(own({ toast: [toastSummary()] }), 'oakland');
    expect(d.tables.ready).toBe(true);
    const card = leverSummary(d).levers.find((l) => l.id === 'throughput');
    const fact = (card?.facts || []).find(([k]) => k === 'Most faster tables could add');
    expect(fact[1]).toBe('Needs a count of who waited');
  });
});

describe('Tables by role', () => {
  it('an accountant sees the call but no button that changes the room', { timeout: 30_000 }, async () => {
    const { render } = await loadApp({ role: 'accountant' });
    const w = words(render('throughput'));
    expect(w).toMatch(/The one thing to do/);
    expect(w).not.toMatch(/Add to Today/);
    expect(w).not.toMatch(/Your floor and waits/);
  });
  it('a floor manager may add the fix and keep the floor', { timeout: 30_000 }, async () => {
    const { render } = await loadApp({ role: 'floor' });
    const w = words(render('throughput'));
    expect(w).toMatch(/Add to Today/);
    expect(w).toMatch(/Your floor and waits/);
  });
});
