// Founder's decision D5 (2026-12-02), release record B5.2: results verified
// under earlier rules are measured again as a dry run before anything is
// marked. These fail if the dry run writes, touches the sample, or calls a
// result sound that today's rules would not verify.
import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { billable } from '../lib/data/billing.js';
import { readToastExports } from '../lib/data/toast.js';
import type { Db } from '../server/db/client';
import { auditLog, checkpoints, notifications, testWindows, users } from '../server/db/schema';
import { commitInput, createSampleOrg } from '../server/org';
import { runProofLoop, startWindow, verifiedReview } from '../server/proof';
import { createOwnOrg } from '../server/team';
import { freshDb } from './helpers/db';
import { toastFixture } from './helpers/toast-fixture.js';

// These tests start windows on data that arrived just now; the free shadow month's gate is held in tests/proof-safeguards.test.ts.
vi.mock('../server/billing', async (orig) => ({ ...(await orig<typeof import('../server/billing')>()), refuseInShadow: async () => {} }));

let db: Db;
const cut = Date.UTC(2026, 9, 25);
const NOW = new Date('2026-11-23T12:00:00Z');
const summary = (opts: Parameters<typeof toastFixture>[0]) => {
  const { unknown, ...s } = readToastExports(Object.entries(toastFixture(opts)).map(([name, text]) => ({ name, text })));
  return JSON.parse(JSON.stringify(s));
};
const snapshot = async () => JSON.stringify({ w: await db.select().from(testWindows), c: await db.select().from(checkpoints), a: await db.select().from(auditLog), n: await db.select().from(notifications) });

/** A group with one verified overtime result, measured on its own Toast data. */
async function verifiedGroup(make: 'own' | 'sample') {
  const org = make === 'own' ? await createOwnOrg(db, 'u1', { name: 'Real Group', rooms: [{ name: 'Main Street', seats: 80 }] }) : await createSampleOrg(db, { ownerId: 'u1' });
  const roomId = make === 'own' ? 'main-street' : 'oakland';
  const v = { orgId: org.id, userId: 'u1', rooms: null };
  const load = (s: unknown) => commitInput(db, { ...v, roomId, kind: 'toast', rows: [s] });
  await load(summary({}));
  const w = await startWindow(db, v, { roomId, lever: 'overtime' });
  await load(summary({ weeks: 17, end: Date.UTC(2026, 10, 22), otCut: cut }));
  await runProofLoop(db, org.id, NOW);
  expect((await db.select().from(testWindows).where(eq(testWindows.id, w.id)))[0]!.status).toBe('verified');
  return { org, w, load };
}

beforeEach(async () => {
  db = await freshDb();
  await db.insert(users).values({ id: 'u1', name: 'U', email: 'u@x.co' });
});

describe('the dry run for results verified earlier', () => {
  it('writes nothing', async () => {
    await verifiedGroup('own');
    const before = await snapshot();
    const review = await verifiedReview(db);
    expect(review).toMatchObject({ dryRun: true, wrote: 0, verified: 1 });
    expect(await snapshot()).toBe(before);
  });

  it('a result the data still supports holds, with the same booked amount, and says whether it is billed', async () => {
    const { w } = await verifiedGroup('own');
    const stored = (await db.select().from(testWindows).where(eq(testWindows.id, w.id)))[0]!;
    const r = (await verifiedReview(db)).results[0]!;
    expect(r.windowId).toBe(w.id);
    expect(r.today!.status).toBe('verified');
    expect(r.today!.bookedCents).toBe(stored.bookedCents);
    expect(r.today!.method).toBe(stored.method);
    // Decision D3: before/after only is shown, never billed, and the dry run says which it is. With 17 weeks of its own
    // the overtime test is read against its guests (guest_adjusted), which bills (Ramidu, 2026-12-10).
    expect(stored.method).toBe('guest_adjusted');
    expect(r.outcome).toBe(billable(stored) ? 'holds' : 'holds_shown_not_billed');
  });

  it('a result today’s data no longer supports would be pending review, with the reason, and is left verified', async () => {
    const { w, load } = await verifiedGroup('own');
    // The group replaces its export with one where overtime never fell.
    await load(summary({ weeks: 17, end: Date.UTC(2026, 10, 22) }));
    const review = await verifiedReview(db);
    const r = review.results[0]!;
    expect(r.outcome).toBe('would_be_pending_review');
    expect(r.today!.status).not.toBe('verified');
    expect(r.today!.bookedCents).toBe(0);
    expect(r.why.length).toBeGreaterThan(10);
    expect(review.wouldBePendingReview).toBe(1);
    // A dry run: the stored result is untouched.
    const after = (await db.select().from(testWindows).where(eq(testWindows.id, w.id)))[0]!;
    expect(after.status).toBe('verified');
    expect(after.bookedCents).toBe(r.stored.bookedCents);
  });

  it('a result verified before the per-lever list is read with its lever’s list', async () => {
    const { w } = await verifiedGroup('own');
    const g = (await db.select().from(testWindows).where(eq(testWindows.id, w.id)))[0]!.guard as Record<string, unknown>;
    const { required: _r, watched: _w, ...old } = g;
    // An old record: no list stored, and no turn-time baseline was ever taken.
    await db.update(testWindows).set({ guard: { ...old, turnBase: null } }).where(eq(testWindows.id, w.id));
    const r = (await verifiedReview(db)).results[0]!;
    // Overtime only watches turn time, so the missing reading does not undo the result.
    expect(r.today!.status).toBe('verified');
  });

  it('the sample’s results are not reviewed', async () => {
    await verifiedGroup('sample');
    expect(await verifiedReview(db)).toMatchObject({ verified: 0, results: [] });
  });
});
