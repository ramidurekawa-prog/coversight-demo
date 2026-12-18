import { describe, expect, it } from 'vitest';

import { addDays, planTotals, serviceRecap, dayOfDate, dayOutlook, hourRows, mealOf, slotRows, toCsv, bandSpread, calibratedBand, clockLabel, clockMinutes, cutApprovalId, cutExecution, fencesOf, isCutFor, lastOrderAt, liveNight, localNow, manualNight, pacing, serviceCall, serviceHealth, servicePlan, serversOn, serverStarts, payCheck, serviceWindow, slotCovers, needsFrom, tonightRows } from '../lib/data/page/service.js';
import { rulesFor } from '../lib/data/pay-rules.js';

const hours = (day, rows) => rows.flatMap(([hour, covers, servers]) => [0, 1, 2, 3].map((week) => ({ week, day, hour, covers, servers })));
// 24+ busy hours so the room's pace can be measured; Thursday has a spare server from 8 pm.
const room = (thu) => ({ levers: { wage: 20, serviceHours: [...hours('Fri', [[17, 20, 4], [18, 24, 4], [19, 24, 4], [20, 20, 4], [21, 16, 4], [22, 12, 4]]), ...hours('Thu', thu)] } });
const THU = [[17, 12, 4], [18, 20, 4], [19, 20, 4], [20, 8, 4], [21, 6, 4]];

describe('Service: clocks and fences', () => {
  it('reads the fence clock the Fences page saves', () => {
    expect(clockMinutes('8:30 pm')).toBe(20 * 60 + 30);
    expect(clockMinutes('12:00 am')).toBe(0);
    expect(clockMinutes('9 pm')).toBe(21 * 60);
    expect(clockMinutes('nonsense')).toBeNull();
    expect(clockLabel(20 * 60)).toBe('8 pm');
    expect(clockLabel(19 * 60 + 45)).toBe('7:45 pm');
    expect(fencesOf(null)).toEqual({ minDinner: 4, minAny: 3, cutBy: 20 * 60 + 30 });
    expect(fencesOf({ version: 2, f: { minDinner: 3, minAny: 2, cutBy: '9:00 pm' } })).toEqual({ minDinner: 3, minAny: 2, cutBy: 21 * 60 });
  });

  it('knows tonight in the restaurant’s own zone', () => {
    const at = new Date('2026-10-30T02:10:00Z');
    expect(localNow(at, 'America/Los_Angeles')).toEqual({ date: '2026-10-29', day: 'Thu', minutes: 19 * 60 + 10 });
    expect(localNow(at, 'America/New_York')).toEqual({ date: '2026-10-29', day: 'Thu', minutes: 22 * 60 + 10 });
    expect(localNow(at, 'Not/AZone').date).toBe('2026-10-29');
  });

  it('gives each night its own approval, so next week isn’t last week’s task', () => {
    expect(cutApprovalId('2026-10-29', 20 * 60)).toBe('cut:2026-10-29:20:00');
    expect(isCutFor('cut:2026-10-29:20:00', '2026-10-29')).toBe(true);
    expect(isCutFor('cut:Thu:20', '2026-10-29')).toBe(false);
  });
});

describe('Service: tonight’s plan', () => {
  it('suggests one fewer server from the first hour every later hour had a spare', () => {
    const p = servicePlan(room(THU), 'Thu', { f: { minDinner: 3, cutBy: '9:00 pm' } });
    expect(p.rate).toBeGreaterThan(0);
    expect(p.cutFrom).toBe(20);
    expect(p.blocked).toBeNull();
    expect(p.idleHours).toBe(2);
  });

  it('holds when a fence says no: fewest servers on dinner, or past the latest cut', () => {
    const floor = servicePlan(room(THU), 'Thu', { f: { minDinner: 4, cutBy: '9:00 pm' } });
    expect(floor.cutFrom).toBeNull();
    expect(floor.blocked.why).toBe('floor');
    expect(floor.spareFrom).toBe(20);
    const late = servicePlan(room(THU), 'Thu', { f: { minDinner: 3, cutBy: '7:30 pm' } });
    expect(late.cutFrom).toBeNull();
    expect(late.blocked.why).toBe('late');
  });

  it('says nothing without servers or a measured pace', () => {
    expect(servicePlan(room(THU), 'Mon', null)).toBeNull();
    expect(servicePlan({ levers: {} }, 'Thu', null)).toBeNull();
  });
});

