// Today's action list (Ramidu, 2026-12-10): every approved change gets a person and a date, the person is told and
// reminded, and nothing about it skips the task rules (staleness, who may see it, accountants keep the books).
import { and, eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';

import type { Db } from '../server/db/client';
import { memberships, notifications, taskEvents, tasks, users } from '../server/db/schema';
import { createSampleOrg } from '../server/org';
import { assignTask, createTask, listTasks, nudgeTask, remindTaskOwners, updateTask } from '../server/tasks';
import { freshDb } from './helpers/db';

let db: Db;
let orgId: string;
const owner = () => ({ orgId, userId: 'u1', role: 'owner' as const, rooms: null });
const ot = { roomId: 'oakland', approvalId: 'today:ot', title: 'Review Ana’s overtime before Thursday', system: '7shifts', diff: [] as [string, string, string][] };

beforeEach(async () => {
  db = await freshDb();
  await db.insert(users).values([
    { id: 'u1', name: 'Owner One', email: 'u1@x.co' },
    { id: 'gm', name: 'Marcus Rivera', email: 'gm@x.co' },
    { id: 'books', name: 'Ada Books', email: 'b@x.co' },
    { id: 'other', name: 'Berkeley GM', email: 'o@x.co' },
  ]);
  orgId = (await createSampleOrg(db, { ownerId: 'u1' })).id;
  await db.insert(memberships).values([
    { orgId, userId: 'gm', role: 'gm', rooms: ['oakland'] },
    { orgId, userId: 'books', role: 'accountant', rooms: null },
    { orgId, userId: 'other', role: 'gm', rooms: ['berkeley'] },
  ]);
});

describe('who makes it, and by when', () => {
  it('gives an approved change to a teammate by a date, tells them once, and lists it with the owner', async () => {
    const t = await createTask(db, owner(), ot);
    const got = await assignTask(db, owner(), t.id, { ownerId: 'gm', dueOn: '2026-12-11' }, { version: t.version });
    expect(got).toMatchObject({ ownerId: 'gm', dueOn: '2026-12-11' });
    const [listed] = await listTasks(db, orgId, null, 'owner');
    expect(listed).toMatchObject({ owner: 'Marcus Rivera', ownerId: 'gm', due: '2026-12-11' });
    const told = await db.select().from(notifications).where(eq(notifications.kind, 'task.owner'));
    expect(told).toHaveLength(1);
    expect(told[0]).toMatchObject({ userId: 'gm', title: expect.stringMatching(/^Yours to make: Review Ana.s overtime before Thursday$/) });
    const events = await db.select().from(taskEvents).where(eq(taskEvents.taskId, t.id));
    expect(events.filter((e) => e.event === 'owner' || e.event === 'due').map((e) => e.event).sort()).toEqual(['due', 'owner']);
    // The same owner again tells nobody twice and writes nothing.
    await assignTask(db, owner(), t.id, { ownerId: 'gm', dueOn: '2026-12-11' });
    expect(await db.select().from(notifications).where(eq(notifications.kind, 'task.owner'))).toHaveLength(1);
  });

  it('refuses an accountant, someone without the room, a made-up date and a stale read', async () => {
    const t = await createTask(db, owner(), ot);
    await expect(assignTask(db, owner(), t.id, { ownerId: 'books', dueOn: null })).rejects.toThrow(/don’t have this room/);
    await expect(assignTask(db, owner(), t.id, { ownerId: 'other', dueOn: null })).rejects.toThrow(/don’t have this room/);
    await expect(assignTask(db, owner(), t.id, { ownerId: 'gm', dueOn: '2026-02-31x' })).rejects.toThrow();
    await assignTask(db, owner(), t.id, { ownerId: 'gm', dueOn: null }, { version: t.version });
    await expect(assignTask(db, owner(), t.id, { ownerId: 'u1', dueOn: null }, { version: t.version })).rejects.toThrow(/Someone else changed this/);
  });

  it('an accountant may not give work out, and a finished change has no owner to change', async () => {
    const t = await createTask(db, owner(), ot);
    await expect(assignTask(db, { orgId, userId: 'books', role: 'accountant' as const, rooms: null }, t.id, { ownerId: 'gm', dueOn: null })).rejects.toThrow();
    await updateTask(db, owner(), t.id, 'cancel');
    await expect(assignTask(db, owner(), t.id, { ownerId: 'gm', dueOn: null })).rejects.toThrow(/finished/);
  });
});

describe('nudges and reminders', () => {
  it('a nudge reaches the owner once a day, never yourself, and only while it is not made', async () => {
    const t = await createTask(db, owner(), ot);
    await expect(nudgeTask(db, owner(), t.id)).rejects.toThrow(/Give it to someone first/);
    await assignTask(db, owner(), t.id, { ownerId: 'gm', dueOn: '2026-12-11' });
    const at = new Date('2026-12-10T18:00:00Z');
    expect(await nudgeTask(db, owner(), t.id, at)).toEqual({ sent: true });
    expect(await nudgeTask(db, owner(), t.id, at)).toEqual({ sent: false });
    const n = await db.select().from(notifications).where(eq(notifications.kind, 'task.nudge'));
    expect(n).toHaveLength(1);
    expect(n[0]!.userId).toBe('gm');
    await expect(nudgeTask(db, { orgId, userId: 'gm', role: 'gm' as const, rooms: ['oakland'] }, t.id, at)).rejects.toThrow(/yours/);
    await updateTask(db, owner(), t.id, 'done');
    await expect(nudgeTask(db, owner(), t.id, at)).rejects.toThrow(/not made yet/);
  });

  it('the daily run reminds owners of changes due tomorrow, today or late, once per stage', async () => {
    const t = await createTask(db, owner(), ot);
    await assignTask(db, owner(), t.id, { ownerId: 'gm', dueOn: '2026-12-11' });
    const before = new Date('2026-12-09T15:00:00Z');
    expect(await remindTaskOwners(db, orgId, before)).toEqual({ sent: 0 }); // due in two days
    const eve = new Date('2026-12-10T15:00:00Z');
    expect(await remindTaskOwners(db, orgId, eve)).toEqual({ sent: 1 });
    expect(await remindTaskOwners(db, orgId, eve)).toEqual({ sent: 0 });
    const late = new Date('2026-12-12T15:00:00Z');
    expect(await remindTaskOwners(db, orgId, late)).toEqual({ sent: 1 });
    const titles = (await db.select().from(notifications).where(and(eq(notifications.kind, 'task.due'), eq(notifications.userId, 'gm')))).map((x) => x.title).sort();
    expect(titles.map((x) => x.replace(/[’']/g, '’'))).toEqual(['Due tomorrow: Review Ana’s overtime before Thursday', 'Late: Review Ana’s overtime before Thursday']);
    // Made: no more reminders.
    await updateTask(db, owner(), t.id, 'done');
    expect(await remindTaskOwners(db, orgId, new Date('2026-12-13T15:00:00Z'))).toEqual({ sent: 0 });
    expect((await db.select().from(tasks)).length).toBe(1);
  });
});
