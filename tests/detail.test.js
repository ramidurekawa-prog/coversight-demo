import { describe, expect, it } from 'vitest';

import {
  countGaps, DETAIL_VERSION, detailFact, hourActuals, priceMoves, scheduledVsWorked, serviceActuals, seriesFromStandard, staffingExecuted,
} from '../lib/data/detail.js';
import { seriesFromOrders } from '../lib/data/forecast/series.js';
import { toExportRows } from '../lib/data/pos/canonical.js';
import { numbersOk } from '../lib/ai/sous.js';
import {
  canonicalOf, CHECKS, COUNT_LINES, DATE, INVOICE_LINES, SCHEDULED, STD_DAY, STD_DAY_UNKNOWN, TZ, WORKED,
} from './helpers/standard-rows.js';

const at = (rows, iso, hour) => rows.find((h) => h.iso === iso && h.hour === hour);
const HOURS = hourActuals({ checks: CHECKS, shifts: [...WORKED, ...SCHEDULED], tz: TZ });

describe('hour actuals from checks and shifts', () => {
  it('counts covers and sales of live checks by local hour, voids left out', () => {
    expect(DETAIL_VERSION).toBe('detail-1');
    expect(at(HOURS, DATE, 12)).toMatchObject({ covers: 5, sales: 103.5 });
    expect(at(HOURS, DATE, 18)).toMatchObject({ covers: 6, sales: 201.75 });
    // c5 was voided: only c6 counts at 7 pm.
    expect(at(HOURS, DATE, 19)).toMatchObject({ covers: 5, sales: 180.4 });
    // 00:30 the next morning belongs to Saturday's business day.
    expect(at(HOURS, DATE, 0)).toMatchObject({ covers: 2, sales: 24 });
    // An hour with staff on and no check opened: zero covers, because the day has checks.
    expect(at(HOURS, DATE, 11)).toMatchObject({ covers: 0, sales: 0 });
  });

  it('splits each shift across the hours it overlaps, worked and scheduled apart', () => {
    expect(at(HOURS, DATE, 12)).toMatchObject({ workedHours: 1, scheduledHours: 1, serversOn: 1 });
    expect(at(HOURS, DATE, 16)).toMatchObject({ workedHours: 0.5, scheduledHours: 0.5, serversOn: 0 });
    expect(at(HOURS, DATE, 18)).toMatchObject({ workedHours: 3, scheduledHours: 3, serversOn: 2 });
    // The third server went home at 9: worked 2, scheduled 3.
    expect(at(HOURS, DATE, 21)).toMatchObject({ workedHours: 2, scheduledHours: 3, serversOn: 1 });
    const worked = HOURS.reduce((s, h) => s + (h.workedHours || 0), 0);
    expect(worked).toBeCloseTo(WORKED.reduce((s, w) => s + w.hours, 0), 6);
  });

  it('unknown guests stay null, never zero; no shifts means null hours', () => {
    const rows = hourActuals({ checks: STD_DAY_UNKNOWN.checks, shifts: [], tz: TZ });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ iso: '2026-10-25', hour: 12, covers: null, sales: 55, workedHours: null, scheduledHours: null, serversOn: null });
  });

  it('serversOn is null when no worked shift has a role', () => {
    const rows = hourActuals({ checks: CHECKS, shifts: WORKED.map((w) => ({ ...w, role: null })), tz: TZ });
    expect(at(rows, DATE, 18).serversOn).toBeNull();
    expect(at(rows, DATE, 18).workedHours).toBe(3);
  });
});

describe('services', () => {
  it('splits lunch and dinner at 16:00, with the small hours in dinner', () => {
    const s = serviceActuals(HOURS);
    expect(s.map((x) => x.service)).toEqual(['lunch', 'dinner']);
    expect(s[0]).toMatchObject({ iso: DATE, covers: 5, net: 103.5, workedHours: 4, scheduledHours: 4, serversPeak: 1 });
    expect(s[1]).toMatchObject({ iso: DATE, covers: 13, net: 406.15, workedHours: 15, scheduledHours: 16, serversPeak: 2 });
  });

  it('scheduled vs worked names the missing side and never reads it as zero', () => {
    const both = scheduledVsWorked(HOURS);
    expect(both.find((x) => x.service === 'dinner')).toMatchObject({ scheduledHours: 16, workedHours: 15, overHours: -1, missing: null });
    const noSchedule = scheduledVsWorked(hourActuals({ checks: CHECKS, shifts: WORKED, tz: TZ }));
    expect(noSchedule.find((x) => x.service === 'dinner')).toMatchObject({ scheduledHours: null, workedHours: 15, overHours: null, missing: 'schedule' });
    const noClock = scheduledVsWorked(hourActuals({ checks: CHECKS, shifts: SCHEDULED, tz: TZ }));
    expect(noClock.find((x) => x.service === 'dinner')).toMatchObject({ scheduledHours: 16, workedHours: null, overHours: null, missing: 'clock-ins' });
  });
});

