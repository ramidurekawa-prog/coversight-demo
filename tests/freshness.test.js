import { describe, expect, test } from 'vitest';

import { behind, dataThrough, freshness } from '../lib/data/freshness.js';
import { deriveRoom } from '../lib/data/model.js';
import { SEED } from '../lib/data/seed.js';
import { sousFacts } from '../lib/ai/sous.js';

const days = (from, n, extra = {}) => Array.from({ length: n }, (_, i) => ({ date: new Date(Date.parse(`${from}T12:00:00Z`) + i * 864e5).toISOString().slice(0, 10), sales: 1000, ...extra }));

describe('what each figure is complete through', () => {
  test('typed days: sales, guests and labor each have their own last day; a closed day counts as known', () => {
    const room = { days: [...days('2026-12-01', 6, { covers: 40 }), { date: '2026-12-07', sales: 900 }, { date: '2026-12-08', sales: 0, closed: true }] };
    const t = dataThrough(room, { days: { at: '2026-12-09T15:00:00Z' } });
    expect(t.sales).toMatchObject({ through: '2026-12-08', source: 'Typed in by day', at: '2026-12-09T15:00:00Z' });
    expect(t.guests.through).toBe('2026-12-08');
    expect(t.labor).toBeUndefined();
    const rows = freshness(t, '2026-12-09');
    expect(rows.find((r) => r.k === 'sales').state).toBe('current');
    expect(rows.find((r) => r.k === 'labor').state).toBe('none');
  });

  test('a figure missing last night is behind, with the days counted', () => {
    const t = dataThrough({ days: days('2026-12-01', 5, { covers: 40, labor_cost: 300 }) });
    const rows = freshness(t, '2026-12-09');
    const late = behind(rows);
    expect(late.map((r) => r.k)).toEqual(['sales', 'guests', 'labor']);
    expect(late[0].missing).toBe(3);
    expect(late[0].say).toMatch(/Sales complete through Sat, Dec 5: 3 days missing/);
  });

  test('a Toast export reads through its last day; labor only with time entries', () => {
    const t = dataThrough({ fromToast: { end: '2026-12-08', files: ['orders'] } }, { toast: { at: '2026-12-09T08:00:00Z' } });
    expect(t.sales.through).toBe('2026-12-08');
    expect(t.labor).toBeUndefined();
  });

  test('the sample has no reading (it runs on its own week), so Sous adds no fact', () => {
    const d = deriveRoom(SEED, 'oakland');
    expect(d.dataThrough).toEqual({});
    expect(sousFacts(d).some((f) => f.id === 'data-through')).toBe(false);
  });

  test('Sous says the same missing days as the page', () => {
    const d = deriveRoom(SEED, 'oakland');
    const own = { ...d, dataThrough: dataThrough({ days: days('2026-12-01', 5, { covers: 40 }) }) };
    const f = sousFacts(own, { now: Date.parse('2026-12-09T20:00:00Z') }).find((x) => x.id === 'data-through');
    expect(f.text).toMatch(/Sales complete through Sat, Dec 5: 3 days missing/);
    expect(f.say).toMatch(/3 days missing/);
    expect(f.todo).toBe('Add the missing days on the Data page.');
  });

  test('a weekday the room never opens is not a missing day', () => {
    // Four weeks of days, never a Monday (Dec 7 2026 is a Monday); the last one in is Sun Dec 6.
    const rows = days('2026-11-09', 28, { covers: 40 }).filter((r) => new Date(`${r.date}T12:00:00Z`).getUTCDay() !== 1);
    const t = dataThrough({ days: rows });
    expect(t.closedWeekdays).toEqual([1]);
    // On Tuesday Dec 8, last night was the Monday it is always shut: nothing is missing.
    expect(freshness(t, '2026-12-08').find((r) => r.k === 'sales')).toMatchObject({ state: 'current', missing: 0 });
    // On Wednesday Dec 9, Tuesday is missing: one day, not two.
    expect(freshness(t, '2026-12-09').find((r) => r.k === 'sales')).toMatchObject({ state: 'behind', missing: 1 });
  });

  test('under three weeks of days, no weekday is assumed closed', () => {
    const t = dataThrough({ days: days('2026-12-01', 6) });
    expect(t.closedWeekdays).toBeUndefined();
  });

  test('a Toast export brings its own open weekdays', () => {
    const t = dataThrough({ fromToast: { end: '2026-12-06', files: ['orders'], openWeekdays: [0, 2, 3, 4, 5, 6] } });
    expect(freshness(t, '2026-12-08').find((r) => r.k === 'sales').state).toBe('current');
  });

  test('a failed Toast sync is said even before a day goes missing', () => {
    const t = dataThrough({ fromToast: { end: '2026-12-08', files: ['orders', 'time'] }, toastSync: { failing: true, at: '2026-12-09T09:00:00Z' } });
    const rows = freshness(t, '2026-12-09');
    const sales = rows.find((r) => r.k === 'sales');
    expect(sales).toMatchObject({ state: 'failing', missing: 0 });
    expect(sales.say).toMatch(/complete through Tue, Dec 8\. The last Toast sync failed/);
    expect(behind(rows).map((r) => r.k)).toEqual(['sales', 'guests', 'labor']);
    // A figure from typed days is not tied to the Toast sync.
    const typed = freshness(dataThrough({ days: days('2026-12-01', 8), toastSync: { failing: true } }), '2026-12-09');
    expect(typed.find((r) => r.k === 'sales').state).toBe('current');
  });
});


describe('the late figures, said together', () => {
  test('says figures that stop on the same day once, and keeps a failed sync’s own words', async () => {
    const { sayTogether, freshness } = await import('../lib/data/freshness.js');
    const t = { through: '2026-10-24', at: null, source: 'Toast' };
    const rows = freshness({ sales: t, guests: t, labor: t }, '2026-12-09').filter((r) => r.state === 'behind');
    expect(sayTogether(rows)).toBe('Sales, guests and labor complete through Sat, Oct 24: 45 days missing.');
    const two = freshness({ sales: t, labor: { ...t, through: '2026-12-01' } }, '2026-12-09').filter((r) => r.state === 'behind');
    expect(sayTogether(two)).toBe(two.map((r) => r.say).join(' '));
  });
});
