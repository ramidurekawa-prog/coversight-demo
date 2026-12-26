// Home (lib/data/page/home.js): the owner's one page computes nothing of its own, so every figure on it is held here
// to the page it is read from, on the sample and on a room's own data.
import { describe, expect, test } from 'vitest';

import { provenNow } from '../lib/data/billing.js';
import { TEST_LEVER } from '../lib/data/coverage.js';
import { deriveGroup } from '../lib/data/model.js';
import { firstThings, homeView, moneyFlow, savedSeries, testTimeline, weekAhead } from '../lib/data/page/home.js';
import { about, billPayback, monthOf, outcomeLine, yearOf } from '../lib/data/page/home-outcome.js';
import { portfolioView } from '../lib/data/page/portfolio.js';
import { leverSummary } from '../lib/data/page/summary.js';
import { bankedFromWindows } from '../lib/data/page/week.js';
import { SEED } from '../lib/data/seed.js';
import { CV_PAGES, startPageFor } from '../lib/pages.js';
import { OWN_SETS, brokenText, ownDataset } from './helpers/own-rooms.js';
import { scoreboardDays } from './helpers/scoreboard-days.js';

const DAY = 864e5;
const SAMPLE_NOW = Date.parse('2026-10-27T12:00:00Z');
const NOW = Date.parse('2026-12-08T12:00:00Z');
const sample = deriveGroup(SEED).rows;
const ownRow = (kinds) => deriveGroup(ownDataset(kinds)).rows.find((r) => r.id === 'oakland');
const ago = (n) => new Date(NOW - n * DAY).toISOString();
/** A verified test of Oakland's, closed `closed` days ago, booked at $70 a week with a comparison. */
const win = (o = {}) => ({ id: 'w1', roomId: 'oakland', title: 'Trim the salmon plate', status: 'verified', method: 'diff_in_diff', startedAt: ago(60), closedAt: ago(22), bookedCents: 7000, day: 28, ...o });

