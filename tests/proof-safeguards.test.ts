// The three proof safeguards Ramidu asked to finish (2026-12-10, "fix all 3 of these in full"):
//  1. every test lever is compared against a control, so labor, overtime, giveaways and turns can bill:
//     the guests who came (guest_adjusted) or the room's own Off days (an alternating-day test, booked
//     like a 28-day test once it finishes);
//  2. a free shadow month before anything is charged (tests/accountant-close.test.ts holds the invoice side).
// Each rule is held here the way it can fail: a busy or quiet week counted as the change's win, an
// uncertain fit read in the claim's favour, a plan read by rules set after it started, a plan booked twice.
import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';

import { BILLABLE_METHODS, billable } from '../lib/data/billing.js';
import { windowState } from '../lib/data/pilot.js';
import { GUEST_FIT_MIN_WEEKS, dataEnd, dailySeries, guestDeltaAt, guestFit, servicePace } from '../lib/data/readers.js';
import { planSwitchback } from '../lib/data/switchback.js';
import type { Db } from '../server/db/client';
import { actions, auditLog, testWindows, users } from '../server/db/schema';
import { loadDataset } from '../server/dataset';
import { createSampleOrg } from '../server/org';
import { bookSwitchbacks, runReverify } from '../server/proof';
import { freshDb } from './helpers/db';

/** A room whose own weeks carry guests and overtime minutes (history rows, as the register's lane writes them). */
function roomOf(weeks: { covers: number; otMin: number }[], end = '2026-11-29') {
  const endMs = Date.parse(`${end}T00:00:00Z`);
  const history = weeks.map((w, i) => ({ iso: new Date(endMs - (weeks.length - 1 - i) * 7 * 864e5 - 6 * 864e5).toISOString().slice(0, 10), own: true, covers: w.covers, otMin: w.otMin, net: w.covers * 40 }));
  return { fromToast: { end }, history, levers: {}, leversOwn: [], menu: [] };
}
const weekEnds = (room: { history: { iso: string }[] }) => room.history.map((h) => new Date(Date.parse(`${h.iso}T00:00:00Z`) + 6 * 864e5).toISOString().slice(0, 10));
/** Overtime that is half a minute a guest, with a little noise that does not follow the guests. */
const before = [1000, 1080, 940, 1020, 960, 1100, 900, 1050, 980, 1010, 1040, 970].map((covers, i) => ({ covers, otMin: covers * 0.5 + [6, -4, 3, -5, 2, -3, 5, -6, 4, -2, 1, -1][i]! }));

