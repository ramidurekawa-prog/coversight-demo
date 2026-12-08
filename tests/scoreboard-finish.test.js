// Scoreboard (Locations, Day by day, Over time, Before and after) on a room's own data: the finishing pass of
// 2026-12-08 (docs/PAGE_COMPLETION.md). Pure: the model, the Locations reader and Over time's reader, with days typed
// on the Data page (tests/helpers/scoreboard-days.js). Every expected figure is worked out here from those rows.
import { describe, expect, test } from 'vitest';

import { dayWeeks } from '../lib/data/apply.js';
import { emptyRoom } from '../lib/data/empty.js';
import { deriveGroup } from '../lib/data/model.js';
import { portfolioView } from '../lib/data/page/portfolio.js';
import { leaksOf, trendsCtx, trendsFor, trendsMove, trendsMoveId } from '../lib/data/page/trends.js';
import { stepsFor } from '../lib/data/writebacks.js';
import { ownDataset, ownRoom } from './helpers/own-rooms.js';
import { scoreboardDays } from './helpers/scoreboard-days.js';

const DAYS = scoreboardDays();
const NOW = Date.parse('2026-12-08T12:00:00Z');
const sum = (rows, f) => rows.reduce((a, r) => a + f(r), 0);
/* The seven days of the week that starts on `iso`. */
const weekOf = (rows, iso) => rows.filter((r) => r.date >= iso && Date.parse(`${r.date}T00:00:00Z`) < Date.parse(`${iso}T00:00:00Z`) + 7 * 864e5);
const locations = (kinds) => portfolioView(deriveGroup(ownDataset(kinds)), { real: true, now: NOW });

describe('food cost typed by the day reaches the weeks', () => {
  test('a week counts its food cost only when every day entered has it, like labor', () => {
    const room = emptyRoom({ id: 'x', name: 'X', short: 'X', seats: 40 });
    const all = dayWeeks(room, DAYS.slice(-7));
    expect(all[0].food).toBe(sum(DAYS.slice(-7), (r) => r.food_cost));
    const gap = DAYS.slice(-7).map((r, i) => (i === 2 ? { ...r, food_cost: null } : r));
    expect(dayWeeks(room, gap)[0].food).toBeNull();
    // A blank is unknown, never zero: the labor sum is unaffected.
    expect(dayWeeks(room, gap)[0].labour).toBe(sum(DAYS.slice(-7), (r) => r.labor_cost));
  });

  test('each own week is what was spent, and what was kept is sales less both costs', () => {
    const d = ownRoom({ days: DAYS });
    const last = d.hist.rows.at(-1);
    const days = weekOf(DAYS, last.iso);
    expect(days).toHaveLength(7);
    expect(last.food).toBe(sum(days, (r) => r.food_cost));
    expect(last.earned).toBe(sum(days, (r) => r.sales - r.food_cost - r.labor_cost));
  });

  test('the room’s week (Today, This week, Sous) reads the same food cost and what was kept', () => {
    const d = ownRoom({ days: DAYS });
    const days = weekOf(DAYS, d.hist.rows.at(-1).iso);
    expect(d.week.food).toBe(sum(days, (r) => r.food_cost));
    expect(d.week.earned).toBe(d.hist.rows.at(-1).earned);
  });

  test('without typed food cost a room with no costed menu still has no food figure (nothing typical stands in)', () => {
    const d = ownRoom({ days: DAYS.map(({ food_cost, ...r }) => r) });
    expect(d.hist.rows.at(-1).food).toBeNull();
  });
});

