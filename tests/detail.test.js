import { describe, expect, it } from 'vitest';

import {
  checksFact, countGaps, DETAIL_VERSION, detailChecks, detailFact, hourActuals, priceMoves, scheduledVsWorked, scoreFact, serviceActuals, serviceScore,
  seriesFromStandard, staffingChecks, staffingExecuted, staffingFact,
} from '../lib/data/detail.js';
import { addDays } from '../lib/data/forecast/calendar.js';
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

describe('what the brain does with the detail', () => {
  // 120 invented days: a weekly rhythm, lunch 40% of the day, and an hour of service per day with its clock-ins.
  const START = '2026-06-01';
  const isos = Array.from({ length: 120 }, (_, i) => addDays(START, i));
  const covers = (i) => 80 + ((i % 7) >= 4 ? 40 : 0) + (i % 3);
  const series = { days: isos.map((iso, i) => ({ iso, covers: covers(i), net: covers(i) * 30, source: 'pos' })), source: 'pos' };
  const services = isos.flatMap((iso, i) => [{ iso, service: 'lunch', covers: Math.round(covers(i) * 0.4) }, { iso, service: 'dinner', covers: covers(i) - Math.round(covers(i) * 0.4) }]);
  const hours = isos.slice(-30).map((iso) => ({ iso, hour: 19, covers: 30, sales: 900, workedHours: 2, scheduledHours: 2, serversOn: 2 }));

  it('scores lunch and dinner apart (Simulated) and prices staffing by the hour (Observed)', () => {
    const sc = serviceScore(series, { services, hours, rate: 10, costs: { shortHour: 40, idleHour: 20 } });
    expect(sc.claim).toBe('Simulated');
    expect(sc.services.lunch.n).toBeGreaterThanOrEqual(14);
    expect(sc.services.dinner.n).toBeGreaterThanOrEqual(14);
    // 30 covers at 10 an hour need 3 server-hours; 2 were worked: 1 short each night.
    expect(sc.staffing).toMatchObject({ claim: 'Observed', n: 30, shortHours: 30, idleHours: 0, cost: 1200 });
    const f = scoreFact(sc, 'Oakland');
    expect(f).toMatchObject({ id: 'forecast:services', topic: 'forecast', claim: 'Simulated' });
    expect(f.text).toMatch(/\(Simulated\)/);
    expect(f.text).toMatch(/\$1,200 \(Observed\)/);
    expect(numbersOk(f.say, f.text)).toBe(true);
    expect(f.todo).toBeTruthy();
    // No services and no costs: nothing.
    expect(serviceScore(series, {})).toBeNull();
    expect(scoreFact(null)).toBeNull();
  });

  it('reads staffing changes against the clock-ins, evidence only', () => {
    const t = (approvalId, evidence, status = 'done') => ({ id: approvalId, title: 'Change', approvalId, status, evidence });
    const rows = staffingChecks([
      t(`shift:${DATE}:dinner:add:server-1700:1700`, { schedule: { servers: 1 } }),
      t(`shift:${DATE}:dinner:end:server-1700:2000`, { change: { minutes: 30 } }), // under the hour the clock-ins can tell apart
      t(`shift:${DATE}:dinner:end:server-1700:2000`, { change: { minutes: 120 } }), // one hour less, two planned
      t(`shift:${DATE}:dinner:add:server-1700:1700`, { schedule: { servers: 1 } }, 'cancelled'),
      t('price:dish:12', {}),
    ], HOURS);
    expect(rows.map((r) => r.state)).toEqual(['confirmed', 'unknown', 'not_seen']);
    const f = staffingFact(rows);
    expect(f).toMatchObject({ id: 'labor:executed', topic: 'labor' });
    expect(numbersOk(f.say, f.text)).toBe(true);
    expect(staffingFact(rows.filter((r) => r.state === 'unknown'))).toBeNull();
    expect(staffingChecks(rows, [])).toEqual([]);
  });

  it('flags days the stored rows question, never ones already left out', () => {
    const s = { days: [{ iso: '2026-10-20', covers: 200, net: 5600 }, { iso: '2026-10-21', covers: 180, net: 4040 }, { iso: '2026-10-22', covers: 190, net: 4500 }] };
    const std = [
      { date: '2026-10-20', source: 'toast', revision: 1, totals: { netCents: 560000, guests: 200 }, gaps: [], builtAt: '2026-10-21T10:00:00Z' },
      { date: '2026-10-21', source: 'toast', revision: 1, totals: { netCents: 380000, guests: 180 }, gaps: [], builtAt: '2026-10-22T10:00:00Z' },
      { day: '2026-10-22', source: 'square', revision: 1, totals: { netCents: 450000, guests: null }, gaps: ['guests'], builtAt: '2026-10-23T10:00:00Z' },
    ];
    const flags = detailChecks(s, { std, asOf: '2026-10-24' });
    expect(flags).toEqual([{ iso: '2026-10-21', reasons: ['disagrees'] }, { iso: '2026-10-22', reasons: ['partial'] }]);
    expect(detailChecks(s, { std, asOf: '2026-10-24', blocked: ['2026-10-22'] })).toEqual([{ iso: '2026-10-21', reasons: ['disagrees'] }]);
    const f = checksFact(flags);
    expect(f).toMatchObject({ id: 'data:detail-checks', topic: 'data' });
    expect(numbersOk(f.say, f.text)).toBe(true);
    expect(detailChecks(s, {})).toEqual([]);
    expect(checksFact([])).toBeNull();
  });

  it('takes Date objects as the database gives them', () => {
    const asDates = CHECKS.map((c) => ({ ...c, openedAt: new Date(c.openedAt) }));
    expect(hourActuals({ checks: asDates, tz: TZ }).map((h) => h.covers)).toEqual(hourActuals({ checks: CHECKS, tz: TZ }).map((h) => h.covers));
  });
});
