// A manual-only group (no register connection; a blank real group, as
// OWN_DATA_GROUPS creates) runs a test on figures it typed in by the day.
// The lever figures ride on "Daily sales and labor": each whole week of days
// becomes one of the room's own weeks, read by the same weekly reader and
// closed by the same windowState as every other lane. A reading that is
// missing makes the test wait and book nothing (decision D1); a result with
// no comparison group is before/after: shown, never billed (decision D3).
import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { billable } from '../lib/data/billing.js';
import { weeklySeries } from '../lib/data/readers.js';
import type { Db } from '../server/db/client';
import { checkpoints, testWindows, users } from '../server/db/schema';
import { loadDataset } from '../server/dataset';
import { commitChecked } from '../server/page/inputs';
import { listWindows, runProofLoop, startWindow } from '../server/proof';
import { createOwnOrg } from '../server/team';
import { freshDb } from './helpers/db';

// These tests start windows on data that arrived just now; the free shadow month's gate is held in tests/proof-safeguards.test.ts.
vi.mock('../server/billing', async (orig) => ({ ...(await orig<typeof import('../server/billing')>()), refuseInShadow: async () => {} }));

let db: Db;
let v: { orgId: string; userId: string; role: 'owner'; rooms: null };
const R = 'harbor-grill';
const iso = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const at = (d: string) => Date.parse(`${d}T00:00:00Z`);
type Day = Record<string, unknown>;
/** $1,000, 50 guests, $300 of labor over 15 hours ($20 an hour) a day; 60 overtime minutes, $50 of voids and comps, 60-minute turns. */
const day = (date: string, over: Day = {}): Day => ({ date, sales: 1000, covers: 50, labor_cost: 300, labor_hours: 15, overtime_minutes: 60, voids_comps: 50, turn_minutes: 60, ...over });
/** `weeks` whole weeks of days from `from` (a Monday); `each(w, d)` changes one day. */
const span = (from: string, weeks: number, each: (w: number, d: number) => Day = () => ({})) =>
  Array.from({ length: weeks * 7 }, (_, i) => day(iso(at(from) + i * 864e5), each(Math.floor(i / 7), i % 7)));
const enter = (rows: Day[]) => commitChecked(db, v, { roomId: R, kind: 'days', rows });
const room = async () => (await loadDataset(db, v.orgId))!.ds.rooms[R];
/** Four weeks before the test, Mon Sep 28 to Sun Oct 25 2026. */
const BEFORE = span('2026-09-28', 4);
/** The four weeks of the window, Mon Oct 26 to Sun Nov 22: overtime down to 40, 42, 39 and 41 minutes a day. */
const CUT = [40, 42, 39, 41];
const during = (each: (w: number, d: number) => Day = () => ({})) => span('2026-10-26', 4, (w, d) => ({ overtime_minutes: CUT[w], ...each(w, d) }));
const afterClose = new Date('2026-11-23T12:00:00Z');

beforeEach(async () => {
  db = await freshDb();
  await db.insert(users).values({ id: 'u1', name: 'Maria', email: 'maria@example.com' });
  const org = await createOwnOrg(db, 'u1', { name: 'Harbor Hospitality', rooms: [{ name: 'Harbor Grill', seats: 90 }] }, { blank: true });
  v = { orgId: org.id, userId: 'u1', role: 'owner', rooms: null };
});