const order = (day, hhmm, guests, voided = false) => ({ Opened: `${day} ${hhmm}:00`, '# of Guests': String(guests), Voided: voided ? 'true' : 'false' });

describe('Service: live pacing', () => {
  it('counts covers per 15 minutes, skipping voids and other days', () => {
    const win = { start: 17 * 60, end: 18 * 60, slots: 4 };
    const rows = [order('2026-10-29', '17:05', 2), order('2026-10-29', '17:14', 3), order('2026-10-29', '17:20', 4, true), order('2026-10-29', '17:50', 1), order('2026-10-28', '17:05', 9)];
    expect(slotCovers(rows, '2026-10-29', win)).toEqual([5, 0, 0, 1]);
  });

  it('stretches the window to the room’s own late hours', () => {
    const w = serviceWindow([{ day: '2026-10-22', orders: [order('2026-10-22', '22:40', 2)] }]);
    expect(w).toEqual({ start: 17 * 60, end: 23 * 60, slots: 24 });
  });

  it('counts servers clocked in now, not cooks and not those who left', () => {
    const t = (job, inAt, out) => ({ Employee: `${job}${inAt}`, 'Job Title': job, 'In Date': `2026-10-29 ${inAt}:00`, 'Out Date': out ? `2026-10-29 ${out}:00` : '' });
    expect(serversOn([t('Server', '16:00'), t('Server', '16:30', '19:00'), t('Line Cook', '16:00'), t('Captain', '17:00')], '2026-10-29', 19 * 60 + 15)).toBe(2);
  });

  it('narrows the band as service goes on', () => {
    expect(bandSpread(0, 20)).toBeCloseTo(0.4);
    expect(bandSpread(20, 20)).toBeCloseTo(0.1);
    expect(bandSpread(10, 20)).toBeLessThan(bandSpread(4, 20));
    expect(pacing({ comp: [4, 4, 4, 4], actual: [3, 3], now: 2 })).toMatchObject({ so: 6, cmp: 8, pace: -25 });
  });

  const win = { start: 17 * 60, end: 22 * 60, slots: 20 };
  const comp = [3, 4, 5, 6, 7, 8, 8, 9, 9, 8, 7, 6, 5, 4, 4, 3, 2, 2, 1, 1];
  const band = { spread: 0.15, nights: 4, calibrated: true };
  const fences = { f: { minDinner: 3, cutBy: '9:00 pm' } };
  const call = (over) => serviceCall({ comp, win, rate: 6, wage: 20, fences, band, serversNow: 5, ...over });

  it('suggests a release only when every check passes, and values it as potential wages', () => {
    const slow = call({ actual: comp.slice(0, 10).map((c) => c * 0.6), now: 10 });
    expect(slow.mode).toBe('cut');
    expect(slow.at).toBe(19 * 60 + 45);
    expect(slow.value).toBe(Math.round(2.25 * 20));
    expect(slow.checks.filter((c) => c.ok === false)).toEqual([]);
    // Reservations and sections can't be read from Toast: always shown as the manager's to check.
    expect(slow.checks.filter((c) => c.ok === null).map((c) => c.key)).toEqual(['reservations', 'roles']);
    expect(serviceHealth(slow).text).toBe('Staffing may be above current demand.');
    expect(call({ actual: comp.slice(0, 10).map((c) => c * 0.6), now: 10, wage: null }).value).toBeNull();
  });

  it('never suggests a cut when demand is higher than expected', () => {
    const busy = call({ actual: comp.slice(0, 10).map((c) => c * 1.4), now: 10 });
    expect(busy.mode).toBe('quiet');
    expect(busy.checks.find((c) => c.key === 'demand').ok).toBe(false);
    expect(serviceHealth(busy).text).toBe('Demand is higher than expected.');
    expect(serviceHealth(call({ actual: comp.slice(0, 10), now: 10 })).text).toBe('Service is on track.');
  });

  it('holds the minimum staffing fence whatever the demand', () => {
    const r = call({ actual: comp.slice(0, 10).map(() => 0), now: 10, serversNow: 3 });
    expect(r).toMatchObject({ mode: 'quiet', why: 'floor' });
    expect(r.checks.find((c) => c.key === 'floor').ok).toBe(false);
  });

  it('pauses live suggestions on stale data, before the first hour, past the fence, without clock-ins, or on an uncalibrated band', () => {
    const slow = { actual: comp.slice(0, 10).map((c) => c * 0.6), now: 10 };
    expect(call({ ...slow, stale: true }).mode).toBe('stale');
    expect(serviceHealth(call({ ...slow, stale: true })).text).toBe('Data is too old for a live recommendation.');
    expect(call({ actual: [3, 3], now: 2 }).mode).toBe('early');
    expect(call({ actual: comp.slice(0, 18).map(() => 0), now: 18 }).mode).toBe('late');
    expect(call({ ...slow, serversNow: null }).mode).toBe('unknown');
    expect(call({ ...slow, band: { spread: 0.15, nights: 2, calibrated: false } })).toMatchObject({ mode: 'wait', why: 'history' });
  });

  it('waits while one fewer is fine at the forecast but not at the band’s top', () => {
    const r = call({ actual: comp.slice(0, 10).map((c) => c * 0.8), now: 10, band: { spread: 0.6, nights: 4, calibrated: true }, serversNow: 4, fences: { f: { minDinner: 1, cutBy: '9:00 pm' } }, rate: 10 });
    expect(r.mode).toBe('wait');
    expect(r.needTop).toBeGreaterThan(r.needMid);
  });

  it('sizes the band from how far off the forecast was on the room’s own nights', () => {
    const steady = [comp, comp, comp, comp];
    expect(calibratedBand(steady, 8)).toMatchObject({ spread: 0.05, nights: 4, calibrated: true });
    const wobbly = [comp, comp.map((c) => c * 1.3), comp.map((c, i) => (i >= 8 ? c * 0.5 : c)), comp];
    const b = calibratedBand(wobbly, 8);
    expect(b.spread).toBeGreaterThan(0.2);
    expect(calibratedBand([comp, comp], 8).calibrated).toBe(false);
    const p = pacing({ comp, actual: comp.slice(0, 8), now: 8, spread: 0.2 });
    expect(p.range[0]).toBeLessThan(p.remaining);
    expect(p.range[1]).toBeGreaterThan(p.remaining);
  });

  it('confirms a release from clock-ins, never from a ticked task, and flags a guardrail breach', () => {
    const t = (n, out) => Array.from({ length: n }, (_, i) => ({ Employee: `S${i}`, 'Job Title': 'Server', 'In Date': '2026-10-29 16:00:00', 'Out Date': i === 0 && out ? `2026-10-29 ${out}:00` : '' }));
    const cut = { at: 20 * 60, before: 5 };
    expect(cutExecution({ cut, time: t(5), date: '2026-10-29', nowMin: 19 * 60 + 30, needTop: 4 }).state).toBe('awaiting');
    expect(cutExecution({ cut, time: t(5), date: '2026-10-29', nowMin: 20 * 60 + 15, needTop: 4 }).state).toBe('not-seen');
    expect(cutExecution({ cut, time: t(5, '20:00'), date: '2026-10-29', nowMin: 20 * 60 + 15, needTop: 4 }).state).toBe('confirmed');
    expect(cutExecution({ cut, time: t(5, '20:00'), date: '2026-10-29', nowMin: 20 * 60 + 15, needTop: 5 }).state).toBe('breach');
    expect(cutExecution({ cut, time: [], date: '2026-10-29', nowMin: 20 * 60 + 15, needTop: 4 }).state).toBe('unconfirmed');
  });

  it('reads the data watermark from the latest order, not the pull time', () => {
    expect(lastOrderAt([order('2026-10-29', '18:05', 2), order('2026-10-29', '18:40', 2), order('2026-10-29', '18:50', 2, true)], '2026-10-29')).toBe(18 * 60 + 40);
    expect(lastOrderAt([], '2026-10-29')).toBeNull();
  });

  it('marks the night stale when orders stop arriving mid-service', () => {
    const past = ['2026-10-22', '2026-10-15', '2026-10-08'].map((d) => ({ day: d, orders: Array.from({ length: 40 }, (_, i) => order(d, `${17 + Math.floor(i / 10)}:${String((i % 10) * 6).padStart(2, '0')}`, 2)) }));
    const flowing = { day: '2026-10-29', orders: Array.from({ length: 20 }, (_, i) => order('2026-10-29', `${17 + Math.floor(i / 10)}:${String((i % 10) * 6).padStart(2, '0')}`, 2)), time: [] };
    expect(liveNight({ today: flowing, comparable: past, nowMin: 19 * 60, rate: 6 }).stale).toBe(false);
    const stopped = { ...flowing, orders: flowing.orders.slice(0, 5) }; // last order 17:24
    const n = liveNight({ today: stopped, comparable: past, nowMin: 19 * 60, rate: 6 });
    expect(n.stale).toBe(true);
    expect(n.call.mode).toBe('stale');
    expect(n.dataThrough).toBe(17 * 60 + 24);
  });

  it('needs two comparable nights before pacing live', () => {
    const today = { day: '2026-10-29', orders: [order('2026-10-29', '17:10', 4)], time: [] };
    const one = [{ day: '2026-10-22', orders: [order('2026-10-22', '17:10', 4)] }];
    expect(liveNight({ today, comparable: one, nowMin: 18 * 60, rate: 6 })).toBeNull();
    const two = [...one, { day: '2026-10-15', orders: [order('2026-10-15', '17:10', 2)] }];
    const n = liveNight({ today, comparable: two, nowMin: 18 * 60, rate: 6 });
    expect(n.comp[0]).toBe(3);
    expect(n.actual).toHaveLength(4);
    expect(n.call.serversNow).toBeNull();
  });
});

