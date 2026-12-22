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
import { GUEST_WATCH_SHARE, guestWatch, netBookable, switchbackTests } from '../lib/data/switchback-room.js';
import type { Db } from '../server/db/client';
import { actions, auditLog, testResults, testWindows, users } from '../server/db/schema';
import { recordResult } from '../server/results';
import { loadDataset } from '../server/dataset';
import { createSampleOrg } from '../server/org';
import { refuseInShadow } from '../server/billing';
import { saveAction } from '../server/actions';
import { bookSwitchbacks, runReverify, startWindow } from '../server/proof';
import { createOwnOrg } from '../server/team';
import { dataSince } from './helpers/billing';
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
    // The test's own baseline (its last four weeks) rides with the fit; the line is read from all twelve.
    expect(fit.baseline).toBe(before.slice(-4).reduce((t, w) => t + w.otMin, 0) / 4);
    expect(fit.coversMean).toBe(before.reduce((t, w) => t + w.covers, 0) / 12);
    expect([fit.lo, fit.hi]).toEqual([900, 1100]);
    // Fewer weeks than the floor: no fit, so the test is before/after (shown, never billed).
    const short = roomOf(before.slice(-(GUEST_FIT_MIN_WEEKS - 1)));
    expect(guestFit(short, 'otMinutes', weekEnds(short).at(-1)!, { own: true })).toBeNull();
    // A lever with a matched comparison (a repriced dish) never uses it, nor turn time (a faster turn seats more guests).
    expect(guestFit(room, 'dishMargin', start, { own: true })).toBeNull();
    expect(guestFit(room, 'turnMinutes', start, { own: true })).toBeNull();
    // Weeks after the start are never in the fit.
    expect(guestFit(room, 'otMinutes', weekEnds(room)[5]!, { own: true })).toBeNull();
  });

  it('reads a room that never counts guests against its orders, and says which', () => {
    const counted = roomOf(before);
    const counter = { ...counted, history: counted.history.map(({ covers, ...h }) => ({ ...h, covers: null, coversMissing: covers, checks: covers })) };
    const start = weekEnds(counted).at(-1)!;
    const guests = guestFit(counted, 'otMinutes', start, { own: true })!, orders = guestFit(counter, 'otMinutes', start, { own: true })!;
    expect(guests.by).toBeUndefined();
    expect(orders).toEqual({ ...guests, by: 'orders' });
    // One counted week and the room counts guests: weeks are never compared half in guests, half in orders.
    const mixed = { ...counter, history: counter.history.map((h, i) => (i ? h : { ...h, covers: 900, coversMissing: 0 })) };
    expect(guestFit(mixed, 'otMinutes', start, { own: true })).toBeNull();
  });

  /** A clean line: half a minute a guest around 1,000 guests, the last four weeks read 500, with a prediction spread. */
  const line = { slope: 0.5, se: 0.05, mean: 500, coversMean: 1000, sxx: 40000, resid: 10, n: 12, baseline: 500, coversBase: 1000, lo: 900, hi: 1100, weeks: 12 };
  const covers = [{ weekEnd: 'a', value: 800 }, { weekEnd: 'b', value: 1200 }, { weekEnd: 'c', value: 700 }, { weekEnd: 'd', value: 1300 }, { weekEnd: 'e', value: 1000 }];

  it('reads the line one prediction error toward the claim’s side, and has no reading where it never measured', () => {
    // 200 fewer guests: the line expects 400. Its prediction error there is 10 × √(1/12 + 40000/40000) ≈ 10.4.
    // Down is better, so it expects the lower end (≈ 389.6): more of the drop is put down to the guests.
    expect(guestDeltaAt(line, covers, 'a', 'down')).toBeCloseTo(-110.41, 1);
    expect(guestDeltaAt(line, covers, 'a', 'up')).toBeCloseTo(-89.59, 1);
    // Same guests as the line's middle: only the line's own error is left, still toward the claim's side.
    expect(guestDeltaAt(line, covers, 'e', 'down')).toBeCloseTo(-2.89, 1);
    // Outside what the fit saw by more than 15%, or no reading: null, never zero.
    expect(guestDeltaAt(line, covers, 'c', 'down')).toBeNull();
    expect(guestDeltaAt(line, covers, 'd', 'down')).toBeNull();
    expect(guestDeltaAt(line, covers, 'missing', 'down')).toBeNull();
    expect(guestDeltaAt(null, covers, 'a', 'down')).toBeNull();
  });

  it('never credits the bounce back after a bad stretch: the line, not the last four weeks, says what was normal', () => {
    // The test started after four bad weeks (baseline 560) on normal guests; the line from all weeks says 500 is normal.
    const bad = { ...line, baseline: 560 };
    // The next weeks are back to normal (500) on the same guests: before/after would book a 60-minute gain, the line books none.
    const delta = guestDeltaAt(bad, covers, 'e', 'down')!;
    const gain = -(500 - 560) + delta; // d = s × (observed − baseline) − s × delta, s = −1
    expect(gain).toBeLessThanOrEqual(0);
  });

  it('never counts a quiet month as the change’s win, and still sees a real one', () => {
    const fit = { ...line, resid: 2 };
    const pilot = (cps: { observed: number; covers: number }[]) => ({
      baseline: 500, direction: 'down', sign: -1, centsPerUnitWeek: 15, windowDays: 28, checkpointEvery: 7, minServices: 5, comparison: 'guests',
      checkpoints: cps.map((c, i) => ({ day: (i + 1) * 7, observed: c.observed, services: 7, controlDelta: guestDeltaAt(fit, [{ weekEnd: 'w', value: c.covers }], 'w', 'down') })),
      guardrails: { avgCheck: { label: 'Average check', maxDropPct: 5 }, turn: { label: 'Turn time', maxRisePct: 15 }, avgCheckBase: 40, turnBase: 80, required: ['avgCheck'], watched: [], weekly: Array(6).fill({ avgCheck: 40, turn: 80 }) },
    });
    // A quiet month: 200 fewer guests a week and overtime fell with them, at the same half a minute a guest.
    const quiet = [{ observed: 400, covers: 800 }, { observed: 402, covers: 800 }, { observed: 398, covers: 800 }, { observed: 401, covers: 800 }];
    const asBeforeAfter = windowState({ ...pilot(quiet), checkpoints: pilot(quiet).checkpoints.map((c) => ({ ...c, controlDelta: null })) }, { day: 28, controls: true });
    // Before/after alone would have called it a win; it is now shown as moved, not proven (2026-12-10), and never billed (D3).
    expect(asBeforeAfter).toMatchObject({ status: 'rejected', verdict: 'no_comparison', bookedCents: 0 });
    expect(billable({ method: asBeforeAfter.effect.method })).toBe(false);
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

  /** On the plan's On days, every hour also seats `share` fewer of its guests (0.3: three in ten walk). */
  function fewerGuests(copy: ReturnType<typeof withChange>, plan: { start: string; weeks: number; openDays: number[]; seed: string }, share: number) {
    const room = copy.ds.rooms.oakland;
    const on = new Set(planSwitchback(plan).days.filter((d) => d.arm === 'on').map((d) => d.date));
    const end = Date.parse(`${dataEnd(room)}T00:00:00Z`);
    const names = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
    for (const h of room.levers.serviceHours) {
      const weekEnd = end - 7 * (3 - h.week) * 864e5;
      const date = [0, 1, 2, 3, 4, 5, 6].map((k) => weekEnd - k * 864e5).find((ms) => names[new Date(ms).getUTCDay()] === h.day);
      if (date != null && on.has(new Date(date).toISOString().slice(0, 10))) h.covers = Math.round(h.covers * (1 - share));
    }
    return copy;
  }

  it('a labor saving is checked against the guests the leaner days seated (Ramidu, 2026-12-18)', async () => {
    const { loaded, plan } = await planned();
    const t = switchbackTests(withChange(loaded, plan).ds.rooms.oakland, [plan], { seedNow: loaded.ds.now?.iso })[0]!;
    expect(t.guests).toMatchObject({ readable: true, ready: true, clearDrop: false });
    expect(t.guests!.catches).toBeGreaterThan(0);
    expect(t.bookableCents).toBe(t.result!.weeklyCents);
    // Not read yet: a labor test books nothing until its guests are read.
    expect(netBookable(t.result, { ...t.guests!, ready: false })).toBe(0);
  });

  it('books nothing when fewer guests came on the leaner days', async () => {
    const { loaded, plan } = await planned();
    const [r] = await bookSwitchbacks(db, orgId, fewerGuests(withChange(loaded, plan), plan, 0.3));
    const [w] = await db.select().from(testWindows).where(eq(testWindows.id, r!.id));
    expect(w).toMatchObject({ method: 'switchback', status: 'rejected', verdict: 'guardrail_failed', bookedCents: 0 });
    expect(w!.verdictReason).toMatch(/Fewer guests came/);
    expect((w!.guard as { guestCheck: { clearDrop: boolean } }).guestCheck.clearDrop).toBe(true);
  });

  it('books the cautious end when guests held inside the noise, and keeps the check on the window', async () => {
    const { loaded, plan } = await planned();
    const [r] = await bookSwitchbacks(db, orgId, fewerGuests(withChange(loaded, plan), plan, 0.01));
    const [w] = await db.select().from(testWindows).where(eq(testWindows.id, r!.id));
    const g = (w!.guard as { guestCheck: { clearDrop: boolean; n: number } }).guestCheck;
    expect(g).toMatchObject({ clearDrop: false });
    expect(g.n).toBeGreaterThanOrEqual(6);
    expect(w).toMatchObject({ status: 'verified' });
    expect(w!.bookedCents).toBe(w!.lowCents);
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

describe('the shadow month only predicts', () => {
  let db: Db;
  beforeEach(async () => {
    db = await freshDb();
    await db.insert(users).values({ id: 'u1', name: 'Owner', email: 'owner@example.com' });
  });

  it('refuses a test or an alternating-day plan in a real group’s first 30 days, and lets the sample be', async () => {
    const own = await createOwnOrg(db, 'u1', { name: 'Real Group', rooms: [{ name: 'Main Street', seats: 80 }] });
    await dataSince(db, own.id, new Date(Date.now() - 5 * 864e5).toISOString(), 'main-street');
    await expect(refuseInShadow(db, own.id)).rejects.toThrow(/free shadow month runs until .* only predicts/);
    await expect(startWindow(db, { orgId: own.id, userId: 'u1', rooms: null, role: 'owner' }, { roomId: 'main-street', lever: 'overtime' })).rejects.toThrow(/shadow month/);
    const ahead = new Date(Date.now() + 3 * 864e5).toISOString().slice(0, 10);
    const plan = [{ id: 'sb1', lever: 'labour', start: ahead, weeks: 4, openDays: [0, 1, 2, 3, 4, 5, 6], seed: 'sb1', at: new Date().toISOString() }];
    await expect(saveAction(db, { orgId: own.id, userId: 'u1', rooms: null, role: 'owner' } as never, { roomId: 'main-street', key: 'brain.switchback', value: plan })).rejects.toThrow(/shadow month/);
    // Thirty days on, it is over.
    await expect(refuseInShadow(db, own.id, new Date(Date.now() + 26 * 864e5))).resolves.toBeUndefined();
    const sample = await createSampleOrg(db, { ownerId: 'u1' });
    await expect(refuseInShadow(db, sample.id)).resolves.toBeUndefined();
  });
});

describe('a result is locked, version by version', () => {
  let db: Db;
  let orgId: string;
  beforeEach(async () => {
    db = await freshDb();
    await db.insert(users).values({ id: 'u1', name: 'Owner', email: 'owner@example.com' });
    orgId = (await createSampleOrg(db, { ownerId: 'u1' })).id;
  });

  it('writes a new version for each change and never lets one be edited', async () => {
    const loaded = (await loadDataset(db, orgId))!;
    const room = loaded.ds.rooms.oakland;
    const first = dailySeries(room, 'idleServerHours')[0]!.date as string;
    const plan = { id: 'sb1', lever: 'labour', title: 'One fewer server', start: first, weeks: 4, openDays: [0, 1, 2, 3, 4, 5, 6], seed: 'sb1', at: '2026-09-01T00:00:00.000Z', pace: servicePace(room), unitCents: 1886 };
    await db.insert(actions).values({ orgId, roomId: 'oakland', key: 'brain.switchback', value: [plan], userId: 'u1' });
    const same = JSON.parse(JSON.stringify(loaded));
    for (const h of same.ds.rooms.oakland.history) h.turn = 80;
    const [r] = await bookSwitchbacks(db, orgId, same);
    await recordResult(db, orgId, r!.id, 'paused');
    const versions = await db.select().from(testResults).where(eq(testResults.windowId, r!.id));
    expect(versions.map((v) => [v.version, v.cause])).toEqual([[1, 'booked'], [2, 'paused']]);
    expect(versions[0]).toMatchObject({ method: 'switchback', status: 'rejected', bookedCents: 0 });
    expect((versions[0]!.evidence as { guard: { switchback: string } }).guard.switchback).toBe('sb1');
    // The database itself refuses an edit (migration 0025's trigger).
    const refused = await db.update(testResults).set({ bookedCents: 999999 }).where(eq(testResults.windowId, r!.id)).then(() => null, (e: unknown) => e);
    expect(String((refused as { cause?: unknown })?.cause ?? refused)).toMatch(/locked: write a new version/);
    expect((await db.select().from(testResults).where(eq(testResults.windowId, r!.id))).every((v) => v.bookedCents === 0)).toBe(true);
  });
});

describe('the slow guest watch after a labor saving (Ramidu, 2026-12-18)', () => {
  /** Weekly guests ending `end`, oldest first. */
  const weeks = (values: number[], end = '2026-11-29') => values.map((value, i) => ({ weekEnd: new Date(Date.parse(`${end}T12:00:00Z`) - (values.length - 1 - i) * 7 * 864e5).toISOString().slice(0, 10), value }));

  it('pauses when guests stay down after the test, never on a short dip', () => {
    // Four weeks before (1,000 a week), four test weeks, four weeks after at 880: 12% fewer.
    const s = weeks([1000, 1000, 1000, 1000, 990, 980, 970, 960, 880, 880, 880, 880]);
    const at = { startedAt: s[3]!.weekEnd, closeDay: s[8]!.weekEnd };
    expect(guestWatch(s, at)).toMatchObject({ ready: true, slipped: true, change: -0.12, seasonal: false });
    // Within the band: 5% fewer stands.
    expect(guestWatch(weeks([1000, 1000, 1000, 1000, 990, 980, 970, 960, 950, 950, 950, 950]), at)).toMatchObject({ ready: true, slipped: false });
    expect(GUEST_WATCH_SHARE).toBe(0.1);
    // Fewer than four weeks after the close: not read yet, so nothing pauses.
    expect(guestWatch(s.slice(0, 10), at)).toMatchObject({ ready: false, slipped: false, change: null });
  });

  it('reads each side against the same weeks a year earlier when it has them, so a season is not a loss', () => {
    // Last year the same stretch also fell 12% (a quiet season); this year it fell 12%: no loss of its own.
    const lastYear = [1000, 1000, 1000, 1000, 960, 940, 920, 900, 880, 880, 880, 880];
    const filler = Array.from({ length: 40 }, () => 1000);
    const s = weeks([...lastYear, ...filler, ...lastYear]);
    const n = s.length;
    const at = { startedAt: s[n - 9]!.weekEnd, closeDay: s[n - 4]!.weekEnd };
    expect(guestWatch(s, at)).toMatchObject({ ready: true, slipped: false, change: 0, seasonal: true });
  });
});