describe('a manual-only room runs a test on the figures it typed in', () => {
  it('the weeks typed in are the room’s own readings, and a test starts on them', async () => {
    await enter(BEFORE);
    const r = await room();
    const ends = ['2026-10-04', '2026-10-11', '2026-10-18', '2026-10-25'];
    expect(weeklySeries(r, 'otMinutes', { own: true })).toEqual(ends.map((weekEnd) => ({ weekEnd, value: 420, services: 7 })));
    expect(weeklySeries(r, 'exceptionDollars', { own: true })).toEqual(ends.map((weekEnd) => ({ weekEnd, value: 350, services: 7 })));
    expect(weeklySeries(r, 'turnMinutes', { own: true })).toEqual(ends.map((weekEnd) => ({ weekEnd, value: 60, services: 7 })));
    const ot = await startWindow(db, v, { roomId: R, lever: 'overtime' });
    expect(ot).toMatchObject({ metric: 'otMinutes', baseline: 420, startedAt: '2026-10-25', status: 'running' });
    // The guardrail's baseline is the room's own average check: $1,000 over 50 guests.
    expect(ot.guard).toMatchObject({ avgCheckBase: 20, turnBase: 60, controlBase: null, required: ['avgCheck'] });
    expect(await startWindow(db, v, { roomId: R, lever: 'void_comp' })).toMatchObject({ metric: 'exceptionDollars', baseline: 350, centsPerUnitWeek: 100 });
    // Minutes have no dollar value of their own here: the money is tested in the sales of those hours.
    await expect(startWindow(db, v, { roomId: R, lever: 'turns' })).rejects.toThrow(/test the sales of those hours instead/);
  });

  it('the test closes through the same checks: four counted weeks, before/after, moved but not proven, never billed', async () => {
    await enter(BEFORE);
    const w = await startWindow(db, v, { roomId: R, lever: 'overtime' });
    await enter(during());
    const run = await runProofLoop(db, v.orgId, afterClose);
    expect(run.closed).toEqual([w.id]);
    const cps = await db.select().from(checkpoints).where(eq(checkpoints.windowId, w.id));
    expect(cps.sort((a, b) => a.day - b.day).map((c) => [c.day, c.weekEnd, c.observed, c.services, c.controlDelta])).toEqual([
      [7, '2026-11-01', 280, 7, null], [14, '2026-11-08', 294, 7, null], [21, '2026-11-15', 273, 7, null], [28, '2026-11-22', 287, 7, null],
    ]);
    const [state] = await listWindows(db, v.orgId);
    // Since 2026-12-10 a before/after move closes as moved, not proven: it books nothing and never reaches an invoice.
    expect(state).toMatchObject({ status: 'rejected', verdict: 'no_comparison', method: 'before_after', bookedCents: 0 });
    expect(state!.lowCents).toBeGreaterThan(0);
    expect(billable(state)).toBe(false);
  });

  it('a day in the window with no overtime typed in: that week is no reading, the test waits and books nothing; then it closes once the day is in', async () => {
    await enter(BEFORE);
    const w = await startWindow(db, v, { roomId: R, lever: 'overtime' });
    await enter(during((wk, d) => (wk === 1 && d === 3 ? { overtime_minutes: '' } : {})));
    expect((await runProofLoop(db, v.orgId, afterClose)).closed).toEqual([]);
    let [state] = await listWindows(db, v.orgId);
    expect(state).toMatchObject({ status: 'waiting', bookedCents: 0, verdict: null });
    expect(state!.checkpoints.map((c) => c.day)).toEqual([7, 21, 28]);
    expect(state!.verdictReason).toMatch(/3 of 4 checkpoints/);
    // A typed 0 is a real zero; the blank was unknown.
    await enter([day('2026-11-05', { overtime_minutes: CUT[1] })]);
    expect((await runProofLoop(db, v.orgId, afterClose)).closed).toEqual([w.id]);
    [state] = await listWindows(db, v.orgId);
    expect(state).toMatchObject({ status: 'rejected', verdict: 'no_comparison' }); // closed: moved, not proven (before/after)
  });

  it('a week with no guest counts has no average check: the guardrail is missing, the test waits and books nothing', async () => {
    await enter(BEFORE);
    await startWindow(db, v, { roomId: R, lever: 'overtime' });
    await enter(during((wk, d) => (wk === 3 && d === 0 ? { covers: '', turn_minutes: '' } : {})));
    expect((await runProofLoop(db, v.orgId, afterClose)).closed).toEqual([]);
    const [state] = await listWindows(db, v.orgId);
    expect(state).toMatchObject({ status: 'waiting', bookedCents: 0, verdict: null });
    expect(state!.verdictReason).toMatch(/no reading yet for average check/);
  });

  it('a week short of a day is not a lever reading (a sum of six days is not a week), though its sales still count', async () => {
    const short = BEFORE.filter((r) => r.date !== '2026-10-14');
    await enter(short);
    const r = await room();
    expect(weeklySeries(r, 'net', { own: true }).map((p) => p.value)).toEqual([7000, 7000, 6000, 7000]);
    expect(weeklySeries(r, 'otMinutes', { own: true }).map((p) => p.weekEnd)).toEqual(['2026-10-04', '2026-10-11', '2026-10-25']);
    expect(weeklySeries(r, 'exceptionDollars', { own: true })).toHaveLength(3);
    expect(weeklySeries(r, 'turnMinutes', { own: true })).toHaveLength(3);
    // A room that says it opens six days a week is whole at six.
    await commitChecked(db, v, { roomId: R, kind: 'profile', rows: [{ name: 'Harbor Grill', seats: 90, covers: 300, openDays: 6 }] });
    expect(weeklySeries(await room(), 'otMinutes', { own: true }).map((p) => [p.value, p.services])).toEqual([[420, 7], [420, 7], [360, 6], [420, 7]]);
  });

  it('days typed in late, two at once: nothing is read from a week that does not line up, and the test closes when the weeks line up again', async () => {
    await enter(BEFORE);
    const w = await startWindow(db, v, { roomId: R, lever: 'overtime' });
    // Through Mon Nov 23: the room's weeks now end on Mondays, a day past each checkpoint.
    await enter([...during(), day('2026-11-23', { overtime_minutes: 40 })]);
    expect((await runProofLoop(db, v.orgId, new Date('2026-11-24T12:00:00Z'))).closed).toEqual([]);
    let [state] = await listWindows(db, v.orgId);
    expect(state).toMatchObject({ status: 'waiting', bookedCents: 0 });
    expect(state!.checkpoints).toEqual([]);
    // Through Sun Nov 29 the weeks end on Sundays again: every checkpoint is read from its own week.
    await enter(span('2026-11-24', 1, () => ({ overtime_minutes: 40 })).slice(0, 6));
    expect((await runProofLoop(db, v.orgId, new Date('2026-11-30T12:00:00Z'))).closed).toEqual([w.id]);
    [state] = await listWindows(db, v.orgId);
    expect(state!.checkpoints.map((c) => c.observed)).toEqual([280, 294, 273, 287]);
    expect(state).toMatchObject({ status: 'rejected', verdict: 'no_comparison' }); // closed: moved, not proven (before/after)
  });

  it('with no lever figure typed in, a test still cannot start: sales and labor alone are not a reading', async () => {
    await enter(BEFORE.map(({ overtime_minutes: _o, voids_comps: _v, turn_minutes: _t, ...r }) => r));
    for (const lever of ['overtime', 'void_comp', 'turns', 'labour', 'mix']) {
      await expect(startWindow(db, v, { roomId: R, lever })).rejects.toThrow(/own data/);
    }
    expect(await db.select().from(testWindows).where(eq(testWindows.orgId, v.orgId))).toEqual([]);
  });
});