describe('the Covercast series from standard days', () => {
  it('equals seriesFromOrders on the same day written out as export rows', () => {
    const rows = toExportRows(canonicalOf(STD_DAY));
    const fromOrders = seriesFromOrders([{ day: DATE, orders: rows.orders, items: rows.items }]);
    const fromStd = seriesFromStandard([STD_DAY]);
    expect(fromStd.source).toBe('standard');
    for (const k of ['days', 'hours', 'quarters', 'items']) expect(fromStd[k], k).toEqual(fromOrders[k]);
    expect(fromStd.days[0]).toMatchObject({ iso: DATE, covers: 18, net: 509.65 });
  });

  it('keeps unknown covers unknown and leaves out a day with no live check', () => {
    const s = seriesFromStandard([STD_DAY_UNKNOWN, { date: '2026-10-26', tz: TZ, checks: [{ ...CHECKS[0], voided: true }] }]);
    expect(s.days).toEqual([{ iso: '2026-10-25', covers: null, net: 55, source: 'pos' }]);
    expect(s.hours[0].covers).toBeNull();
  });
});

describe('did a staffing change happen', () => {
  const dinner = { date: DATE, service: 'dinner' };
  it('reads all four states', () => {
    expect(staffingExecuted({ ...dinner, change: { servers: -1 }, baseline: { serversOn: 3 } }, HOURS)).toBe('confirmed');
    expect(staffingExecuted({ ...dinner, change: { servers: -1 }, baseline: { serversOn: 1 } }, HOURS)).toBe('contradicted');
    expect(staffingExecuted({ ...dinner, change: { servers: -1 }, baseline: { serversOn: 2 } }, HOURS)).toBe('not_seen');
    expect(staffingExecuted({ date: '2026-10-25', service: 'lunch', change: { servers: -1 }, baseline: { serversOn: 3 } }, hourActuals({ checks: STD_DAY_UNKNOWN.checks, tz: TZ }))).toBe('unknown');
  });
  it('reads worked hours within an hour', () => {
    expect(staffingExecuted({ ...dinner, change: { hours: -4 }, baseline: { workedHours: 19 } }, HOURS)).toBe('confirmed');
    expect(staffingExecuted({ ...dinner, change: { hours: -4 }, baseline: { workedHours: 15.5 } }, HOURS)).toBe('not_seen');
    expect(staffingExecuted({ ...dinner, change: { hours: -4 }, baseline: { workedHours: 12 } }, HOURS)).toBe('contradicted');
    // Nothing to compare with: unknown, not a guess.
    expect(staffingExecuted({ ...dinner, change: { hours: -4 } }, HOURS)).toBe('unknown');
  });
});

describe('prices and counts', () => {
  it('priceMoves dedupes fingerprints, keeps the day high and flags a 3% rise', () => {
    const p = priceMoves(INVOICE_LINES, { asOf: '2026-10-26' });
    expect(p.from).toBe('2026-04-29');
    const salmon = p.items.find((i) => i.item === 'Salmon');
    expect(salmon.lines).toBe(4); // fp1 twice counts once; the March line is outside the window
    expect(salmon.points).toEqual([{ day: '2026-09-01', unitCents: 1200 }, { day: '2026-09-15', unitCents: 1210 }, { day: '2026-10-20', unitCents: 1240 }]);
    expect(salmon).toMatchObject({ changeCents: 40, share: 0.033, rose: true, claim: 'Observed' });
    expect(p.items.find((i) => i.item === 'Lemons')).toMatchObject({ share: 0.017, rose: false });
    expect(p.rose).toBe(1);
    expect(p.items[0].item).toBe('Salmon');
  });

  it('countGaps compares only where both expected and on hand were counted', () => {
    expect(countGaps(COUNT_LINES)).toEqual([{ day: '2026-10-25', item: 'Salmon', unit: 'lb', expected: 20, onHand: 17, variance: -3, share: -0.15, valueCents: -3600, claim: 'Observed' }]);
  });
});

describe('the fact, and nothing when the rows are absent', () => {
  it('says service-level detail is on file, every figure from its text', () => {
    const f = detailFact(HOURS, serviceActuals(HOURS));
    expect(f).toMatchObject({ id: 'data:detail', topic: 'data' });
    expect(f.say).toBeTruthy();
    expect(f.todo).toBeTruthy();
    expect(numbersOk(f.say, f.text)).toBe(true);
    expect(f.say).not.toMatch(/—/);
  });

  it('returns null or [] for every function with no rows', () => {
    expect(hourActuals({})).toEqual([]);
    expect(hourActuals()).toEqual([]);
    expect(serviceActuals([])).toEqual([]);
    expect(scheduledVsWorked([])).toEqual([]);
    expect(seriesFromStandard([])).toBeNull();
    expect(seriesFromStandard(undefined)).toBeNull();
    expect(staffingExecuted({ date: DATE, service: 'dinner', change: { servers: -1 }, baseline: { serversOn: 3 } }, [])).toBe('unknown');
    expect(priceMoves([], { asOf: '2026-10-26' })).toBeNull();
    expect(priceMoves(INVOICE_LINES, {})).toBeNull();
    expect(countGaps([])).toBeNull();
    expect(detailFact([], [])).toBeNull();
  });
});