describe('manualNight (no live feed)', () => {
  const plan = { hours: [{ hour: 17, covers: 20, peak: 30, need: 3 }, { hour: 18, covers: 40, peak: 50, need: 4 }] };
  it('compares a hand count with the typical and busiest pace so far', () => {
    const r = manualNight({ plan, covers: 38, servers: 4, atMin: 18 * 60 + 30 });
    expect(r.typical).toBe(40); expect(r.busiest).toBe(55); expect(r.label).toBe('On track'); expect(r.staff).toBe('right');
  });
  it('flags busier than any recent week and short staffing', () => {
    const r = manualNight({ plan, covers: 70, servers: 3, atMin: 18 * 60 + 30 });
    expect(r.tone).toBe('warn'); expect(r.staff).toBe('short');
  });
  it('refuses a bad count', () => { expect(manualNight({ plan, covers: -1, servers: null, atMin: 1100 })).toBeNull(); });
});

describe('lunch, dinner and the full day', () => {
  it('runs the plan on Covercast when it has the day: its covers, range and servers, the floor history kept', () => {
    const cc = { covers: 70, low: 60, high: 80, rangeFrom: 'service', drivers: { items: [] }, hours: [11, 12, 13, 14].map((hour) => ({ hour, covers: 10, low: 8, high: 12, serversPlan: 1 })) };
    const p = servicePlan(room, 'Tue', null, 'lunch', cc);
    expect(p.engine.name).toBe('Covercast');
    expect(p.hours.map((h) => [h.covers, h.peak, h.low, h.need, h.servers])).toEqual(Array(4).fill([10, 12, 8, 1, 3]));
    expect(servicePlan(room, 'Tue', null, 'lunch').engine).toBeNull();
  });
  it('paces a live service on Covercast’s curve when given one', () => {
    const win = { start: 17 * 60, end: 18 * 60, slots: 4 };
    const old = serviceCall({ comp: [5, 5, 5, 5], actual: [4, 4], now: 2, win, serversNow: 3, rate: 10, fences: null });
    const cc = serviceCall({ comp: [5, 5, 5, 5], actual: [4, 4], now: 2, win, serversNow: 3, rate: 10, fences: null, covercast: { service: 'dinner', tuned: { kappa: 0.4, q: [0.9, 1.1] } } });
    expect(cc.band.from).toBe('Covercast');
    expect(Math.abs(cc.pace)).toBeLessThan(Math.abs(old.pace));
    expect(cc.trust).toBeGreaterThan(0);
  });
  it('looks back on a finished service: idle server-hours from its own counts', () => {
    const plan = { rate: 10, hours: [{ hour: 11, covers: 8, servers: 3 }, { hour: 12, covers: 20, servers: 3 }] };
    const r = serviceRecap({ plan, slots: [2, 2, 2, 2, 5, 5, 5, 5], start: 11 * 60, servers: 3, wage: 20 });
    expect(r).toMatchObject({ guests: 28, usual: 28, pace: 0, idleHours: 3, idleCost: 60, peakNeed: 2, busiest: 12 });
    expect(serviceRecap({ plan, slots: [], start: 660, servers: 3 })).toBeNull();
    expect(serviceRecap({ plan, slots: [1], start: 660, servers: 3 }).idleCost).toBeNull();
  });
  it('never counts a server your own minimum keeps on as idle or needed less', () => {
    const plan = { rate: 10, hours: [{ hour: 11, covers: 8, servers: 3, floor: 3 }, { hour: 12, covers: 20, servers: 3, floor: 3 }] };
    const r = serviceRecap({ plan, slots: [2, 2, 2, 2, 5, 5, 5, 5], start: 11 * 60, servers: 3, wage: 20 });
    expect(r).toMatchObject({ idleHours: 0, idleCost: 0, peakNeed: 3, peakByRule: true, shortHours: 0 });
    const rows = hourRows({ hours: [{ hour: 20, covers: 10, peak: 12, servers: 5, need: 2, floor: 4, weeks: 4 }, { hour: 21, covers: 6, peak: 8, servers: 3, need: 1, floor: 4, weeks: 4 }] });
    expect(rows.map((r) => [r.need, r.demand, r.byRule, r.spare, r.short])).toEqual([[4, 2, true, 1, 0], [4, 1, true, 0, 0]]);
  });
  it('gives a service one total and one range, whoever reads it', () => {
    const hours = [{ hour: 18, covers: 40, peak: 46 }, { hour: 19, covers: 50, peak: 58 }];
    expect(planTotals({ hours })).toEqual({ covers: 90, low: null, high: 104, from: 'history' });
    // Covercast's service range (80–110 on 95) scaled to the hours the chart draws (90), not the sum of each hour's top.
    expect(planTotals({ hours, engine: { covers: 95, low: 80, high: 110 } })).toEqual({ covers: 90, low: 76, high: 104, from: 'Covercast' });
    expect(dayOutlook({ lunch: null, dinner: { hours, weeks: 4, engine: { covers: 95, low: 80, high: 110 } } })).toMatchObject({ usual: 90, busiest: 104 });
    expect(planTotals(null)).toBeNull();
  });
  const room = { levers: { serviceHours: [
    ...[0, 1, 2, 3].flatMap((week) => [[11, 20, 3], [12, 30, 3], [13, 22, 3], [14, 8, 3]].map(([hour, covers, servers]) => ({ week, day: 'Tue', hour, covers, servers }))),
    ...[0, 1, 2, 3].flatMap((week) => [[17, 20, 5], [18, 40, 5], [19, 44, 5], [20, 24, 5], [21, 10, 5]].map(([hour, covers, servers]) => ({ week, day: 'Tue', hour, covers, servers }))),
  ] } };
  it('plans each service on its own hours', () => {
    const lunch = servicePlan(room, 'Tue', null, 'lunch');
    const dinner = servicePlan(room, 'Tue', null, 'dinner');
    expect(lunch.hours.map((h) => h.hour)).toEqual([11, 12, 13, 14]);
    expect(dinner.hours.map((h) => h.hour)).toEqual([17, 18, 19, 20, 21]);
    expect(lunch.meal).toBe('lunch');
    const o = dayOutlook({ lunch, dinner });
    expect(o.usual).toBe(80 + 138);
    expect(o.services).toBe(2);
  });
  it('a service with no history is missing, never zero', () => {
    const o = dayOutlook({ lunch: null, dinner: servicePlan(room, 'Tue', null, 'dinner') });
    expect(o.lunch).toBeNull();
    expect(o.usual).toBe(138);
    expect(servicePlan(room, 'Wed', null, 'lunch')).toBeNull();
  });
  it('hour rows carry spare, short and guests per server', () => {
    const rows = hourRows(servicePlan(room, 'Tue', null, 'dinner'));
    expect(rows).toHaveLength(5);
    for (const r of rows) { expect(Number.isFinite(r.perServer)).toBe(true); expect(r.spare * r.short).toBe(0); }
  });
  it('the lunch window stays inside lunch', () => {
    const orders = [{ Opened: '2026-10-20 10:40:00', '# of Guests': '2' }, { Opened: '2026-10-20 18:10:00', '# of Guests': '4' }];
    const w = serviceWindow([{ day: '2026-10-20', orders }], 'lunch');
    expect(w.start).toBe(10 * 60);
    expect(w.end).toBe(15 * 60);
    expect(slotCovers(orders, '2026-10-20', w).reduce((a, b) => a + b, 0)).toBe(2);
  });
  it('15-minute rows split served from expected, and CSV quotes what needs it', () => {
    const r = slotRows({ comp: [2, 4, 4, 2], actual: [3, 5], now: 2, factor: 1.25, spread: 0.2, start: 17 * 60 });
    expect(r[0].served).toBe(3);
    expect(r[0].expected).toBeNull();
    expect(r[2]).toMatchObject({ served: null, expected: 5, low: 4, high: 6 });
    expect(toCsv([{ a: 'x,y', b: null }])).toBe('a,b\n"x,y",');
    expect(dayOfDate('2026-10-27')).toBe('Tue');
    expect(addDays('2026-10-31', 1)).toBe('2026-11-01');
    expect(mealOf(12)).toBe('lunch');
    expect(mealOf(17)).toBe('dinner');
  });
});

