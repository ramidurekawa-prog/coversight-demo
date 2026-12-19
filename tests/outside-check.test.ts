// The outside check (Ramidu, 2026-12-18): an accountant outside the group signs off on an approved month's
// savings statement through a one-time link, or declines with a reason; and the public scorecard counts it.
import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';

import { ATTEST_CHECKS, attestState, buildStatement, canonical, readDecision, statementCode } from '../lib/data/attest.js';
import { doorFor } from '../lib/auth/gate.js';
import backtest from '../lib/data/scorecard/backtest.json';
import { backtestSummary, LIVE_FLOOR, liveSummary, scorecardOpen } from '../lib/data/scorecard.js';
import { decideAttestation, listAttestations, loadAttestation, requestAttestation, signedStatements } from '../server/attest';
import type { Db } from '../server/db/client';
import { auditLog, memberships, notifications, snapshots, testWindows, users } from '../server/db/schema';
import { createSampleOrg } from '../server/org';
import { liveScorecard } from '../server/scorecard';
import { createOwnOrg } from '../server/team';
import { approveMonth, booksAgree, dataSince } from './helpers/billing';
import { freshDb } from './helpers/db';

const ticked = Object.fromEntries(ATTEST_CHECKS.map((c) => [c.key, true]));
const sign = { decision: 'signed', name: 'Dana Ruiz', firm: 'Ruiz & Co. CPAs', credential: 'CPA, California', checks: ticked };

describe('the statement, in pure terms', () => {
  it('is the approved package as approved, with a code from its contents', () => {
    const approval = { by: { name: 'Elena Park' }, at: '2026-11-03T10:00:00Z', version: 2, accruals: [{ windowId: 'w1', title: 'Overtime', roomId: 'a', days: 31, opCents: 12400, booksCents: 10000, cents: 10000 }] };
    const st = buildStatement({ group: 'Harbor', period: '2026-10', approval, roomName: () => 'Harbor Grill', methodOf: () => 'switchback' });
    expect(st).toMatchObject({ group: 'Harbor', period: '2026-10', approvedBy: 'Elena Park', approval: 2, totals: { measuredCents: 12400, reconciledCents: 10000, notInBooksCents: 2400 } });
    expect(st.lines[0]).toMatchObject({ room: 'Harbor Grill', method: 'Alternating days at this restaurant', countedCents: 10000 });
    // Same contents, same text, in any key order.
    expect(canonical({ b: 1, a: [2, { d: 3, c: 4 }] })).toBe(canonical({ a: [2, { c: 4, d: 3 }], b: 1 }));
    expect(statementCode('3f2a91c07d4e99')).toBe('3F2A-91C0-7D4E');
  });

  it('a sign-off needs every check, a name and a firm; a decline needs a reason', () => {
    expect(readDecision({ ...sign, checks: { books: true } })).toMatchObject({ ok: false, error: expect.stringMatching(/Tick each thing/) });
    expect(readDecision({ ...sign, firm: '' })).toMatchObject({ ok: false });
    expect(readDecision({ decision: 'declined', name: 'Dana Ruiz', note: '' })).toMatchObject({ ok: false, error: expect.stringMatching(/what you could not confirm/) });
    expect(readDecision(sign)).toMatchObject({ ok: true, decision: { kind: 'signed', checks: ATTEST_CHECKS.map((c) => c.key) } });
    expect(readDecision({ decision: 'maybe' })).toMatchObject({ ok: false });
  });

  it('knows when a link has expired and when a sign-off no longer covers the month', () => {
    const req = { hash: 'h1', expiresAt: '2026-12-01T00:00:00Z' };
    expect(attestState(req, { now: Date.parse('2026-11-30T00:00:00Z'), currentHash: 'h1' })).toBe('requested');
    expect(attestState(req, { now: Date.parse('2026-12-02T00:00:00Z'), currentHash: 'h1' })).toBe('expired');
    expect(attestState(req, { now: 0, currentHash: 'h2' })).toBe('superseded');
    expect(attestState({ ...req, decision: { kind: 'signed' } }, { now: Date.parse('2027-01-01'), currentHash: 'h1' })).toBe('signed');
    expect(attestState({ ...req, decision: { kind: 'signed' } }, { currentHash: 'h2' })).toBe('superseded');
  });

  it('the outside pages open without a sign-in, and nothing else new does', () => {
    expect(doorFor({ pathname: '/attest/abc/', signedIn: false, hasDatabase: true })).toBeNull();
    expect(doorFor({ pathname: '/scorecard/', signedIn: false, hasDatabase: true })).toBeNull();
    expect(doorFor({ pathname: '/accountant/', signedIn: false, hasDatabase: true })).toMatch(/^\/login/);
  });
});