describe('the dollars on a manual room\u2019s overtime test', () => {
  it('use the room\u2019s own hourly pay, labor cost over labor hours on the days typed in', async () => {
    await enter(BEFORE);
    const w = await startWindow(db, v, { roomId: R, lever: 'overtime' });
    // $300 over 15 hours is $20 an hour; an overtime minute costs half of that over 60: 17 cents, never a typed wage.
    expect(w.centsPerUnitWeek).toBe(Math.round(((300 / 15) * 0.5 / 60) * 100));
  });

  it('with no hours typed in there is no pay rate, so the test does not start on an assumed one', async () => {
    await enter(BEFORE.map(({ labor_hours: _h, ...r }) => r));
    await expect(startWindow(db, v, { roomId: R, lever: 'overtime' })).rejects.toThrow(/hourly pay/);
    expect(await db.select().from(testWindows).where(eq(testWindows.orgId, v.orgId))).toEqual([]);
    // A lever measured in dollars needs no pay rate.
    expect(await startWindow(db, v, { roomId: R, lever: 'void_comp' })).toMatchObject({ centsPerUnitWeek: 100 });
  });
});

// B3.2c. Labor's lever (server-hours above what covers needed) from "Guests by hour": the guests seated and the
// servers on, hour by hour, are the same two figures the register's lane reads, so a whole week of them is that
// week's reading, against the room's own pace (measuredServiceRate over the hours it typed in).
describe('a manual-only room runs a Labor test on the hours it typed in', () => {
  type Hour = { date: string; hour: string; covers: number; servers: number };
  /** Five dinner hours a day: 5, 10, 20, 10 and 5 guests (the day's 50). */
  const GUESTS = [5, 10, 20, 10, 5];
  const hoursOf = (date: string, servers: number[]): Hour[] => GUESTS.map((covers, i) => ({ date, hour: `${17 + i}:00`, covers, servers: servers[i]! }));
  const hourSpan = (from: string, weeks: number, servers: (w: number, d: number) => number[]) =>
    Array.from({ length: weeks * 7 }, (_, i) => hoursOf(iso(at(from) + i * 864e5), servers(Math.floor(i / 7), i % 7))).flat();
  const enterHours = (rows: Hour[]) => commitChecked(db, v, { roomId: R, kind: 'services', rows });
  /*
   * Before: two servers every hour. The room's pace is 10 guests a server-hour (its busy hours' 90th percentile), so
   * the hours need 1, 1, 2, 1 and 1 servers: 4 server-hours above need a day, 28 a week.
   */
  const HOURS_BEFORE = hourSpan('2026-09-28', 4, () => [2, 2, 2, 2, 2]);
  /* The window: one server on the first and last hour (2 above need a day, 14 a week); one day of week 2 keeps a second closer (15), one day of week 4 drops another (13). */
  const HOURS_DURING = hourSpan('2026-10-26', 4, (w, d) => (w === 1 && d === 2 ? [1, 2, 2, 2, 2] : w === 3 && d === 4 ? [1, 2, 2, 1, 1] : [1, 2, 2, 2, 1]));
  const ENDS = ['2026-10-04', '2026-10-11', '2026-10-18', '2026-10-25'];
  const plain = () => span('2026-10-26', 4);

  it('whole weeks of guests and servers by hour are the room’s own readings, and a test starts on them at its own hourly pay', async () => {
    await enter(BEFORE);
    expect(weeklySeries(await room(), 'idleServerHours', { own: true })).toEqual([]);
    await enterHours(HOURS_BEFORE);
    expect(weeklySeries(await room(), 'idleServerHours', { own: true })).toEqual(ENDS.map((weekEnd) => ({ weekEnd, value: 28, services: 7 })));
    const w = await startWindow(db, v, { roomId: R, lever: 'labour' });
    expect(w).toMatchObject({ metric: 'idleServerHours', baseline: 28, startedAt: '2026-10-25', status: 'running' });
    // $300 of labor over 15 hours a day is $20 an hour: the room's own pay, never a typed rate.
    expect(w.centsPerUnitWeek).toBe(2000);
    // Fewer server-hours can slow the floor and lower spend: both guardrails are required, and both have the room's own baseline.
    expect(w.guard).toMatchObject({ avgCheckBase: 20, turnBase: 60, controlBase: null, required: ['avgCheck', 'turn'] });
  });

  it('the test closes through the same checks: four counted weeks, before/after, moved but not proven, never billed', async () => {
    await enter(BEFORE);
    await enterHours(HOURS_BEFORE);
    const w = await startWindow(db, v, { roomId: R, lever: 'labour' });
    await enter(plain());
    await enterHours(HOURS_DURING);
    expect((await runProofLoop(db, v.orgId, afterClose)).closed).toEqual([w.id]);
    const cps = await db.select().from(checkpoints).where(eq(checkpoints.windowId, w.id));
    expect(cps.sort((a, b) => a.day - b.day).map((c) => [c.day, c.weekEnd, c.observed, c.services, c.controlDelta])).toEqual([
      [7, '2026-11-01', 14, 7, null], [14, '2026-11-08', 15, 7, null], [21, '2026-11-15', 14, 7, null], [28, '2026-11-22', 13, 7, null],
    ]);
    const [state] = await listWindows(db, v.orgId);
    // Since 2026-12-10 a before/after move closes as moved, not proven, and books nothing.
    expect(state).toMatchObject({ status: 'rejected', verdict: 'no_comparison', method: 'before_after', bookedCents: 0 });
    expect(state!.lowCents).toBeGreaterThan(0);
    expect(billable(state)).toBe(false);
  });

  it('a day in the window with no hours typed in: that week is no reading, the test waits and books nothing; then it closes once the day is in', async () => {
    await enter(BEFORE);
    await enterHours(HOURS_BEFORE);
    const w = await startWindow(db, v, { roomId: R, lever: 'labour' });
    await enter(plain());
    await enterHours(HOURS_DURING.filter((h) => h.date !== '2026-11-05'));
    expect((await runProofLoop(db, v.orgId, afterClose)).closed).toEqual([]);
    let [state] = await listWindows(db, v.orgId);
    expect(state).toMatchObject({ status: 'waiting', bookedCents: 0, verdict: null });
    expect(state!.checkpoints.map((c) => c.day)).toEqual([7, 21, 28]);
    await enterHours(HOURS_DURING.filter((h) => h.date === '2026-11-05'));
    expect((await runProofLoop(db, v.orgId, afterClose)).closed).toEqual([w.id]);
    [state] = await listWindows(db, v.orgId);
    expect(state).toMatchObject({ status: 'rejected', verdict: 'no_comparison' }); // closed: moved, not proven (before/after)
  });

  /*
   * B3.2f (a reviewed finding on B3.2c). The pace the hours are read at is frozen with the baseline. Before the fix every
   * week was read at a pace measured again over all the hours typed in, so a slightly quieter peak lowered the pace, and
   * with it what every ordinary hour "needed": the reading halved with no server-hour removed.
   *
   * A room whose peak hour seats 18 on Mon to Thu and 20 on Fri to Sun (each day's guests still add up to its 50). Its
   * pace is 10 guests a server-hour; with two servers on every hour that is 4 server-hours above need a day, 28 a week.
   */
  const weekend = (date: string) => [5, 6, 0].includes(new Date(`${date}T12:00:00Z`).getUTCDay());
  const shaped = (from: string, weeks: number, servers: (w: number, d: number) => number[], top = 20): Hour[] =>
    hourSpan(from, weeks, servers).map((h, i) => ({ ...h, covers: (weekend(h.date) ? [5 + (20 - top), 10, top, 10, 5] : [6, 10, 18, 10, 6])[i % 5]! }));
  // A quieter peak moves its guests to the first hour, so each day's hours still seat the 50 typed for the day (review of B3.2f).
  const SHAPED_BEFORE = shaped('2026-09-28', 4, () => [2, 2, 2, 2, 2]);

  it('staffing unchanged and a slightly quieter peak: every week reads what it read at the start, and nothing is booked', async () => {
    await enter(BEFORE);
    await enterHours(SHAPED_BEFORE);
    const w = await startWindow(db, v, { roomId: R, lever: 'labour' });
    expect(w.baseline).toBe(28);
    await enter(plain());
    // Two servers on every hour, as before: 280 server-hours before and 280 in the window. Only Fri to Sun's peak hour seats 19, not 20.
    await enterHours(shaped('2026-10-26', 4, () => [2, 2, 2, 2, 2], 19));
    await runProofLoop(db, v.orgId, afterClose);
    const cps = await db.select().from(checkpoints).where(eq(checkpoints.windowId, w.id));
    expect(cps.sort((a, b) => a.day - b.day).map((c) => [c.day, c.observed])).toEqual([[7, 28], [14, 28], [21, 28], [28, 28]]);
    const [state] = await listWindows(db, v.orgId);
    expect(state!.status).not.toBe('verified');
    expect(state!.verdict).not.toBe('verified');
    expect(state!.bookedCents).toBe(0);
    // The weeks shown beside the test are read at the same frozen pace: the four before it still read the baseline's 28.
    expect(state!.series.map((p: { weekEnd: string; value: number }) => [p.weekEnd, p.value])).toEqual([
      ...ENDS.map((e) => [e, 28]), ['2026-11-01', 28], ['2026-11-08', 28], ['2026-11-15', 28], ['2026-11-22', 28],
    ]);
    // The pace the baseline was read at is kept with it: 10 guests a server-hour, though the room's hours now measure 9.5.
    expect((w.guard as { pace?: unknown }).pace).toBe(10);
  });

  it('hours left out of each day are not a cut: the week has no reading, the test waits and nothing is booked (review of B3.2f)', async () => {
    await enter(BEFORE);
    await enterHours(SHAPED_BEFORE);
    const w = await startWindow(db, v, { roomId: R, lever: 'labour' });
    await enter(plain());
    // Same days, guests and two servers, but only the middle three hours of each day are typed: they seat 38 or 40 of the day's 50.
    await enterHours(shaped('2026-10-26', 4, () => [2, 2, 2, 2, 2]).filter((h) => !['17:00', '21:00'].includes(h.hour)));
    await runProofLoop(db, v.orgId, afterClose);
    expect(await db.select().from(checkpoints).where(eq(checkpoints.windowId, w.id))).toEqual([]);
    const [state] = await listWindows(db, v.orgId);
    expect(state!.status).not.toBe('verified');
    expect(state!.bookedCents).toBe(0);
  });

  it('a real cut is read at the frozen pace too: each week falls by the server-hours taken off, no more', async () => {
    await enter(BEFORE);
    await enterHours(SHAPED_BEFORE);
    const w = await startWindow(db, v, { roomId: R, lever: 'labour' });
    await enter(plain());
    // One server on the first and last hour (14 a week at the frozen pace; 15 and 13 in weeks 2 and 4), and the quieter Fri to Sun peak.
    // At the pace measured today (9.5) the same hours would read 0, 1, 0 and 0.
    await enterHours(shaped('2026-10-26', 4, (wk, d) => (wk === 1 && d === 2 ? [1, 2, 2, 2, 2] : wk === 3 && d === 4 ? [1, 2, 2, 1, 1] : [1, 2, 2, 2, 1]), 19));
    expect((await runProofLoop(db, v.orgId, afterClose)).closed).toEqual([w.id]);
    const cps = await db.select().from(checkpoints).where(eq(checkpoints.windowId, w.id));
    expect(cps.sort((a, b) => a.day - b.day).map((c) => c.observed)).toEqual([14, 15, 14, 13]);
    const [state] = await listWindows(db, v.orgId);
    expect(state).toMatchObject({ status: 'rejected', verdict: 'no_comparison', method: 'before_after' });
    expect(state!.series.slice(0, 4).map((p: { value: number }) => p.value)).toEqual([28, 28, 28, 28]);
    expect(billable(state)).toBe(false);
  });

  it('a test with no frozen pace (started before the pace was kept) has no reading: it waits and books nothing', async () => {
    await enter(BEFORE);
    await enterHours(HOURS_BEFORE);
    const w = await startWindow(db, v, { roomId: R, lever: 'labour' });
    const { pace: _pace, ...guard } = w.guard as Record<string, unknown>;
    await db.update(testWindows).set({ guard }).where(eq(testWindows.id, w.id));
    await enter(plain());
    await enterHours(HOURS_DURING);
    expect((await runProofLoop(db, v.orgId, afterClose)).closed).toEqual([]);
    expect(await db.select().from(checkpoints).where(eq(checkpoints.windowId, w.id))).toEqual([]);
    const [state] = await listWindows(db, v.orgId);
    expect(state).toMatchObject({ status: 'waiting', bookedCents: 0, verdict: null });
    expect(state!.series).toEqual([]);
  });

  it('a week of hours is a reading only where the room typed that week’s days in: with no sales and guests for it there is no week', async () => {
    await enter(BEFORE.slice(0, 21));
    await enterHours(HOURS_BEFORE);
    expect(weeklySeries(await room(), 'idleServerHours', { own: true }).map((p) => p.weekEnd)).toEqual(ENDS.slice(0, 3));
  });

  it('a room that says it opens six days a week is whole at six days of hours; a seventh day it served with no hours is not', async () => {
    await enter(BEFORE);
    // No hours for Wed Oct 14, a day with 50 guests typed in.
    await enterHours(HOURS_BEFORE.filter((h) => h.date !== '2026-10-14'));
    await commitChecked(db, v, { roomId: R, kind: 'profile', rows: [{ name: 'Harbor Grill', seats: 90, covers: 300, openDays: 6 }] });
    expect(weeklySeries(await room(), 'idleServerHours', { own: true }).map((p) => p.weekEnd)).toEqual(['2026-10-04', '2026-10-11', '2026-10-25']);
    // Closed that Wednesday: no day typed in for it, so six days of hours are the whole week.
    await commitChecked(db, v, { roomId: R, kind: 'days', rows: BEFORE.filter((r) => r.date !== '2026-10-14'), opts: { replace: true }, confirm: true });
    expect(weeklySeries(await room(), 'idleServerHours', { own: true }).map((p) => [p.weekEnd, p.value, p.services])).toEqual([
      ['2026-10-04', 28, 7], ['2026-10-11', 28, 7], ['2026-10-18', 24, 6], ['2026-10-25', 28, 7],
    ]);
  });

  it('too few busy hours to measure the room’s pace: no reading, and the test does not start', async () => {
    await enter(BEFORE);
    // One hour a day for two weeks: 14 hours with guests, under the 20 busy hours the room's pace is measured on.
    await enterHours(HOURS_BEFORE.filter((h) => h.hour === '19:00' && h.date <= '2026-10-11'));
    expect(weeklySeries(await room(), 'idleServerHours', { own: true })).toEqual([]);
    await expect(startWindow(db, v, { roomId: R, lever: 'labour' })).rejects.toThrow(/own data/);
  });
});