describe('the same number as the page it comes from', () => {
  for (const row of sample) {
    test(`${row.id}: kept, saved, potential and every light`, () => {
      const v = homeView(row, { matchedWeeks: SEED.matchedWeeks, now: SAMPLE_NOW });
      const check = leverSummary(row.d, { matchedWeeks: SEED.matchedWeeks });
      const board = portfolioView({ rows: [row] }, { now: SAMPLE_NOW }).rooms[0];
      expect(v.profit.kept).toBe(board.money.contribution.value);
      expect(v.profit.kept).toBe(check.vitals.kept.now);
      expect(v.profit.change).toBe(check.vitals.kept.change);
      expect(v.profit.series.at(-1).value).toBe(v.profit.kept);
      expect(v.saved.toDate).toBe(check.outcome.toDate);
      expect(v.saved.toDate).toBe(row.d.banked.toDate);
      expect(v.saved.week).toBe(check.outcome.week);
      expect(v.potential).toBe(row.d.potential);
      expect(v.vitals.sales).toEqual(check.vitals.sales);
      expect(v.vitals.sales.now).toBe(board.money.revenue.value);
      expect(v.vitals.food).toEqual(check.vitals.food);
      expect(v.vitals.labour).toEqual(check.vitals.labour);
      for (const b of v.biggest) expect(b.value).toBe(row.d.candidates.find((c) => c.id === b.id).value);
      expect(v.levers.levers.map((l) => [l.id, l.status])).toEqual(check.levers.map((l) => [l.id, l.status]));
    });

    test(`${row.id}: the savings line ends at the total and never falls; each $1 adds up to 100¢`, () => {
      const v = homeView(row, { matchedWeeks: SEED.matchedWeeks, now: SAMPLE_NOW });
      const s = v.saved.series;
      if (v.saved.toDate > 0) expect(s.at(-1).value).toBeCloseTo(v.saved.toDate, 2);
      else expect(s).toEqual([]);
      for (let i = 1; i < s.length; i++) expect(s[i].value).toBeGreaterThanOrEqual(s[i - 1].value);
    });
  }

  for (const row of sample) {
    test(`${row.id}: the problems add up to the proven week and to the full potential, never to both`, () => {
      const v = homeView(row, { matchedWeeks: SEED.matchedWeeks, now: SAMPLE_NOW });
      const sum = (k) => v.problems.reduce((s, p) => s + p[k], 0);
      expect(sum('back')).toBeCloseTo(v.saved.week, 6);
      expect(sum('left')).toBeCloseTo(row.d.potential.value, 6);
      expect(sum('testing')).toBe(v.saved.tests);
      for (const p of v.problems) {
        expect(CV_PAGES[p.to], p.id).toBeTruthy();
        if (p.stage === 'gone') expect([p.back > 0, p.left, p.testing]).toEqual([true, 0, 0]);
        if (p.stage === 'shrinking') expect(p.back).toBeGreaterThan(0);
      }
      if (!v.saved.week) expect(v.outcome ?? '').not.toMatch(/go away/);
    });
  }

  test('payback is the latest finalized bill, never a draft, a free month or a month that proved nothing', () => {
    const inv = (period, status, reconciledCents, totalCents) => ({ period, status, reconciledCents, totalCents });
    const list = [inv('2026-12', 'draft', 900000, 1000), inv('2026-10', 'final', 500000, 100000), inv('2026-11', 'final', 133700, 54955)];
    expect(billPayback(list, 2)).toEqual({ times: 133700 / 54955, fee: 549.55, month: 'November', rooms: 2 });
    expect(billPayback([list[0]])).toBeNull();
    expect(billPayback([inv('2026-11', 'final', 5000, 0)])).toBeNull();
    expect(billPayback([inv('2026-11', 'final', 0, 34900)])).toBeNull();
    expect(billPayback(undefined)).toBeNull();
  });

  test('a month and a year are this week’s pace, and estimates are rounded', () => {
    expect([monthOf(312), yearOf(312)]).toEqual([1352, 16224]);
    expect([about(10598), about(127177), about(506), about(0)]).toEqual([10600, 127000, 506, 0]);
  });

  test('the headline claims only what the records hold', () => {
    expect(outcomeLine([{ back: 5 }])).toBe('Coversight is making your money problems go away.');
    expect(outcomeLine([{ back: 0, testing: 1 }])).toBe('Coversight is fixing your money problems.');
    expect(outcomeLine([{ back: 0, testing: 0 }, { back: 0, testing: 0 }])).toBe('Coversight found 2 money problems it can help fix.');
    expect(outcomeLine([])).toBe('No money problems found right now.');
  });

  test('last week’s money closes: food, staff pay and kept are what came in, and kept is Scoreboard’s', () => {
    for (const row of sample) {
      const v = homeView(row, { matchedWeeks: SEED.matchedWeeks, now: SAMPLE_NOW });
      expect(v.flow.parts.map((p) => p.id), row.id).toEqual(['food', 'staff', 'kept']);
      expect(v.flow.parts.reduce((t, p) => t + p.value, 0)).toBe(v.flow.sales);
      expect(v.flow.parts[2].value).toBe(Math.round(v.profit.kept));
      expect(Math.abs(v.flow.parts[1].value - portfolioView({ rows: [row] }, { now: SAMPLE_NOW }).rooms[0].money.labourPct * v.flow.sales)).toBeLessThan(2);
    }
  });

  test('a cost that isn’t in is not known, never kept; a losing week says it is short', () => {
    const m = (o) => ({ revenue: { value: 1000 }, foodPct: 0.3, labourPct: 0.25, contribution: { value: 450 }, ...o });
    const part = (o) => moneyFlow(m(o)).parts.map((p) => [p.id, p.value]);
    expect(part({ labourPct: null, contribution: { value: null } })).toEqual([['food', 300], ['missing', 700]]);
    expect(part({ foodPct: 0.6, labourPct: 0.5, contribution: { value: -100 } })).toEqual([['food', 600], ['staff', 500], ['kept', -100]]);
    expect(moneyFlow(m({ revenue: { value: null } }))).toBeNull();
  });

  test('what matters most is at most three exact things: tonight’s clock, the worst part, then the next decision', () => {
    const { levers } = homeView(sample.find((r) => r.id === 'oakland'), { matchedWeeks: SEED.matchedWeeks, now: SAMPLE_NOW });
    const ready = [
      { id: 'cut', title: 'Approve: cut one server at 8:00 tonight', deadline: 'today', mins: 2, when: 'staff:A' },
      { id: 'recipes', title: "Upload this week's recipe costs", mins: 5, go: 'inputs' },
      { id: 'talk', title: 'Talk to the bar about comps', mins: 10, go: 'controls' },
      { id: 'ot', title: "Review Ana's overtime before Thursday", deadline: 'before the overtime starts', mins: 1, when: 'staff:B' },
    ];
    const calm8 = { headline: 'Dinner is on track.', pace: 2, title: 'Keep everyone on', call: null };
    const all = firstThings({ levers, tonight: { ...calm8, title: 'Send 1 server home at 8 pm', call: { mode: 'cut', minsLeft: 45, check: 'Check the floor' } }, ready });
    expect(all.map((x) => x.id)).toEqual(['cut', 'fix', 'today']);
    expect(all[0]).toMatchObject({ title: 'Send 1 server home at 8 pm?', mins: 45, check: 'Check the floor' });
    expect(all[1]).toMatchObject({ title: '1 staff member cancels too many cooked orders', worth: levers.levers.find((l) => l.status === 'bad').fix });
    // The staffing card and the giveaways card are already said above, so neither is named or counted again.
    expect(all[2]).toMatchObject({ title: "Review Ana's overtime before Thursday", card: 'ot', effort: 1, more: 1, to: 'today' });
    for (const x of all) expect(CV_PAGES[x.to], x.id).toBeTruthy();
    // With nothing to change tonight, the problem leads and tonight is only how it is going; Today's own staffing card still counts.
    const quiet = firstThings({ levers, tonight: calm8, ready });
    expect(quiet.map((x) => [x.id, x.title])).toEqual([['fix', all[1].title], ['tonight', 'Dinner is on track'], ['today', 'Cut one server at 8:00 tonight']]);
    // The change worth most joins when there is room and nothing above names it; never a fourth, never one already said.
    const big = { title: 'Trim the quiet hours', value: 4000, claim: 'est', to: 'labour' };
    expect(firstThings({ levers, ready, biggest: big }).map((x) => x.id)).toEqual(['fix', 'biggest', 'today']);
    expect(firstThings({ levers, tonight: calm8, ready, biggest: big }).map((x) => x.id)).toEqual(['fix', 'tonight', 'today']);
    expect(firstThings({ levers: { levers: [], top: big }, biggest: big }).map((x) => x.id)).toEqual(['move']);
    // Over the forecast, Service's own call is said, not that dinner is on track.
    expect(firstThings({ levers, tonight: { ...calm8, over: true, headline: 'Dinner is busier than forecast.', title: 'Keep all 15 servers on' } })[1].title).toBe('Dinner is busier than forecast. Keep all 15 servers on');
    // Nothing wrong, nothing live and nothing waiting: only the best move, or nothing at all.
    const calm = { levers: [{ status: 'good' }], top: levers.top };
    expect(firstThings({ levers: calm, ready: [] }).map((x) => x.id)).toEqual(['move']);
    expect(firstThings({ levers: { ...calm, top: null } })).toEqual([]);
  });

  test('the headline is how the restaurant is doing, by how much, and what needs fixing, and Coversight’s part is said over the savings', () => {
    const v = homeView(sample.find((r) => r.id === 'oakland'), { matchedWeeks: SEED.matchedWeeks, now: SAMPLE_NOW });
    expect(v.headline).toBe('Profit is up $1,230 on a normal week. One part needs fixing: giveaways.');
    expect(v.outcome).toBe('Coversight is making your money problems go away.');
    expect(v.levers.count.bad).toBe(1);
  });
});