describe('the outside check, in the database', () => {
  let db: Db;
  let orgId: string;
  const acct = () => ({ orgId, userId: 'u2', role: 'accountant' as const, rooms: null });
  const gm = () => ({ orgId, userId: 'u3', role: 'gm' as const, rooms: null });
  beforeEach(async () => {
    db = await freshDb();
    await db.insert(users).values([{ id: 'u1', name: 'Owner', email: 'owner@example.com' }, { id: 'u2', name: 'Elena Park', email: 'elena@example.com' }, { id: 'u3', name: 'Gil', email: 'gil@example.com' }]);
    orgId = (await createOwnOrg(db, 'u1', { name: 'Harbor Hospitality', rooms: [{ name: 'Harbor Grill', seats: 90 }] })).id;
    await db.insert(memberships).values([{ orgId, userId: 'u2', role: 'accountant' }, { orgId, userId: 'u3', role: 'gm' }]);
    await db.insert(testWindows).values({
      orgId, roomId: 'harbor-grill', lever: 'labour', metric: 'idleServerHours', title: 'Labor: one fewer server on quiet hours', direction: 'down', baseline: 30, centsPerUnitWeek: 1900,
      startedAt: '2026-08-08', guard: { avgCheckBase: 30, turnBase: 70 }, status: 'verified', method: 'switchback', bookedCents: 2800, lowCents: 2800, closedAt: new Date('2026-09-05T12:00:00Z'),
    });
    await dataSince(db, orgId);
  });

  it('only an approved month goes out, and only to who reads the books', async () => {
    await expect(requestAttestation(db, acct(), '2026-10')).rejects.toThrow(/Approve the 2026-10 package/);
    await approveMonth(db, acct(), '2026-10');
    await expect(requestAttestation(db, gm(), '2026-10')).rejects.toThrow(/owner, admin or accountant/);
    await expect(requestAttestation(db, acct(), 'October')).rejects.toThrow(/YYYY-MM/);
  });

  it('signs once through the link, tells the group, and the statement is frozen as approved', async () => {
    await approveMonth(db, acct(), '2026-10');
    const opened = await requestAttestation(db, acct(), '2026-10');
    expect(opened.token.length).toBeGreaterThan(20);
    // Only the hash of the link is kept.
    const [row] = await db.select().from(snapshots).where(eq(snapshots.kind, 'attest.2026-10'));
    expect(JSON.stringify(row!.data)).not.toContain(opened.token);
    const seen = await loadAttestation(db, opened.token);
    expect(seen).toMatchObject({ state: 'requested', code: opened.code, statement: { group: 'Harbor Hospitality', period: '2026-10', approvedBy: 'Elena Park' } });
    expect(seen!.statement.lines[0]).toMatchObject({ room: 'Harbor Grill', method: 'Alternating days at this restaurant' });
    expect(await loadAttestation(db, 'x'.repeat(32))).toBeNull();

    await expect(decideAttestation(db, opened.token, { ...sign, checks: {} })).rejects.toThrow(/Tick each thing/);
    const done = await decideAttestation(db, opened.token, sign);
    expect(done).toMatchObject({ period: '2026-10', decision: { kind: 'signed', name: 'Dana Ruiz', firm: 'Ruiz & Co. CPAs' } });
    await expect(decideAttestation(db, opened.token, sign)).rejects.toThrow(/already on file/);
    expect((await db.select().from(notifications).where(eq(notifications.orgId, orgId))).map((n) => n.kind)).toContain('attest.signed');
    expect((await db.select().from(auditLog).where(eq(auditLog.orgId, orgId))).map((a) => a.action)).toEqual(expect.arrayContaining(['attest.requested', 'attest.signed']));
    const [listed] = await listAttestations(db, acct());
    expect(listed).toMatchObject({ period: '2026-10', state: 'signed', decision: { name: 'Dana Ruiz' } });
    expect(JSON.stringify(listed)).not.toMatch(/tokenHash/);
    // Signed and unchanged: nothing left to check.
    await expect(requestAttestation(db, acct(), '2026-10')).rejects.toThrow(/already signed off/);
  });

  it('a change after sending makes the link stop and the sign-off stop covering the month', async () => {
    await approveMonth(db, acct(), '2026-10');
    const opened = await requestAttestation(db, acct(), '2026-10');
    const wid = (await db.select().from(testWindows))[0]!.id;
    await booksAgree(db, acct(), '2026-10', { [wid]: 1000 });
    await expect(decideAttestation(db, opened.token, sign)).rejects.toThrow(/changed this month’s statement/);
    // Approved again with the new books: a new link, and the old one is closed.
    const { saveAction } = await import('../server/actions');
    await saveAction(db, acct(), { roomId: '', key: 'billing', value: { status: 'approved', period: '2026-10' } });
    const again = await requestAttestation(db, acct(), '2026-10');
    expect(again.code).not.toBe(opened.code);
    expect(await loadAttestation(db, opened.token)).toBeNull();
    expect(await decideAttestation(db, again.token, { decision: 'declined', name: 'Dana Ruiz', note: 'Account 6010 shows less than this for October.' })).toMatchObject({ decision: { kind: 'declined' } });
    expect((await listAttestations(db, acct()))[0]).toMatchObject({ state: 'declined' });
  });

  it('a sample group never sends its figures out, and the scorecard never counts a sample', async () => {
    const sample = (await createSampleOrg(db, { ownerId: 'u1' })).id;
    await expect(requestAttestation(db, { orgId: sample, userId: 'u1', role: 'owner' }, '2026-09')).rejects.toThrow(/never sent for an outside check/);
    await approveMonth(db, acct(), '2026-10');
    await decideAttestation(db, (await requestAttestation(db, acct(), '2026-10')).token, sign);
    expect(await signedStatements(db)).toEqual({ signed: 1, declined: 0, groups: 1 });
    const live = await liveScorecard(db);
    // One real restaurant: the counts show, the dollar figure waits for the floor.
    expect(live.tests).toMatchObject({ verified: 1, closed: 1 });
    expect(live.savings).toMatchObject({ restaurants: 1, shown: false });
    expect(live.savings.weeklyCents).toBeUndefined();
    expect(live.statements.signed).toBe(1);
  });
});