// B3.2c. A refusal says which figure is missing and where it goes; for the two Menu levers it says no page takes it.
describe('a manual room\u2019s test that cannot start says which figure is missing', () => {
  const bare = () => enter(BEFORE.map(({ overtime_minutes: _o, voids_comps: _v, turn_minutes: _t, ...r }) => r));

  it('names the column under Daily sales and labor for overtime, voids and comps, and turn time; Guests by hour for Labor', async () => {
    await bare();
    await expect(startWindow(db, v, { roomId: R, lever: 'overtime' })).rejects.toThrow(/own data.*Overtime minutes.*Daily sales and labor/);
    await expect(startWindow(db, v, { roomId: R, lever: 'void_comp' })).rejects.toThrow(/own data.*Voids, comps and discounts.*Daily sales and labor/);
    await expect(startWindow(db, v, { roomId: R, lever: 'turns' })).rejects.toThrow(/own data.*Turn time.*Daily sales and labor/);
    await expect(startWindow(db, v, { roomId: R, lever: 'labour' })).rejects.toThrow(/own data.*Guests by hour/);
  });

  it('Menu price and Menu mix stay closed: they read each dish\u2019s price and plates sold week by week, which nothing on the Data page takes', async () => {
    await enter(BEFORE);
    // The menu as typed in: one price and "plates in a usual week" per dish, with no date. Not a week's reading.
    await commitChecked(db, v, { roomId: R, kind: 'recipes', rows: [{ dish: 'Burger', category: 'Food', price: 20, cost: 6, units: 100 }, { dish: 'Salad', category: 'Food', price: 12, cost: 3, units: 50 }, { dish: 'Soup', category: 'Food', price: 8, cost: 2, units: 40 }] });
    const r = await room();
    const burger = r.menu.find((m: { name: string }) => m.name === 'Burger').key;
    expect(weeklySeries(r, 'dishMargin', { dish: burger, own: true })).toEqual([]);
    expect(weeklySeries(r, 'menuMargin', { own: true })).toEqual([]);
    for (const [lever, dish] of [['menu_margin', burger], ['mix', undefined]] as const) {
      await expect(startWindow(db, v, { roomId: R, lever, dish })).rejects.toThrow(/own data.*plates sold.*week by week.*register/);
      await expect(startWindow(db, v, { roomId: R, lever, dish })).rejects.not.toThrow(/Add it on the Data page/);
    }
    expect(await db.select().from(testWindows).where(eq(testWindows.orgId, v.orgId))).toEqual([]);
  });
});
