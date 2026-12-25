// What a test window may call verified. A range that includes zero, a missing
// guardrail reading, a zero baseline, too few counted services or a missing
// week can never verify or book; and a real group's tests read only its own
// data, with the days behind each week counted from the source.
import { and, eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { COVERS_MAX_DROP_PCT, guardrailCheck, guardsFor, holdCheck, LEVER_GUARDS, minServicesFor, SLIP_SHARE, windowState } from '../lib/data/pilot.js';
import { pausedDays } from '../lib/data/billing.js';
import { LEVER_METRIC, weeklySeries } from '../lib/data/readers.js';
import { readToastExports } from '../lib/data/toast.js';
import type { Db } from '../server/db/client';
import { auditLog, checkpoints, testWindows, users } from '../server/db/schema';
import { loadDataset } from '../server/dataset';
import { commitInput, createSampleOrg } from '../server/org';
import { listWindows, runProofLoop, runReverify, startWindow, stopWindow } from '../server/proof';
import { createOwnOrg } from '../server/team';
import { freshDb } from './helpers/db';
import { toastFixture } from './helpers/toast-fixture.js';

// These tests start windows on data that arrived just now; the free shadow month's gate is held in tests/proof-safeguards.test.ts.
vi.mock('../server/billing', async (orig) => ({ ...(await orig<typeof import('../server/billing')>()), refuseInShadow: async () => {} }));

const GUARD = { avgCheck: { label: 'Average check', maxDropPct: 5 }, turn: { label: 'Turn time', maxRisePct: 15 } };
const week = { avgCheck: 30, turn: 60 };
/** A down-is-better pilot on a baseline of 100, with healthy guardrails unless told otherwise. */
function pilot(observed: number[], over: Record<string, unknown> = {}) {
  return {
    baseline: 100, direction: 'down', sign: -1, centsPerUnitWeek: 100, windowDays: 28, checkpointEvery: 7,
    checkpoints: observed.map((o, i) => ({ day: 7 * (i + 1), observed: o, controlDelta: 0, services: 7 })),
    guardrails: { ...GUARD, avgCheckBase: 30, turnBase: 60, weekly: [week, week, week, week, week, week] },
    ...over,
  };
}

describe('the verdict', () => {
  it('a move read before and after only is moved, not proven, and books nothing (2026-12-10)', () => {
    const p = pilot([80, 82, 79, 81]);
    const st = windowState({ ...p, checkpoints: p.checkpoints.map((c) => ({ ...c, controlDelta: null })) }, { day: 28 });
    expect(st).toMatchObject({ status: 'rejected', verdict: 'no_comparison', bookedCents: 0 });
    expect(st.effect.method).toBe('before_after');
    expect(st.gates.find((g: { key: string }) => g.key === 'compared')?.ok).toBe(false);
  });

  it('a steady move with a lower bound above zero verifies and books the lower bound', () => {
    const st = windowState(pilot([80, 82, 79, 81]), { day: 28, controls: true });
    expect(st.status).toBe('verified');
    expect(st.verdict).toBe('verified');
    expect(st.effect.lowUnits).toBeGreaterThan(0);
    expect(st.bookedCents).toBe(st.effect.lowCents);
    expect(st.bookedCents).toBeGreaterThan(0);
  });

  it('the audited case: the last two checkpoints clear the floor but the range crosses zero. Never verified, nothing booked', () => {
    // Moves of -100, -50, +10, +10 units: the trailing two pass the 5% floor, the 90% range is far below zero.
    const st = windowState(pilot([200, 150, 90, 90]), { day: 28, controls: true });
    expect(st.gates.find((g: any) => g.key === 'magnitude')!.ok).toBe(true);
    expect(st.effect.lowUnits).toBeLessThan(0);
    expect(st.gates.find((g: any) => g.key === 'interval')!.ok).toBe(false);
    expect(st.status).toBe('rejected');
    expect(st.verdict).toBe('inconclusive');
    expect(st.bookedCents).toBe(0);
  });

  it('a positive point estimate whose range still includes zero is inconclusive', () => {
    const st = windowState(pilot([60, 130, 90, 90]), { day: 28, controls: true });
    expect(st.effect.pointUnits).toBeGreaterThan(0);
    expect(st.effect.lowUnits).toBeLessThan(0);
    expect(st.status).toBe('rejected');
    expect(st.verdict).toBe('inconclusive');
    expect(st.bookedCents).toBe(0);
  });

  it('no move is no measurable effect, kept apart from a failed guardrail', () => {
    const flat = windowState(pilot([100, 101, 99, 100]), { day: 28, controls: true });
    expect([flat.status, flat.verdict, flat.bookedCents]).toEqual(['rejected', 'no_effect', 0]);
    const low = { avgCheck: 27, turn: 60 }; // average check down 10%
    const broke = windowState(pilot([80, 82, 79, 81], { guardrails: { ...GUARD, avgCheckBase: 30, turnBase: 60, weekly: [week, week, week, week, low, low] } }), { day: 28, controls: true });
    expect([broke.status, broke.verdict, broke.bookedCents]).toEqual(['rejected', 'guardrail_failed', 0]);
  });

  it('a guardrail with no reading at the close is not a pass: the window waits with the reason', () => {
    const none = { avgCheck: 30, turn: null };
    const st = windowState(pilot([80, 82, 79, 81], { guardrails: { ...GUARD, avgCheckBase: 30, turnBase: 60, weekly: [week, week, week, week, none, none] } }), { day: 28, controls: true });
    expect(st.status).toBe('waiting');
    expect(st.verdict).toBeNull();
    expect(st.reason).toMatch(/turn time/);
    expect(st.bookedCents).toBe(0);
  });

  it('a guardrail with no baseline is unknown, never a zero denominator', () => {
    const p = pilot([80, 82, 79, 81], { guardrails: { ...GUARD, avgCheckBase: 30, turnBase: null, weekly: [week, week, week, week, week, week] } });
    const g = guardrailCheck(p, 4);
    expect(g.rows[1]).toMatchObject({ missing: true, ok: false, pct: null, base: null });
    expect(g.breached).toBe(false);
    expect(windowState(p, { day: 28, controls: true }).status).toBe('waiting');
    // And a zero baseline on the metric itself can't carry a percentage move.
    const zero = windowState(pilot([0, 0, 0, 0], { baseline: 0 }), { day: 28, controls: true });
    expect(zero.deltas).toEqual([null, null, null, null]);
    expect(zero.status).not.toBe('verified');
    expect(zero.bookedCents).toBe(0);
  });

  it('fewer services than required, or services nobody counted, cannot verify', () => {
    const few = pilot([80, 82, 79, 81]);
    few.checkpoints[3]!.services = 4;
    expect(windowState(few, { day: 28, controls: true }).status).toBe('rejected');
    const uncounted = pilot([80, 82, 79, 81]);
    uncounted.checkpoints[3]!.services = 0;
    const st = windowState(uncounted, { day: 28, controls: true });
    expect([st.status, st.bookedCents]).toEqual(['rejected', 0]);
  });

  it('a week missing inside the window waits; it is not judged on three readings', () => {
    const p = pilot([80, 82, 79, 81]);
    p.checkpoints.splice(1, 1);
    const st = windowState(p, { day: 28, controls: true });
    expect(st.status).toBe('waiting');
    expect(st.reason).toMatch(/3 of 4/);
    expect(st.bookedCents).toBe(0);
  });

  it('after a verified close, a week with no guardrail reading is not a breach; an observed breach reverses', () => {
    const none = { avgCheck: null, turn: null };
    const quiet = windowState(pilot([80, 82, 79, 81], { guardrails: { ...GUARD, avgCheckBase: 30, turnBase: 60, weekly: [week, week, week, week, week, none] } }), { day: 35, controls: true });
    expect(quiet.status).toBe('verified');
    const low = { avgCheck: 27, turn: 60 };
    const rev = windowState(pilot([80, 82, 79, 81], { guardrails: { ...GUARD, avgCheckBase: 30, turnBase: 60, weekly: [week, week, week, week, week, low] } }), { day: 35, controls: true });
    expect([rev.status, rev.bookedCents]).toEqual(['reversed', 0]);
  });
});

describe('proof on the server', () => {
  let db: Db;
  const cut = Date.UTC(2026, 9, 25);
  const summary = (opts: Parameters<typeof toastFixture>[0]) => {
    const files = toastFixture(opts);
    const { unknown, ...s } = readToastExports(Object.entries(files).map(([name, text]) => ({ name, text })));
    return JSON.parse(JSON.stringify(s));
  };
  beforeEach(async () => {
    db = await freshDb();
    await db.insert(users).values({ id: 'u1', name: 'U', email: 'u@x.co' });
  });

  it('a real group cannot start a test on sample numbers standing in for its own', async () => {
    const org = await createOwnOrg(db, 'u1', { name: 'Real Group', rooms: [{ name: 'Main Street', seats: 80 }] });
    const v = { orgId: org.id, userId: 'u1', rooms: null };
    const loaded = await loadDataset(db, org.id);
    const room = loaded!.ds.rooms['main-street'];
    // The copied structure still holds sample weeks; read as the room's own, there are none.
    expect(weeklySeries(room, 'otMinutes').length).toBeGreaterThan(0);
    expect(weeklySeries(room, 'otMinutes', { own: true })).toEqual([]);
    expect(weeklySeries(room, 'avgCheck', { own: true })).toEqual([]);
    await expect(startWindow(db, v, { roomId: 'main-street', lever: 'overtime' })).rejects.toThrow(/own data/);
    expect(await db.select().from(testWindows).where(eq(testWindows.orgId, org.id))).toEqual([]);
  });

  it('a real group on its own data: services are counted from the source, and the close is recorded once with its evidence', async () => {
    const org = await createOwnOrg(db, 'u1', { name: 'Real Group', rooms: [{ name: 'Main Street', seats: 80 }] });
    const v = { orgId: org.id, userId: 'u1', rooms: null };
    const load = (s: unknown) => commitInput(db, { ...v, roomId: 'main-street', kind: 'toast', rows: [s] });
    await load(summary({}));
    const w = await startWindow(db, v, { roomId: 'main-street', lever: 'overtime' });
    expect(w.baseline).toBe(240);
    await load(summary({ weeks: 17, end: Date.UTC(2026, 10, 22), otCut: cut }));
    const now = new Date('2026-11-23T12:00:00Z');
    // Two runs at once (a cron retry, a manual Run now): one close, one audit entry.
    const runs = await Promise.all([runProofLoop(db, org.id, now), runProofLoop(db, org.id, now)]);
    expect(runs.flatMap((r) => r.closed ?? [])).toEqual([w.id]);
    const cps = await db.select().from(checkpoints).where(eq(checkpoints.windowId, w.id));
    expect(cps).toHaveLength(4);
    // Counted from the days with orders that week, and the source has them all.
    const room = (await loadDataset(db, org.id))!.ds.rooms['main-street'];
    const counted = new Map(weeklySeries(room, 'otMinutes', { own: true }).map((p: any) => [p.weekEnd, p.services]));
    for (const c of cps) { expect(c.services).toBe(counted.get(c.weekEnd)); expect(c.services).toBeGreaterThanOrEqual(5); }
    const [state] = await listWindows(db, org.id);
    expect(state!.status).toBe('verified');
    expect(state!.verdict).toBe('verified');
    expect(state!.bookedCents).toBe(Math.max(0, state!.lowCents!));
    const closes = await db.select().from(auditLog).where(and(eq(auditLog.orgId, org.id), eq(auditLog.action, 'window.verified')));
    expect(closes).toHaveLength(1);
    const detail = closes[0]!.detail as { checkpoints: unknown[]; verdict: string; baseline: number };
    expect(detail.verdict).toBe('verified');
    expect(detail.checkpoints).toHaveLength(4);
    expect(detail.baseline).toBe(240);
    // The locked version replays from its own inputs to the cent (B5.1).
    expect(state!.versions.map((x: { cause: string; replay: string | null }) => [x.cause, x.replay])).toEqual([['closed', 'matches']]);
    // A closed test can't be stopped afterwards (a late Stop must not erase the verdict).
    await expect(stopWindow(db, { ...v, userId: 'u1' }, w.id)).rejects.toThrow(/running test|already closed/);
    expect((await listWindows(db, org.id))[0]!.status).toBe('verified');
  });

  it('overlapping tests are counted once: a test that shared money and days with an earlier verified one books only what is above it', async () => {
    const org = await createSampleOrg(db, { ownerId: 'u1' });
    const v = { orgId: org.id, userId: 'u1', rooms: null };
    const load = (s: unknown) => commitInput(db, { ...v, roomId: 'oakland', kind: 'toast', rows: [s] });
    await load(summary({}));
    const w = await startWindow(db, v, { roomId: 'oakland', lever: 'overtime' });
    // An earlier labor test in the same room and the same weeks, already verified: fewer overtime minutes are fewer server-hours.
    const [held] = await db.insert(testWindows).values({ orgId: org.id, roomId: 'oakland', lever: 'labour', metric: 'idleServerHours', title: 'Earlier labor test', direction: 'down', baseline: 50, centsPerUnitWeek: 2000,
      startedAt: w.startedAt, guard: {}, status: 'verified', bookedCents: 500, lowCents: 500, pointCents: 900, method: 'guest_adjusted', closedAt: new Date('2026-11-20T00:00:00Z') }).returning();
    await load(summary({ weeks: 17, end: Date.UTC(2026, 10, 22), otCut: cut }));
    await runProofLoop(db, org.id, new Date('2026-11-23T12:00:00Z'));
    const [row] = await db.select().from(testWindows).where(eq(testWindows.id, w.id));
    expect(row!.status).toBe('verified');
    const once = (row!.guard as { countedOnce?: { with: string[]; measuredCents: number; heldCents: number } }).countedOnce;
    expect(once).toMatchObject({ with: [held!.id], heldCents: 500, measuredCents: Math.max(0, row!.lowCents!) });
    expect(row!.bookedCents).toBe(Math.max(0, row!.lowCents! - 500));
    // The earlier result never changes.
    expect((await db.select().from(testWindows).where(eq(testWindows.id, held!.id)))[0]!.bookedCents).toBe(500);
  });

  it('reverification with no guardrail reading neither passes silently nor reverses', async () => {
    const org = await createSampleOrg(db, { ownerId: 'u1' });
    const v = { orgId: org.id, userId: 'u1', rooms: null };
    const load = (s: unknown) => commitInput(db, { ...v, roomId: 'oakland', kind: 'toast', rows: [s] });
    await load(summary({}));
    const w = await startWindow(db, v, { roomId: 'oakland', lever: 'overtime' });
    await load(summary({ weeks: 17, end: Date.UTC(2026, 10, 22), otCut: cut }));
    await runProofLoop(db, org.id, new Date('2026-11-23T12:00:00Z'));
    expect((await listWindows(db, org.id))[0]!.status).toBe('verified');
    // Lose the guest-spend baseline (required for every lever, D1): the guardrail can no longer be read.
    const g = (await db.select().from(testWindows).where(eq(testWindows.id, w.id)))[0]!.guard as Record<string, unknown>;
    // The list for the lever was frozen on the test when it started.
    expect(g.required).toEqual(['avgCheck']);
    expect(g.watched).toEqual(['turn']);
    await db.update(testWindows).set({ guard: { ...g, avgCheckBase: null } }).where(eq(testWindows.id, w.id));
    const res = await runReverify(db, org.id, new Date('2026-11-24T12:00:00Z'));
    expect(res.reversed).toEqual([]);
    expect(res.unchecked).toEqual([w.id]);
    expect((await listWindows(db, org.id))[0]!.status).toBe('verified');
    // The result stands, but new savings stop accruing from that day until the reading is back (loop audit, stage 5).
    const day = (s: string) => Math.floor(Date.parse(s) / 864e5);
    const pausedGuard = (await db.select().from(testWindows).where(eq(testWindows.id, w.id)))[0]!.guard as { accrualPauses?: unknown };
    expect(pausedGuard.accrualPauses).toEqual([{ from: day('2026-11-24T12:00:00Z'), to: null }]);
    await runReverify(db, org.id, new Date('2026-11-25T12:00:00Z'));
    expect(((await db.select().from(testWindows).where(eq(testWindows.id, w.id)))[0]!.guard as { accrualPauses?: unknown[] }).accrualPauses).toHaveLength(1);
    // The reading is back: the pause closes that day.
    await db.update(testWindows).set({ guard: { ...pausedGuard, avgCheckBase: g.avgCheckBase } }).where(eq(testWindows.id, w.id));
    await runReverify(db, org.id, new Date('2026-11-27T12:00:00Z'));
    expect(((await db.select().from(testWindows).where(eq(testWindows.id, w.id)))[0]!.guard as { accrualPauses?: unknown[] }).accrualPauses).toEqual([{ from: day('2026-11-24T12:00:00Z'), to: day('2026-11-27T12:00:00Z') }]);
  });

  it('a verified saving that slipped back stops accruing until a week holds again, and the result stands', async () => {
    const org = await createSampleOrg(db, { ownerId: 'u1' });
    const v = { orgId: org.id, userId: 'u1', rooms: null };
    const load = (s: unknown) => commitInput(db, { ...v, roomId: 'oakland', kind: 'toast', rows: [s] });
    await load(summary({}));
    const w = await startWindow(db, v, { roomId: 'oakland', lever: 'overtime' });
    await load(summary({ weeks: 17, end: Date.UTC(2026, 10, 22), otCut: cut }));
    await runProofLoop(db, org.id, new Date('2026-11-23T12:00:00Z'));
    const verified = (await db.select().from(testWindows).where(eq(testWindows.id, w.id)))[0]!;
    expect(verified.status).toBe('verified');
    // Holding: the latest week still shows the cut, so nothing pauses.
    const held = await runReverify(db, org.id, new Date('2026-11-24T12:00:00Z'));
    expect(held.slipped).toEqual([]);
    expect((((await db.select().from(testWindows).where(eq(testWindows.id, w.id)))[0]!.guard) as { accrualPauses?: unknown[] }).accrualPauses ?? []).toEqual([]);
    // Overtime creeps back: the latest week is where it started (baseline moved to the latest reading stands in for that).
    const room = (await loadDataset(db, org.id))!.ds.rooms.oakland;
    const latest = weeklySeries(room, 'otMinutes').at(-1)!.value;
    await db.update(testWindows).set({ baseline: latest }).where(eq(testWindows.id, w.id));
    const day = (s: string) => Math.floor(Date.parse(s) / 864e5);
    const res = await runReverify(db, org.id, new Date('2026-11-30T12:00:00Z'));
    expect(res.slipped).toEqual([w.id]);
    expect(res.reversed).toEqual([]);
    const paused = (await db.select().from(testWindows).where(eq(testWindows.id, w.id)))[0]!;
    expect(paused.status).toBe('verified');
    expect(paused.bookedCents).toBe(verified.bookedCents);
    expect((paused.guard as { accrualPauses: unknown[] }).accrualPauses).toEqual([{ from: day('2026-11-30T12:00:00Z'), to: null, why: 'slipped' }]);
    // The bill counts no day while it is paused.
    expect(pausedDays(paused as never, day('2026-12-01'), day('2026-12-08'))).toBe(7);
    // The saving shows again: the pause closes that day.
    await db.update(testWindows).set({ baseline: verified.baseline }).where(eq(testWindows.id, w.id));
    const back = await runReverify(db, org.id, new Date('2026-12-07T12:00:00Z'));
    expect(back.slipped).toEqual([]);
    expect(((await db.select().from(testWindows).where(eq(testWindows.id, w.id)))[0]!.guard as { accrualPauses: unknown[] }).accrualPauses)
      .toEqual([{ from: day('2026-11-30T12:00:00Z'), to: day('2026-12-07T12:00:00Z'), why: 'slipped' }]);
  });

  it('a test started before the per-lever list (no list stored) still needs every guardrail', async () => {
    const org = await createSampleOrg(db, { ownerId: 'u1' });
    const v = { orgId: org.id, userId: 'u1', rooms: null };
    const load = (s: unknown) => commitInput(db, { ...v, roomId: 'oakland', kind: 'toast', rows: [s] });
    await load(summary({}));
    const w = await startWindow(db, v, { roomId: 'oakland', lever: 'overtime' });
    await load(summary({ weeks: 17, end: Date.UTC(2026, 10, 22), otCut: cut }));
    await runProofLoop(db, org.id, new Date('2026-11-23T12:00:00Z'));
    const g = (await db.select().from(testWindows).where(eq(testWindows.id, w.id)))[0]!.guard as Record<string, unknown>;
    const { required: _r, watched: _w, ...old } = g;
    await db.update(testWindows).set({ guard: { ...old, turnBase: null } }).where(eq(testWindows.id, w.id));
    const res = await runReverify(db, org.id);
    expect(res.reversed).toEqual([]);
    expect(res.unchecked).toEqual([w.id]);
  });
});

// Founder's decision D1 (2026-12-02): each lever has its own written guardrail list.
describe('guardrails by lever', () => {
  const lists = { required: ['avgCheck'], watched: ['turn'] };
  const noTurn = { avgCheck: 30, turn: null };
  const g = (over: Record<string, unknown>, wk: Record<string, number | null> = week) => ({ guardrails: { ...GUARD, avgCheckBase: 30, turnBase: 60, weekly: [wk], ...over } });

  it('every lever that can be tested has a list, and guest spend is required on all of them', () => {
    for (const lever of Object.keys(LEVER_METRIC)) {
      expect(LEVER_GUARDS[lever as keyof typeof LEVER_GUARDS], lever).toBeTruthy();
      expect(guardsFor(lever).required, lever).toContain('avgCheck');
    }
    // Turn time cannot be the guardrail of a test that measures turn time.
    expect([...guardsFor('turns').required, ...guardsFor('turns').watched]).not.toContain('turn');
    // Cutting server-hours must read both.
    expect(guardsFor('labour').required).toEqual(['avgCheck', 'turn']);
    // A lever nobody listed gets the strict rule.
    expect(guardsFor('something-new')).toEqual({ required: ['avgCheck', 'turn'], watched: [] });
  });

  it('no list stored: both are required, as before', () => {
    const res = guardrailCheck(g({}, noTurn), 0);
    expect(res.missing).toBe(true);
    expect(res.ok).toBe(false);
  });

  it('a watched guardrail with no reading does not hold the test up, and is never shown as passed', () => {
    const res = guardrailCheck(g(lists, noTurn), 0);
    expect(res.missing).toBe(false);
    expect(res.breached).toBe(false);
    expect(res.ok).toBe(true);
    const turn = res.rows.find((r: any) => r.key === 'turn')!;
    expect(turn.waived).toBe(true);
    expect(turn.ok).toBe(false);
  });

  it('a watched guardrail with a reading outside its limit still fails the test', () => {
    const res = guardrailCheck(g(lists, { avgCheck: 30, turn: 80 }), 0);
    expect(res.breached).toBe(true);
    expect(res.ok).toBe(false);
  });

  it('a required guardrail with no reading makes the test wait and book nothing', () => {
    const res = guardrailCheck(g(lists, { avgCheck: null, turn: 60 }), 0);
    expect(res.missing).toBe(true);
    const wk = { avgCheck: null, turn: 60 };
    const st = windowState(pilot([80, 82, 79, 81], { guardrails: { ...GUARD, ...lists, avgCheckBase: 30, turnBase: 60, weekly: [wk, wk, wk, wk, wk, wk] } }), { day: 28, controls: true });
    expect(st.status).toBe('waiting');
    expect(st.bookedCents).toBe(0);
  });

  it('a test whose list only watches turn time can verify in a room that does not collect it; one that requires it waits', () => {
    const weekly = [noTurn, noTurn, noTurn, noTurn, noTurn, noTurn];
    const watched = windowState(pilot([80, 82, 79, 81], { guardrails: { ...GUARD, ...lists, avgCheckBase: 30, turnBase: null, weekly } }), { day: 28, controls: true });
    expect(watched.status).toBe('verified');
    expect(watched.gates.find((x: any) => x.key === 'guardrails')!.detail).toBe('average check inside its limit');
    const required = windowState(pilot([80, 82, 79, 81], { guardrails: { ...GUARD, ...guardsFor('labour'), avgCheckBase: 30, turnBase: null, weekly } }), { day: 28, controls: true });
    expect(required.status).toBe('waiting');
    expect(required.bookedCents).toBe(0);
  });

  it('a test of turn time has no turn-time guardrail row', () => {
    const res = guardrailCheck(g(guardsFor('turns')), 0);
    expect(res.rows.map((r: any) => r.key)).toEqual(['avgCheck']);
  });

  // The second leg of a labor test (SKC spec, hybrid levers): a cut that loses guests is not a saving.
  it('labor watches guests: a fall past the limit fails the test, a room that does not count guests is not held up', () => {
    expect(guardsFor('labour').watched).toContain('covers');
    const labour = { ...guardsFor('labour'), coversBase: 1000 };
    const wk = (covers: number | null) => ({ avgCheck: 30, turn: 60, covers });
    const fell = guardrailCheck(g(labour, wk(1000 * (1 - (COVERS_MAX_DROP_PCT + 1) / 100))), 0);
    expect(fell.breached).toBe(true);
    expect(fell.rows.find((r: any) => r.key === 'covers')!.ok).toBe(false);
    const held = guardrailCheck(g(labour, wk(1000 * (1 - (COVERS_MAX_DROP_PCT - 1) / 100))), 0);
    expect(held.breached).toBe(false);
    expect(held.ok).toBe(true);
    // No guest counts (no baseline, or none this week): shown as not checked, never passed, never a hold.
    for (const r of [guardrailCheck(g({ ...guardsFor('labour') }, wk(950)), 0), guardrailCheck(g(labour, wk(null)), 0)]) {
      expect(r.missing).toBe(false);
      expect(r.ok).toBe(true);
      expect(r.rows.find((x: any) => x.key === 'covers')!.waived).toBe(true);
    }
    // A test started before guests were listed stored its own list and is read by it.
    expect(guardrailCheck(g({ required: ['avgCheck', 'turn'], watched: [], coversBase: 1000 }, wk(500)), 0).breached).toBe(false);
  });
});

// Founder's decision D2 (2026-12-02): a test week needs a share of the days the room is open, not 5 of 7.
describe('services a test week needs, by days open', () => {
  const four = (over: Record<string, unknown> = {}) => {
    const p = pilot([80, 82, 79, 81], over);
    p.checkpoints = p.checkpoints.map((c) => ({ ...c, services: 4 }));
    return p;
  };

  it('the share is 5 of 7, rounded up, and unknown open days keep the old 5', () => {
    expect([7, 6, 5, 4, 3, 2, 1].map(minServicesFor)).toEqual([5, 5, 4, 3, 3, 2, 1]);
    for (const x of [undefined, null, 0, 8, 5.5, '5']) expect(minServicesFor(x as never)).toBe(5);
  });

  it('a room open 5 days verifies on 4 counted services; with no open days on file the same weeks do not', () => {
    const open5 = windowState(four({ minServices: minServicesFor(5) }), { day: 28, controls: true });
    expect(open5.status).toBe('verified');
    const unknown = windowState(four(), { day: 28, controls: true });
    expect(unknown.status).toBe('rejected');
    expect(unknown.bookedCents).toBe(0);
  });

  it('a stored value can never ask for more than 5 or fewer than 1', () => {
    expect(windowState(four({ minServices: 9 }), { day: 28, controls: true }).status).toBe('rejected');
    const none = four({ minServices: 0 });
    none.checkpoints = none.checkpoints.map((c) => ({ ...c, services: 0 }));
    expect(windowState(none, { day: 28, controls: true }).status).toBe('rejected');
  });

  it('days open are entered on the restaurant profile and frozen on the test when it starts', async () => {
    const db = await freshDb();
    await db.insert(users).values({ id: 'u1', name: 'U', email: 'u@x.co' });
    const org = await createOwnOrg(db, 'u1', { name: 'Real Group', rooms: [{ name: 'Main Street', seats: 80 }] });
    const v = { orgId: org.id, userId: 'u1', rooms: null };
    const files = toastFixture({});
    const { unknown: _u, ...s } = readToastExports(Object.entries(files).map(([name, text]) => ({ name, text })));
    await commitInput(db, { ...v, roomId: 'main-street', kind: 'toast', rows: [JSON.parse(JSON.stringify(s))] });
    await commitInput(db, { ...v, roomId: 'main-street', kind: 'profile', rows: [{ name: 'Main Street', seats: 80, covers: 900, openDays: 5 }] });
    expect((await loadDataset(db, org.id))!.ds.rooms['main-street'].profile.openDays).toBe(5);
    const w = await startWindow(db, v, { roomId: 'main-street', lever: 'overtime' });
    expect((w.guard as { minServices: number }).minServices).toBe(4);
    // Changing the profile later does not move a running test's rule.
    await commitInput(db, { ...v, roomId: 'main-street', kind: 'profile', rows: [{ name: 'Main Street', seats: 80, covers: 900, openDays: 2 }] });
    expect(((await db.select().from(testWindows).where(eq(testWindows.id, w.id)))[0]!.guard as { minServices: number }).minServices).toBe(4);
  });
});

describe('a verified saving still holding (holdCheck)', () => {
  const base = { baseline: 100, direction: 'down', centsPerUnitWeek: 100, bookedCents: 1000 }; // 10 units a week booked
  it('holds while the week keeps at least half of what was booked', () => {
    expect(holdCheck({ ...base, observed: 90 }).status).toBe('holds');
    expect(holdCheck({ ...base, observed: 100 - 10 * SLIP_SHARE }).status).toBe('holds');
  });
  it('has slipped when less than half is left, or the room is back where it started', () => {
    expect(holdCheck({ ...base, observed: 96 }).status).toBe('slipped');
    expect(holdCheck({ ...base, observed: 104 }).status).toBe('slipped');
  });
  it('reads the week net of the comparison, the way the test did', () => {
    // The room moved 10 down, but the comparison also moved 8 down: 2 units are the change's.
    expect(holdCheck({ ...base, observed: 90, controlDelta: -8, comparison: true }).status).toBe('slipped');
    expect(holdCheck({ ...base, direction: 'up', observed: 112, controlDelta: 1, comparison: true }).status).toBe('holds');
  });
  it('never judges a week it cannot read the same way', () => {
    expect(holdCheck({ ...base, observed: null as unknown as number }).status).toBe('unread');
    expect(holdCheck({ ...base, observed: 90, controlDelta: null, comparison: true }).status).toBe('unread');
    expect(holdCheck({ ...base, bookedCents: 0, observed: 120 }).status).toBe('none');
  });
});