describe('a real restaurant’s own data', () => {
  test('nothing in yet: it waits, with no figure from the sample', () => {
    const v = homeView(ownRow({}), { windows: [], now: NOW });
    expect(v.waiting).toBe(true);
    expect(v.profit.kept).toBeNull();
    expect(v.potential).toBeNull();
    expect(v.profit.series).toEqual([]);
    expect(v.saved.toDate).toBe(0);
  });

  test('no staff pay: profit is unknown and says so, never sales less food alone', () => {
    const days = scoreboardDays().map(({ labor_cost, ...r }) => r);
    const v = homeView(ownRow({ days }), { windows: [], now: NOW });
    expect(v.profit.kept).toBeNull();
    expect(v.flow.parts.map((p) => p.id)).toEqual(['food', 'missing']);
    expect(v.profit.change).toBeNull();
    expect(v.headline).toMatch(/^Your profit isn’t known yet/);
  });

  test('days typed by hand: the same kept figure as Scoreboard', () => {
    const row = ownRow({ days: scoreboardDays() });
    const v = homeView(row, { windows: [], now: NOW });
    expect(v.profit.kept).toBe(row.d.hist.rows.at(-1).earned);
    expect(v.old).toBe(false);
  });

  test('data too old for a profit figure asks for new data, and never says all is well', () => {
    const v = homeView(ownRow({ days: scoreboardDays() }), { windows: [], now: NOW + 40 * DAY });
    expect(v.old).toBe(true);
    expect(v.profit.kept).toBeNull();
    expect(v.headline).toBe('Your numbers stop at Dec 6. Bring them up to date to see your profit.');
  });

  test('no set of inputs breaks a word or a number', () => {
    for (const [name, kinds] of Object.entries(OWN_SETS)) {
      const { levers, ...v } = homeView(ownRow(kinds), { windows: [], now: NOW });
      expect(brokenText(v), name).toEqual([]);
    }
  });
});