describe('the guest comparison', () => {
  it('is fitted on the room’s own weeks before the test, and only with enough of them', () => {
    const room = roomOf(before);
    const start = weekEnds(room).at(-1)!;
    const fit = guestFit(room, 'otMinutes', start, { own: true })!;
    expect(fit.weeks).toBe(12);
    expect(fit.slope).toBeCloseTo(0.5, 1);
    expect(fit.coversBase).toBe((1010 + 1040 + 970 + 980) / 4);
    expect([fit.lo, fit.hi]).toEqual([900, 1100]);
    // Fewer weeks than the floor: no fit, so the test is before/after (shown, never billed).
    const short = roomOf(before.slice(-(GUEST_FIT_MIN_WEEKS - 1)));
    expect(guestFit(short, 'otMinutes', weekEnds(short).at(-1)!, { own: true })).toBeNull();
    // A lever with a matched comparison (a repriced dish) never uses it.
    expect(guestFit(room, 'dishMargin', start, { own: true })).toBeNull();
    // Weeks after the start are never in the fit.
    expect(guestFit(room, 'otMinutes', weekEnds(room)[5]!, { own: true })).toBeNull();
  });

  it('reads the cautious end of the slope, and has no reading where the fit never measured', () => {
    const fit = { slope: 0.5, se: 0.1, coversBase: 1000, lo: 900, hi: 1100, weeks: 12 };
    const covers = [{ weekEnd: 'a', value: 800 }, { weekEnd: 'b', value: 1200 }, { weekEnd: 'c', value: 700 }, { weekEnd: 'd', value: 1300 }];
    // 200 fewer guests: the line says 80 to 120 fewer minutes. Down is better, so the comparison takes the
    // bigger fall (−120): more of the drop is put down to the guests, which leaves the change the smaller gain.
    expect(guestDeltaAt(fit, covers, 'a', 'down')).toBe(-120);
    // 200 more guests: +80 to +120; down is better, so it takes +80 (less of a rise expected, the smaller gain).
    expect(guestDeltaAt(fit, covers, 'b', 'down')).toBe(80);
    // Up is better: the larger expected move is the cautious one.
    expect(guestDeltaAt(fit, covers, 'a', 'up')).toBe(-80);
    expect(guestDeltaAt(fit, covers, 'b', 'up')).toBe(120);
    // Outside what the fit saw by more than 15%, or no reading: null, never zero.
    expect(guestDeltaAt(fit, covers, 'c', 'down')).toBeNull();
    expect(guestDeltaAt(fit, covers, 'd', 'down')).toBeNull();
    expect(guestDeltaAt(fit, covers, 'missing', 'down')).toBeNull();
    expect(guestDeltaAt(null, covers, 'a', 'down')).toBeNull();
  });

  it('never counts a quiet month as the change’s win, and still sees a real one', () => {
    const fit = { slope: 0.5, se: 0.02, coversBase: 1000, lo: 900, hi: 1100, weeks: 12 };
    const pilot = (cps: { observed: number; covers: number }[]) => ({
      baseline: 500, direction: 'down', sign: -1, centsPerUnitWeek: 15, windowDays: 28, checkpointEvery: 7, minServices: 5, comparison: 'guests',
      checkpoints: cps.map((c, i) => ({ day: (i + 1) * 7, observed: c.observed, services: 7, controlDelta: guestDeltaAt(fit, [{ weekEnd: 'w', value: c.covers }], 'w', 'down') })),
      guardrails: { avgCheck: { label: 'Average check', maxDropPct: 5 }, turn: { label: 'Turn time', maxRisePct: 15 }, avgCheckBase: 40, turnBase: 80, required: ['avgCheck'], watched: [], weekly: Array(6).fill({ avgCheck: 40, turn: 80 }) },
    });
    // A quiet month: 200 fewer guests a week and overtime fell with them, at the same half a minute a guest.
    const quiet = [{ observed: 400, covers: 800 }, { observed: 402, covers: 800 }, { observed: 398, covers: 800 }, { observed: 401, covers: 800 }];
    const asBeforeAfter = windowState({ ...pilot(quiet), checkpoints: pilot(quiet).checkpoints.map((c) => ({ ...c, controlDelta: null })) }, { day: 28, controls: true });
    expect(asBeforeAfter.status).toBe('verified'); // before/after alone would have called it a win
    expect(billable({ method: asBeforeAfter.effect.method })).toBe(false); // and it is never billed (D3)
    const read = windowState(pilot(quiet), { day: 28, controls: true });
    expect(read.effect.method).toBe('guest_adjusted');
    expect(read.status).toBe('rejected');
    expect(read.bookedCents).toBe(0);
    // The same guests as before, and overtime really fell by 100 minutes a week: verified, and billable.
    const real = [{ observed: 400, covers: 1000 }, { observed: 405, covers: 1000 }, { observed: 395, covers: 1000 }, { observed: 402, covers: 1000 }];
    const won = windowState(pilot(real), { day: 28, controls: true });
    expect(won).toMatchObject({ status: 'verified', effect: { method: 'guest_adjusted' } });
    expect(won.bookedCents).toBeGreaterThan(0);
    expect(won.bookedCents).toBeLessThanOrEqual(won.effect.pointCents);
    expect(billable({ method: 'guest_adjusted' })).toBe(true);
  });

  it('bills every method that has a comparison, and none without', () => {
    expect([...BILLABLE_METHODS].sort()).toEqual(['diff_in_diff', 'guest_adjusted', 'switchback']);
    for (const method of ['before_after', 'unmeasured', null, undefined, 'anything']) expect(billable({ method }), String(method)).toBe(false);
  });
});