describe('every hour carries now, Coversight’s call and the target', () => {
  it('the call is one server fewer from the cut on, never below the minimum, and the same as now before it', () => {
    const rows = hourRows({ cutFrom: 21, hours: [{ hour: 20, covers: 12, peak: 14, servers: 5, need: 3, floor: 3, weeks: 4 }, { hour: 21, covers: 8, peak: 9, servers: 5, need: 2, floor: 3, weeks: 4 }, { hour: 22, covers: 4, peak: 5, servers: 3, need: 1, floor: 3, weeks: 4 }] });
    expect(rows.map((r) => r.call)).toEqual([5, 4, 3]);
    expect(rows.map((r) => r.changed)).toEqual([false, true, false]);
    expect(rows[1].callPerServer).toBe(2);
    expect(rows.map((r) => r.need)).toEqual([3, 3, 3]);
  });
  it('with no cut, the call is the floor as it is', () => {
    const rows = hourRows({ cutFrom: null, hours: [{ hour: 20, covers: 10, peak: 12, servers: 4, need: 2, floor: 3, weeks: 4 }] });
    expect(rows[0].call).toBe(4);
    expect(rows[0].changed).toBe(false);
  });
});

describe('tonight, hour by hour: one source for the Staffing and Performance charts', () => {
  const start = 17 * 60, comp = Array(20).fill(4), actual = Array(8).fill(4);
  const L = { comp, actual, now: 8, start, end: start + 20 * 15, factor: 1, spread: 0.2, serversNow: 5, floor: 3, mode: 'cut', at: 20 * 60 };
  const rate = 5;
  const rows = tonightRows({ L, rate, floor: 3 });
  it('reads the servers on tonight, never a usual night; hours already over need their own clock-ins', () => {
    expect(rows.filter((r) => !r.past).every((r) => r.on === 5)).toBe(true);
    expect(rows.filter((r) => r.past).every((r) => r.on == null && !r.known && r.perServer == null)).toBe(true);
    const clocked = tonightRows({ L: { ...L, onByHour: { 17: 3 } }, rate, floor: 3 });
    expect(clocked.find((r) => r.hour === 17)).toMatchObject({ on: 3, known: true });
  });
  it('needed from the send-home on is the same number the page shows', () => {
    const { needTop } = needsFrom({ comp, factor: 1, spread: 0.2, fromMin: L.at, win: { start, end: L.end }, rate });
    expect(Math.max(...rows.filter((r) => r.hour >= 20).map((r) => r.need))).toBe(Math.max(needTop, 3));
  });
  it('the call is one fewer from the send-home hour, never below the minimum', () => {
    expect(rows.filter((r) => r.hour < 20).every((r) => !r.changed)).toBe(true);
    expect(rows.filter((r) => r.hour >= 20).every((r) => r.call === 4)).toBe(true);
    const tight = tonightRows({ L: { ...L, serversNow: 3 }, rate, floor: 3 });
    expect(tight.filter((r) => r.known).every((r) => r.call >= 3)).toBe(true);
  });
  it('guests per server uses the same guests before and after the call', () => {
    const r = rows.find((x) => x.changed);
    expect(r.callPerServer).toBeCloseTo(r.guests / r.call, 1);
    expect(r.perServer).toBeCloseTo(r.guests / r.on, 1);
  });
  it('gives nothing without a pace or a count', () => {
    expect(tonightRows({ L, rate: null })).toEqual([]);
    expect(tonightRows({ L: { ...L, serversNow: null }, rate })).toEqual([]);
  });
});