describe('Locations on a room typed in by hand', () => {
  test('the latest week’s contribution is the same figure Day by day adds up from its days', () => {
    const v = locations({ days: DAYS });
    const r = v.rooms.find((x) => x.id === 'oakland');
    const days = weekOf(DAYS, '2026-11-30');
    expect(r.money.contribution.status).toBe('calculated');
    expect(r.money.contribution.value).toBe(sum(days, (x) => x.sales - x.food_cost - x.labor_cost));
    expect(r.money.food.source).toBe('Food cost entered by day');
    expect(r.money.limitations.join(' ')).not.toMatch(/recipe cost/);
    expect(r.counted).toBe(true);
  });

  test('over 4 weeks of typed food cost it is calculated, not an estimate at a rate', () => {
    const r = portfolioView(deriveGroup(ownDataset({ days: DAYS })), { real: true, now: NOW, period: '4w' }).rooms.find((x) => x.id === 'oakland');
    expect(r.money.food.status).toBe('calculated');
    expect(r.money.limitations).toEqual([]);
  });

  test('with no food cost at all it says both ways to add one', () => {
    const r = locations({ days: DAYS.map(({ food_cost, ...x }) => x) }).rooms.find((x) => x.id === 'oakland');
    expect(r.money.contribution.value).toBeNull();
    expect(r.money.limitations[0]).toBe('No food cost yet: add food cost by day on Data, or a recipe cost for every dish.');
  });

  test('a room whose days stopped is held at its last day, never shown as current', () => {
    const r = portfolioView(deriveGroup(ownDataset({ days: DAYS })), { real: true, now: Date.parse('2026-12-20T12:00:00Z') }).rooms.find((x) => x.id === 'oakland');
    expect(r.state).toBe('stale');
    expect(r.dataThrough).toBe('2026-12-06');
    expect(r.dataAge).toBe(14);
  });
});

describe('Over time on a room typed in by hand', () => {
  test('typed food cost is judged and Observed; without it food stays Modeled and unjudged', () => {
    const t = trendsFor(ownRoom({ days: DAYS }).hist.rows);
    expect(t.foodTyped).toBe(true);
    expect(t.metrics.food.claim).toBe('obs');
    expect(t.metrics.food.available).toBe(true);
    expect(t.metrics.earned.claim).toBe('obs');
    const plain = trendsFor(ownRoom({ days: DAYS.map(({ food_cost, ...r }) => r) }).hist.rows);
    expect(plain.foodTyped).toBe(false);
    expect(plain.metrics.food.modelledOnly).toBe(true);
  });

  test('a change still costing money is one piece of work, built from the weeks alone', () => {
    const d = ownRoom({ days: DAYS });
    const t = trendsFor(d.hist.rows);
    const ctx = trendsCtx(d);
    const labour = leaksOf(t, ctx).leaks.find((e) => e.s.metric === 'labour');
    expect(labour.s.ongoing).toBe(true);
    const id = trendsMoveId(labour.s, t.rows);
    expect(id).toMatch(/^trends:\d{4}-\d{2}-\d{2}:labour$/);
    const move = trendsMove(t, id, ctx);
    expect(move.title).toBe('Find out why labor cost moved the wrong way');
    expect(move.system).toBe('Over time');
    // The figures in the step are the weeks' own: the jump typed in, against the usual before it.
    const [what, was, todo] = move.diff[0];
    expect(what).toMatch(/^Labor cost, \d+ weeks?$/);
    expect(was).toMatch(/^40\.0% against a usual 2[78]\.\d%$/);
    expect(todo).toBe('Check the schedule');
    expect(stepsFor(move.system, move.diff)[0]).toBe('Open Coversight → Scoreboard → Over time → What moved more than normal → this change → Show the weeks');
  });

  test('no work for a made-up change, a good one, or before the room has a usual range', () => {
    const d = ownRoom({ days: DAYS });
    const t = trendsFor(d.hist.rows);
    expect(trendsMove(t, 'trends:2026-01-05:labour', trendsCtx(d))).toBeNull();
    // Labor falling back is a good change: nothing to fix.
    const better = ownRoom({ days: scoreboardDays({ jump: 0.2 }) });
    const tb = trendsFor(better.hist.rows);
    const good = leaksOf(tb, trendsCtx(better)).wins.find((e) => e.s.metric === 'labour');
    expect(good).toBeTruthy();
    expect(trendsMove(tb, trendsMoveId(good.s, tb.rows), trendsCtx(better))).toBeNull();
    // Three weeks in: not enough weeks to know what usual is.
    const young = ownRoom({ days: scoreboardDays({ weeks: 3, jumpWeeks: 1 }) });
    const ty = trendsFor(young.hist.rows);
    expect(ty.w.ready).toBe(false);
    expect(trendsMove(ty, 'trends:2026-11-30:labour', trendsCtx(young))).toBeNull();
  });
});