describe('proven savings from a real group’s tests', () => {
  const row = ownRow({ days: scoreboardDays() });
  const today = Math.floor(NOW / DAY);

  test('added up by the day, ending at the same total the week page books', () => {
    const windows = [win()];
    const v = homeView(row, { windows, now: Date.now() });
    const s = savedSeries(row.d, { windows, today });
    expect(v.saved.week).toBe(70);
    expect(s[0].value).toBe(0);
    expect(s.at(-1).value).toBeCloseTo(bankedFromWindows(windows, 'oakland', NOW).toDate, 2);
  });

  test('a problem is only going away once its test is proven', () => {
    const at = (w) => homeView(row, { windows: [w], now: NOW }).problems.find((p) => p.id === TEST_LEVER[w.lever]);
    const lever = Object.keys(TEST_LEVER)[0];
    expect(at(win({ lever }))).toMatchObject({ back: 70 });
    expect(['gone', 'shrinking']).toContain(at(win({ lever })).stage);
    expect(at(win({ lever, status: 'running', closedAt: null, bookedCents: null, startedAt: ago(8), day: 8 }))).toMatchObject({ back: 0, stage: 'fixing' });
  });

  test('another room’s test, or one still running, saves nothing', () => {
    for (const w of [win({ roomId: 'berkeley' }), win({ status: 'running', closedAt: null, bookedCents: null })]) {
      expect(savedSeries(row.d, { windows: [w], today })).toEqual([]);
    }
  });

  test('"saving now" is nothing while paused, reversed or measured with no comparison', () => {
    expect(provenNow(win())).toBe(7000);
    expect(provenNow(win({ guard: { accrualPauses: [{ from: ago(3), to: null }] } }))).toBe(0);
    expect(provenNow(win({ guard: { accrualPauses: [{ from: ago(9), to: ago(3) }] } }))).toBe(7000);
    expect(provenNow(win({ status: 'reversed' }))).toBe(0);
    expect(provenNow(win({ method: 'before_after' }))).toBe(0);
  });

  test('the timeline: a stopped test is left out, a running one runs on to its answer, unproven is never green', () => {
    const rows = testTimeline(row.d, {
      today,
      windows: [
        win(), win({ id: 'stop', status: 'stopped' }), win({ id: 'other', roomId: 'berkeley' }),
        win({ id: 'run', status: 'running', startedAt: ago(8), closedAt: null, day: 8, bookedCents: null }),
        win({ id: 'ba', method: 'before_after' }),
        win({ id: 'paused', guard: { accrualPauses: [{ from: ago(3), to: null }] } }),
      ],
    });
    const by = Object.fromEntries(rows.map((r) => [r.id, r]));
    expect(Object.keys(by).sort()).toEqual(['ba', 'paused', 'run', 'w1']);
    expect(rows[0].id).toBe('run');
    expect(by.run.due).toBe(new Date(NOW + 20 * DAY).toISOString().slice(0, 10));
    expect(by.w1).toMatchObject({ kind: 'proven', value: 70 });
    expect(by.ba).toMatchObject({ kind: 'wait', label: 'Moved, not proven', value: 0 });
    expect(by.paused).toMatchObject({ kind: 'paused', value: 0 });
  });
});

describe('the week ahead', () => {
  const day = (i, value) => ({ iso: `2026-12-${String(8 + i).padStart(2, '0')}`, weekday: ['Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday', 'Monday'][i % 7], value, drivers: { usual: 100 } });
  test('seven days from today, their sum and the busiest', () => {
    const w = weekAhead({ sales: { days: [90, 100, 110, 200, 250, 120, 80, 999].map((v, i) => day(i, v)) } }, '2026-12-08');
    expect(w.days).toHaveLength(7);
    expect(w.total).toBe(950);
    expect(w.usual).toBe(700);
    expect(w.busiest.day).toBe('Sat');
  });
  test('fewer than seven days, or no forecast, is no week at all', () => {
    expect(weekAhead(null, '2026-12-08')).toBeNull();
    expect(weekAhead({ sales: { days: [day(0, 1)] } }, '2026-12-08')).toBeNull();
  });
});

test('an owner starts on Home; a manager starts on Today', () => {
  for (const r of ['owner', 'admin', 'regional', 'gm']) expect(startPageFor(r), r).toBe('home');
  expect(startPageFor('floor')).toBe('today');
  expect(startPageFor('accountant')).not.toBe('home');
  expect(startPageFor(null, 'owner')).toBe('home');
  expect(startPageFor(null, 'gm')).toBe('home');
});