describe('pay owed for sending someone home', () => {
  const win = { start: 17 * 60, end: 22 * 60, slots: 20 };
  const comp = Array(20).fill(2);
  const ca = rulesFor({ state: 'CA', city: 'Oakland' });
  const base = { comp, actual: Array(8).fill(1), now: 8, win, rate: 6, wage: 20, fences: null, band: { spread: 0.1, calibrated: true }, serversNow: 5 };
  it('is cleared from clock-ins only when the first server in has worked four hours', () => {
    const c = serviceCall({ ...base, law: ca, starts: [15 * 60, 17 * 60] });
    const pay = c.checks.find((x) => x.key === 'pay');
    expect(pay.ok).toBe(true);
    expect(pay.note).toMatch(/confirm with payroll/);
  });
  it('is the manager’s to check otherwise, and never changes the call', () => {
    const c = serviceCall({ ...base, law: ca, starts: [17 * 60] });
    const pay = c.checks.find((x) => x.key === 'pay');
    expect(pay.ok).toBeNull();
    expect(pay.note).toMatch(/half their scheduled shift/);
    expect(c.mode).toBe(serviceCall(base).mode);
  });
  it('says nothing where the state has no reporting-time rule', () => {
    expect(serviceCall({ ...base, law: rulesFor({ state: 'TX' }), starts: [17 * 60] }).checks.some((x) => x.key === 'pay')).toBe(false);
    expect(serviceCall({ ...base, law: rulesFor({ state: 'PR' }), starts: [17 * 60] }).checks.some((x) => x.key === 'pay')).toBe(false);
    expect(payCheck(null, [0], 600)).toBeNull();
  });
  it('reads when each server on the floor clocked in', () => {
    const time = [
      { Employee: 'A', 'Job Title': 'Server', 'In Date': '2026-10-27 15:00:00', 'Out Date': '' },
      { Employee: 'B', 'Job Title': 'Server', 'In Date': '2026-10-27 17:00:00', 'Out Date': '' },
      { Employee: 'C', 'Job Title': 'Cook', 'In Date': '2026-10-27 14:00:00', 'Out Date': '' },
    ];
    expect(serverStarts(time, '2026-10-27', 19 * 60)).toEqual([15 * 60, 17 * 60]);
  });
});