describe('an alternating-day test is booked like a test once it finishes', () => {
  let db: Db;
  let orgId: string;
  beforeEach(async () => {
    db = await freshDb();
    await db.insert(users).values({ id: 'u1', name: 'Owner', email: 'owner@example.com' });
    orgId = (await createSampleOrg(db, { ownerId: 'u1' })).id;
  });

  /** A four-week plan over Oakland's four weeks of hours, saved (as the server stamps it) before its first day. */
  async function planned(over: Record<string, unknown> = {}) {
    const loaded = (await loadDataset(db, orgId))!;
    const room = loaded.ds.rooms.oakland;
    const first = dailySeries(room, 'idleServerHours')[0]!.date as string;
    const plan = { id: 'sb1', lever: 'labour', title: 'One fewer server on quiet hours', start: first, weeks: 4, openDays: [0, 1, 2, 3, 4, 5, 6], seed: 'sb1', at: '2026-09-01T00:00:00.000Z', pace: servicePace(room), unitCents: 1886, ...over };
    await db.insert(actions).values({ orgId, roomId: 'oakland', key: 'brain.switchback', value: [plan], userId: 'u1' });
    return { loaded, room, plan };
  }
  /**
   * The same data, with the change made: on the plan's On days each hour runs one server fewer where it had one
   * to spare, and the room has turn times on file, so its required guardrail can be read.
   */
  function withChange(loaded: NonNullable<Awaited<ReturnType<typeof loadDataset>>>, plan: { start: string; weeks: number; openDays: number[]; seed: string }) {
    const copy = JSON.parse(JSON.stringify(loaded));
    const room = copy.ds.rooms.oakland;
    const on = new Set(planSwitchback(plan).days.filter((d) => d.arm === 'on').map((d) => d.date));
    const end = Date.parse(`${dataEnd(room)}T00:00:00Z`);
    const names = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
    for (const h of room.levers.serviceHours) {
      const weekEnd = end - 7 * (3 - h.week) * 864e5;
      const date = [0, 1, 2, 3, 4, 5, 6].map((k) => weekEnd - k * 864e5).find((ms) => names[new Date(ms).getUTCDay()] === h.day);
      if (date != null && on.has(new Date(date).toISOString().slice(0, 10)) && h.servers > 2) h.servers -= 1;
    }
    for (const h of room.history) h.turn = 80;
    return copy;
  }

  it('books a win at the cautious end, once, and the bill can see it', async () => {
    const { loaded, plan } = await planned();
    const changed = withChange(loaded, plan);
    const [first] = await bookSwitchbacks(db, orgId, changed);
    expect(first).toMatchObject({ status: 'verified' });
    const [w] = await db.select().from(testWindows).where(eq(testWindows.id, first!.id));
    expect(w).toMatchObject({ method: 'switchback', lever: 'labour', status: 'verified', verdict: 'verified', roomId: 'oakland' });
    expect(w!.bookedCents).toBeGreaterThan(0);
    expect(w!.bookedCents).toBe(w!.lowCents);
    expect(w!.bookedCents).toBeLessThan(w!.pointCents!);
    expect(w!.calcVersion).toMatch(/^switchback-1\//);
    expect(billable(w)).toBe(true);
    expect((w!.guard as { switchback: string; pairs: number }).switchback).toBe('sb1');
    expect((w!.guard as { pairs: number }).pairs).toBeGreaterThanOrEqual(6);
    // A second run books nothing more: one window per plan.
    expect(await bookSwitchbacks(db, orgId, changed)).toEqual([]);
    expect(await db.select().from(testWindows).where(eq(testWindows.orgId, orgId))).toHaveLength(1);
    expect((await db.select().from(auditLog).where(eq(auditLog.orgId, orgId))).filter((a) => a.action === 'window.verified')).toHaveLength(1);
    // And the weekly re-check reads it like any verified result: its guardrails after the plan's last day.
    const re = await runReverify(db, orgId);
    expect(re.checked).toBe(1);
  });

  it('books nothing when the days show no change', async () => {
    const { loaded } = await planned();
    const same = JSON.parse(JSON.stringify(loaded));
    for (const h of same.ds.rooms.oakland.history) h.turn = 80;
    const [r] = await bookSwitchbacks(db, orgId, same);
    const [w] = await db.select().from(testWindows).where(eq(testWindows.id, r!.id));
    expect(w).toMatchObject({ method: 'switchback', status: 'rejected', bookedCents: 0 });
    expect(billable(w) && w!.status === 'verified').toBe(false);
  });

  it('waits, booking nothing, while a required guardrail has no reading', async () => {
    const { loaded, plan } = await planned();
    const changed = withChange(loaded, plan);
    for (const h of changed.ds.rooms.oakland.history) delete h.turn;
    expect(await bookSwitchbacks(db, orgId, changed)).toEqual([]);
    expect(await db.select().from(testWindows).where(eq(testWindows.orgId, orgId))).toHaveLength(0);
  });

  it('never books a plan whose rules were not frozen before its first day, or one saved after it began', async () => {
    const { loaded, plan } = await planned({ pace: undefined });
    expect(await bookSwitchbacks(db, orgId, withChange(loaded, plan))).toEqual([]);
    await db.delete(actions);
    const late = await planned({ at: '2026-10-20T00:00:00.000Z' });
    expect(await bookSwitchbacks(db, orgId, withChange(late.loaded, late.plan))).toEqual([]);
    expect(await db.select().from(testWindows).where(eq(testWindows.orgId, orgId))).toHaveLength(0);
  });
});