describe('the public scorecard, in pure terms', () => {
  it('sums the backtest store by store, from the run’s own rows', () => {
    const bt = backtestSummary(backtest);
    expect(bt.claim).toBe('sim');
    expect(bt.covercast!.stores).toBe(backtest.covercast.length);
    expect(bt.covercast!.beat).toBe(backtest.covercast.filter((s) => s.wape! < s.usualWape!).length);
    expect(bt.covercast!.wape).toBeLessThan(bt.covercast!.usualWape);
    expect(bt.pricelab!.changes).toBe(backtest.pricelab.reduce((t, s) => t + s.changes, 0));
    expect(bt.source?.license).toBe('CC BY 4.0');
  });

  it('shows a figure built from restaurants only past the floor', () => {
    const two = liveSummary({ restaurants: 2, rooms: [{ wape: 10, coverage: 80 }, { wape: 12, coverage: 82 }], tests: { verified: 2, rejected: 1, reversed: 0, running: 1, verifiedRooms: 2, verifiedWeeklyCents: 90000 } });
    expect(two.forecast).toMatchObject({ shown: false, restaurants: 2 });
    expect(two.forecast.wape).toBeUndefined();
    expect(two.savings).toMatchObject({ shown: false });
    expect(two.tests).toMatchObject({ closed: 3, heldShare: 67 });
    const three = liveSummary({ restaurants: 3, rooms: [{ wape: 10, coverage: 80 }, { wape: 12, coverage: 82 }, { wape: 14, coverage: 70 }], tests: { verified: 3, rejected: 0, reversed: 0, running: 0, verifiedRooms: LIVE_FLOOR, verifiedWeeklyCents: 90000 } });
    expect(three.forecast).toMatchObject({ shown: true, wape: 12, coverage: 80 });
    expect(three.savings).toMatchObject({ shown: true, weeklyCents: 90000, perRestaurantWeeklyCents: 30000 });
    expect(liveSummary({ database: false }).database).toBe(false);
    // Linked from Proof and listed by search engines only once savings stand on the floor's restaurants.
    expect([scorecardOpen(two), scorecardOpen(three), scorecardOpen(liveSummary({ database: false })), scorecardOpen(null)]).toEqual([false, true, false, false]);
  });
});
