// One action update succeeds or fails on all three pages (handoff of 2026-12-18, fix 2).
// A finding accepted in the weekly meeting and committed to This week's plan is one task on Today. A step taken
// on Today, in the meeting or on This week moves the task, the meeting action and the plan item in one
// transaction; a failure after the first write undoes every write and reaches the caller.
import { and, eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { SEED } from '../lib/data/seed.js';
import { deriveRoom } from '../lib/data/model.js';
import { buildAgenda, setOutcome, startState } from '../lib/data/page/meeting.js';
import type { Db } from '../server/db/client';
import { auditLog, meetingActions, taskEvents, tasks, users } from '../server/db/schema';
import { createSampleOrg } from '../server/org';
import { finalizeMeeting, loadMeeting, saveMeeting, startMeeting, updateAction } from '../server/page/meeting';
import { commitWeekPlan, loadWeekPlan, updateWeekPlanItem } from '../server/page/week';
import { updateTask } from '../server/tasks';
import { freshDb } from './helpers/db';

// The plan's write can be made to fail on demand: the last write of a linked step, after the task's and the action's.
const fail = vi.hoisted(() => ({ planWrite: false }));
vi.mock('../server/action-lock', async (orig) => {
  const real = await orig<typeof import('../server/action-lock')>();
  return { ...real, writeAction: (async (db, row) => { if (fail.planWrite && row.key === 'week.plan') throw new Error('forced failure writing the plan'); return real.writeAction(db, row); }) as typeof real.writeAction };
});

type Item = { id: string; title: string };
type Agenda = { roomId: string; items: Item[] };
type St = ReturnType<typeof startState>;
type Who = { orgId: string; userId: string; role: 'owner'; rooms: null };
const MEETING = new Date('2026-11-10T17:00:00Z');
const WEEK = new Date('2026-10-27T12:00:00Z');

let db: Db;
let orgId: string;
const owner = (): Who => ({ orgId, userId: 'u1', role: 'owner', rooms: null });
beforeEach(async () => {
  fail.planWrite = false;
  db = await freshDb();
  await db.insert(users).values([{ id: 'u1', name: 'Maria', email: 'u@x.co' }]);
  orgId = (await createSampleOrg(db, { ownerId: 'u1' })).id;
  // The vendor finding: accepted in the meeting (its task on Today) and committed to the week's plan.
  const v = owner();
  const before = await loadMeeting(db, v, 'oakland', MEETING);
  const agenda = buildAgenda(deriveRoom(SEED, 'oakland'), { sample: true, now: MEETING, actions: before.actions }) as unknown as Agenda;
  const live = (await startMeeting(db, v, { roomId: 'oakland', agenda, attendees: ['Maria'] }, MEETING)).live!;
  const it = agenda.items.find((x) => x.id === 'dec:vendor')!;
  const state = setOutcome(live.state as St, it, { status: 'accepted', action: { title: it.title, owner: 'Maria', due: '2026-11-13', priority: 'normal', doneWhen: 'Confirmed in writing', approval: 'None' } }, MEETING) as St;
  const saved = await saveMeeting(db, v, { id: live.id, version: live.version, state }, MEETING);
  await finalizeMeeting(db, v, { id: live.id, version: saved.version, state }, new Date(MEETING.getTime() + 10 * 60_000));
  await commitWeekPlan(db, v, { roomId: 'oakland', week: '2026-10-19', items: [{ id: 'vendor', owner: 'Maria', due: '2026-10-30' }] }, WEEK);
});

/** What every page reads for the vendor finding: the task, the meeting action, the plan item, and their history. */
async function state() {
  const [t] = await db.select().from(tasks).where(and(eq(tasks.orgId, orgId), eq(tasks.roomId, 'oakland'), eq(tasks.approvalId, 'agent:vendor')));
  const [a] = await db.select().from(meetingActions).where(and(eq(meetingActions.orgId, orgId), eq(meetingActions.sourceKey, 'finding:vendor')));
  const plan = (await loadWeekPlan(db, orgId, 'oakland')).plan!;
  const lines = await db.select().from(taskEvents).where(eq(taskEvents.orgId, orgId));
  const audit = await db.select().from(auditLog).where(eq(auditLog.orgId, orgId));
  return { task: t!.status, taskVersion: t!.version, action: a!.status, actionVersion: a!.version, item: plan.items.find((i) => i.id === 'vendor')!.status, lines: lines.length, audit: audit.length, taskId: t!.id, actionId: a!.id };
}

describe('the step lands on every page', () => {
  it('Done on Today: the task, the meeting action and the plan item are all done', async () => {
    const s = await state();
    await updateTask(db, owner(), s.taskId, 'done', { version: s.taskVersion });
    expect(await state()).toMatchObject({ task: 'done', action: 'done', item: 'done' });
  });

  it('Done in the meeting: the task and the plan item follow', async () => {
    const s = await state();
    await updateAction(db, owner(), { id: s.actionId, patch: { status: 'done' }, version: s.actionVersion }, MEETING);
    expect(await state()).toMatchObject({ task: 'done', action: 'done', item: 'done' });
  });

  it('Declined on Today: the action is cancelled and the plan item dropped', async () => {
    const s = await state();
    await updateTask(db, owner(), s.taskId, 'decline', { version: s.taskVersion });
    expect(await state()).toMatchObject({ task: 'cancelled', action: 'cancelled', item: 'dropped' });
  });

  it('Dropped on This week: the task is declined and the meeting action cancelled', async () => {
    await updateWeekPlanItem(db, owner(), { roomId: 'oakland', week: '2026-10-19', id: 'vendor', status: 'dropped' }, WEEK);
    expect(await state()).toMatchObject({ task: 'cancelled', action: 'cancelled', item: 'dropped' });
  });
});

describe('a linked write that fails after the first write undoes all of them', () => {
  it('from Today: the task, the meeting action, the plan and the history are as they were, and the caller is told', async () => {
    const s = await state();
    fail.planWrite = true;
    await expect(updateTask(db, owner(), s.taskId, 'done', { version: s.taskVersion })).rejects.toThrow(/forced failure/);
    expect(await state()).toEqual(s);
    // The retry lands once.
    fail.planWrite = false;
    await updateTask(db, owner(), s.taskId, 'done', { version: s.taskVersion });
    const after = await state();
    expect(after).toMatchObject({ task: 'done', action: 'done', item: 'done', taskVersion: s.taskVersion + 1 });
    const statusLines = (await db.select().from(taskEvents).where(and(eq(taskEvents.taskId, s.taskId), eq(taskEvents.event, 'status'))));
    expect(statusLines).toHaveLength(1);
  });

  it('from This week: the task, the meeting action, the plan and the history are as they were, and the caller is told', async () => {
    const s = await state();
    fail.planWrite = true;
    await expect(updateWeekPlanItem(db, owner(), { roomId: 'oakland', week: '2026-10-19', id: 'vendor', status: 'dropped' }, WEEK)).rejects.toThrow(/forced failure/);
    expect(await state()).toEqual(s);
    fail.planWrite = false;
    await updateWeekPlanItem(db, owner(), { roomId: 'oakland', week: '2026-10-19', id: 'vendor', status: 'dropped' }, WEEK);
    expect(await state()).toMatchObject({ task: 'cancelled', action: 'cancelled', item: 'dropped' });
  });

  it('from the meeting: the action, its task and the plan are as they were', async () => {
    const s = await state();
    fail.planWrite = true;
    await expect(updateAction(db, owner(), { id: s.actionId, patch: { status: 'done' }, version: s.actionVersion }, MEETING)).rejects.toThrow(/forced failure/);
    expect(await state()).toEqual(s);
  });
});
