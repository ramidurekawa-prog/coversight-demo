// B9.1: lists filter in SQL before they limit. A scoped reader's activity
// feed is full even when another room is busier; notifications are marked read
// by id in scope, and "all" means all; the task check reads only what it checks.
import { and, eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';

import { activity } from '../server/activity';
import type { Db } from '../server/db/client';
import { auditLog, notificationReads, notifications, tasks, users } from '../server/db/schema';
import { listNotifications, markRead } from '../server/notify';
import { createSampleOrg } from '../server/org';
import { verifyTasks } from '../server/tasks';
import { freshDb } from './helpers/db';

let db: Db;
let orgId: string;
let otherOrg: string;
const owner = () => ({ orgId, userId: 'u1', role: 'owner' as const, rooms: null });
const gm = (rooms: string[]) => ({ orgId, userId: 'u2', role: 'gm' as const, rooms });

beforeEach(async () => {
  db = await freshDb();
  await db.insert(users).values([{ id: 'u1', name: 'Owner', email: 'u1@x.co' }, { id: 'u2', name: 'GM', email: 'u2@x.co' }, { id: 'u9', name: 'Other', email: 'u9@x.co' }]);
  orgId = (await createSampleOrg(db, { ownerId: 'u1' })).id;
  otherOrg = (await createSampleOrg(db, { ownerId: 'u9' })).id; // same room slugs, another tenant
});

describe('the activity feed filters by room before it limits', () => {
  it('a scoped reader still gets a full feed when another room is much busier', async () => {
    const at = (i: number) => new Date(Date.UTC(2026, 9, 1, 0, 0, i));
    const row = (i: number, detail: Record<string, unknown>) => ({ orgId, userId: 'u1', action: 'input.committed', detail, at: at(i) });
    await db.insert(auditLog).values(Array.from({ length: 45 }, (_, i) => row(i, { roomId: 'berkeley', n: i })));
    await db.insert(auditLog).values(Array.from({ length: 5 }, (_, i) => row(50 + i, i % 2 ? {} : { roomId: '' }))); // group lines: no room
    await db.insert(auditLog).values(Array.from({ length: 120 }, (_, i) => row(100 + i, { roomId: 'oakland' })));
    await db.insert(auditLog).values({ orgId: otherOrg, userId: 'u9', action: 'input.committed', detail: { roomId: 'berkeley' }, at: at(400) });

    // Changed on purpose (B1.7): lines with no room are group events, kept for owners and admins
    // (and the person who did them). A GM's feed is their room's lines, and it is still full.
    const mine = await activity(db, gm(['berkeley']));
    expect(mine).toHaveLength(40);
    expect(mine.every((a) => a.room === 'berkeley')).toBe(true);
    expect(mine[0]!.at).toEqual(at(44));
    expect(mine[39]!.at).toEqual(at(5));
    expect((await activity(db, owner())).slice(1).every((a) => a.room === 'oakland')).toBe(true);
    // No rooms at all: group lines only. The five above and the group's own "created" line, for an owner; none for a GM.
    expect((await activity(db, { ...owner(), rooms: [] }, 200)).map((a) => a.room)).toEqual([null, null, null, null, null, null]);
    expect(await activity(db, gm([]), 200)).toEqual([]);
  });
});

describe('marking notifications read', () => {
  const note = (i: number, roomId: string | null, userId: string | null = null) => ({ orgId, roomId, userId, kind: 'x', title: `n${i}`, createdAt: new Date(Date.UTC(2026, 9, 1, 0, 0, i)) });

  it('"all" clears every unread one in scope, past the newest 200 and past one batch', async () => {
    await db.insert(notifications).values(Array.from({ length: 520 }, (_, i) => note(i, i % 2 ? 'oakland' : null)));
    await db.insert(notifications).values([note(600, 'berkeley'), note(601, 'oakland', 'u1')]);
    const g = gm(['oakland']);
    expect((await listNotifications(db, g)).unread).toBe(520);
    expect(await markRead(db, g, 'all')).toBe(520);
    expect((await listNotifications(db, g)).unread).toBe(0);
    expect(await markRead(db, g, 'all')).toBe(0);
    // Berkeley's note and the owner's own note were not theirs to clear.
    const read = new Set((await db.select().from(notificationReads)).map((r) => r.notificationId));
    const left = (await db.select().from(notifications).where(eq(notifications.orgId, orgId))).filter((n) => !read.has(n.id));
    expect(left.map((n) => n.title).sort()).toEqual(['n600', 'n601']);
  });

  it('accepts only ids the viewer may see, however old, and ignores anything that is not an id', async () => {
    const made = await db.insert(notifications).values([note(0, 'oakland'), note(1, 'berkeley'), note(2, null, 'u1'), note(3, null)]).returning();
    const [theirs] = await db.insert(notifications).values({ ...note(4, 'oakland'), orgId: otherOrg }).returning();
    await db.insert(notifications).values(Array.from({ length: 210 }, (_, i) => note(10 + i, 'oakland'))); // the first four are now past the newest 200
    const g = gm(['oakland']);
    expect(await markRead(db, g, [...made.map((n) => n.id), theirs!.id, 'not-an-id', 7, null])).toBe(2); // Oakland's and the group's
    const seen = await listNotifications(db, owner(), 400);
    expect(seen.unread).toBe(214);
    expect(await markRead(db, g, undefined)).toBe(0);
    expect(await markRead(db, g, { ids: 'all' })).toBe(0);
    expect((await listNotifications(db, { orgId: otherOrg, userId: 'u9', role: 'owner', rooms: null })).unread).toBe(1);
  });
});

describe('checking tasks', () => {
  it('reads done and mismatched tasks and open staffing changes, and no other open task', async () => {
    const t = (title: string, status: 'open' | 'done' | 'mismatch' | 'verified' | 'cancelled', expect: unknown) => ({ orgId, roomId: 'oakland', approvalId: `a-${title}`, title, system: 'Toast', steps: [], status, expect, createdBy: 'u1' });
    await db.insert(tasks).values([
      t('open price', 'open', { type: 'price', dish: 'salmon', price: 30 }),
      t('open, nothing to check', 'open', {}),
      t('open shift', 'open', { type: 'shift' }),
      t('done price', 'done', { type: 'price', dish: 'salmon', price: 30 }),
      t('mismatch', 'mismatch', { type: 'price', dish: 'salmon', price: 30 }),
      t('verified', 'verified', { type: 'price', dish: 'salmon', price: 30 }),
      t('cancelled', 'cancelled', {}),
    ] as never);
    await db.insert(tasks).values({ ...t('other group', 'done', {}), orgId: otherOrg } as never);
    expect((await verifyTasks(db, orgId)).checked).toBe(3);
    expect(await db.select().from(tasks).where(and(eq(tasks.orgId, orgId), eq(tasks.status, 'open')))).toHaveLength(3);
  });
});
