// The nightly seal (server/seal.ts): untouched history verifies, and any change to an old row, even one made with
// the lock lifted, shows.
import { and, eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';

import type { Db } from '../server/db/client';
import { actions, auditLog, auditSeals, notifications, users } from '../server/db/schema';
import { opsHealth } from '../server/ops-health';
import { runUnit } from '../server/jobs';
import { sealGroup, verifySeals } from '../server/seal';
import { freshDb } from './helpers/db';
import { realGroup } from './helpers/real-group';
import { unlocked } from './helpers/unlocked';

let db: Db;
let orgId: string;
const H = 36e5;
const at = (h: number) => new Date(Date.now() + h * H);

beforeEach(async () => {
  db = await freshDb();
  ({ orgId } = await realGroup(db, 'ua', 'Harbor', { days: false }));
  await db.insert(auditLog).values({ orgId, userId: 'ua', action: 'first', detail: { b: 1, a: [2, null] } });
  await db.insert(actions).values([{ orgId, key: 'fences', value: { x: 1 } }, { orgId, key: 'sous.thread', value: { t: 1 }, userId: 'ua' }]);
});

describe('the nightly seal', () => {
  it('chains each night to the one before, seals only settled rows, and reads them all back', async () => {
    expect(await sealGroup(db, orgId, at(0))).toMatchObject({ ok: true, sealed: 0 }); // under an hour old: not yet
    const one = await sealGroup(db, orgId, at(2)) as { sealed: number };
    expect(one.sealed).toBeGreaterThanOrEqual(2);
    await db.insert(auditLog).values({ orgId, action: 'second', at: at(3) });
    expect(await sealGroup(db, orgId, at(26))).toMatchObject({ ok: true, sealed: 1, seals: 3 });
    const seals = await db.select().from(auditSeals).where(eq(auditSeals.orgId, orgId)).orderBy(auditSeals.seq);
    expect(seals.map((s) => s.prevSha256)).toEqual(['', seals[0]!.sha256, seals[1]!.sha256]);
    expect(await verifySeals(db, orgId)).toMatchObject({ seals: 3, checked: 3, broken: [] });
  });

  it('holds when an account is deleted and when a conversation is saved again', async () => {
    await sealGroup(db, orgId, at(2));
    await db.update(actions).set({ value: { t: 2 } }).where(and(eq(actions.orgId, orgId), eq(actions.key, 'sous.thread')));
    await db.delete(users).where(eq(users.id, 'ua'));
    expect((await verifySeals(db, orgId)).broken).toEqual([]);
  });

  it('finds a changed, a removed and a slipped-in row, and a changed seal, and tells the owner', async () => {
    await sealGroup(db, orgId, at(2));
    const first = eq(auditLog.action, 'first');
    await unlocked(db, auditLog, () => db.update(auditLog).set({ detail: { b: 2 } }).where(first));
    expect((await verifySeals(db, orgId)).broken).toEqual([1]);
    await unlocked(db, auditLog, () => db.update(auditLog).set({ detail: { b: 1, a: [2, null] } }).where(first));
    expect((await verifySeals(db, orgId)).broken).toEqual([]);
    const [slip] = await db.insert(auditLog).values({ orgId, action: 'slipped in', at: at(-1) }).returning({ id: auditLog.id });
    expect((await verifySeals(db, orgId)).broken).toEqual([1]);
    await unlocked(db, auditLog, () => db.delete(auditLog).where(eq(auditLog.id, slip!.id)));
    await unlocked(db, auditLog, () => db.delete(auditLog).where(first));
    const run = await runUnit(db, 'seal', orgId, { now: at(26) });
    expect(run).toMatchObject({ ok: false, detail: { broken: [1] } });
    expect(await db.select().from(notifications).where(eq(notifications.kind, 'team.history'))).toHaveLength(1);
    const health = await opsHealth(db, { orgId, role: 'owner', rooms: null });
    expect(health.alerts).toContain('history.changed');
    expect(health.guard).toMatchObject({ seal: { broken: 1 } });
    // Covering it with a new fingerprint breaks the chain after it.
    await unlocked(db, auditSeals, () => db.update(auditSeals).set({ sha256: 'x' }).where(eq(auditSeals.seq, 1)));
    expect((await verifySeals(db, orgId)).broken).toContain(2);
  });
});
