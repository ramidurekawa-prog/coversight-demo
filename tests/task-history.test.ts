// B4.1b (migration 0022): a task and a meeting action carry a version and a history, owner and due date are typed
// columns, and a change sent from a stale version is refused with the 409 the saved decisions use.
import { and, eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';

import { SEED } from '../lib/data/seed.js';
import { readToastExports } from '../lib/data/toast.js';
import { deriveRoom } from '../lib/data/model.js';
import { buildAgenda, setOutcome, startState } from '../lib/data/page/meeting.js';
import { GET as tasksGet } from '../app/api/tasks/route';
import { STALE_SAYS } from '../server/actions';
import type { Db } from '../server/db/client';
import { auditLog, meetingActions, meetingSessions, memberships, taskEvents, tasks, users } from '../server/db/schema';
import { commitInput, createSampleOrg } from '../server/org';
import { actionHistory, finalizeMeeting, loadMeeting, OWNER_SAYS, saveMeeting, startMeeting, updateAction } from '../server/page/meeting';
import { errorResponse } from '../server/session';
import { actionForFinding, addAction, STALE_TASK_SAYS, TEAM_MEMBER_SAYS } from '../server/task-events';
import { createTask, listTasks, taskHistory, updateTask, verifyTasks } from '../server/tasks';
import { removeMember } from '../server/team';
import { freshDb } from './helpers/db';
import { toastFixture } from './helpers/toast-fixture.js';
import { unlocked } from './helpers/unlocked';

type Item = { id: string; title: string };
type Agenda = { roomId: string; items: Item[] };
type St = ReturnType<typeof startState>;
type Role = 'owner' | 'gm' | 'floor' | 'accountant';
const MEETING = new Date('2026-11-10T17:00:00Z');

let db: Db;
let orgId: string;
const as = (role: Role, userId = 'u1') => ({ orgId, userId, role, rooms: role === 'gm' || role === 'floor' ? ['oakland'] : null });
const owner = () => as('owner');
beforeEach(async () => {
  db = await freshDb();
  await db.insert(users).values([{ id: 'u1', name: 'Maria', email: 'u@x.co' }, { id: 'u2', name: 'Gina', email: 'g@x.co' }, { id: 'u3', name: 'Devon', email: 'd@x.co' }]);
  orgId = (await createSampleOrg(db, { ownerId: 'u1' })).id;
  await db.insert(memberships).values([{ orgId, userId: 'u2', role: 'gm', rooms: ['oakland'] }, { orgId, userId: 'u3', role: 'gm', rooms: ['oakland'] }]);
});

const load = (opts: Parameters<typeof toastFixture>[0]) => {
  const { unknown, ...read } = readToastExports(Object.entries(toastFixture(opts)).map(([name, text]) => ({ name, text })));
  void unknown;
  return commitInput(db, { orgId, userId: 'u1', roomId: 'oakland', kind: 'toast', rows: [JSON.parse(JSON.stringify(read))] });
};
/** A price change approved on Toast data that does not show it yet, and the later data that does. */
const priced = async () => { await load({}); return createTask(db, owner(), { roomId: 'oakland', approvalId: 'price:ribeye:44', title: 'x', system: 'Toast menu', diff: [['Ribeye Steak', '$42.00', '$44.00']] }); };
const shows44 = () => load({ weeks: 14, end: Date.UTC(2026, 10, 1), priceChange: { dish: 'Ribeye Steak', price: 44, from: Date.UTC(2026, 9, 25) } });

const plain = { roomId: 'oakland', approvalId: 'void-rule-test', title: 'Require a reason code', system: 'Toast', diff: [['Void after send', 'Server can void', 'Manager only']] };
const RANK = ['created', 'owner', 'due', 'status', 'steps', 'evidence'];
const eventsOf = async (taskId: string) => (await db.select().from(taskEvents).where(eq(taskEvents.taskId, taskId))).sort((a, b) => a.version - b.version || RANK.indexOf(a.event) - RANK.indexOf(b.event));
const said = (rows: { event: string; from: unknown; to: unknown; version: number }[]) => rows.map((e) => [e.version, e.event, e.from, e.to]);

async function meet(decide: (a: Agenda, st: St) => St, at = MEETING) {
  const before = await loadMeeting(db, owner(), 'oakland', at);
  const agenda = buildAgenda(deriveRoom(SEED, 'oakland'), { sample: true, now: at, actions: before.actions }) as unknown as Agenda;
  const live = (await startMeeting(db, owner(), { roomId: 'oakland', agenda, attendees: ['Maria'] }, at)).live!;
  const state = decide(agenda, live.state as St);
  const saved = await saveMeeting(db, owner(), { id: live.id, version: live.version, state }, at);
  return finalizeMeeting(db, owner(), { id: live.id, version: saved.version, state }, new Date(at.getTime() + 10 * 60_000));
}
const accept = (itemId: string, who = 'Gina', due = '2026-11-13') => (a: Agenda, st: St) => {
  const it = a.items.find((x) => x.id === itemId)!;
  return setOutcome(st, it, { status: 'accepted', action: { title: it.title, owner: who, due, priority: 'normal', doneWhen: 'Confirmed in writing', approval: 'None' } }, MEETING) as St;
};
const vendorAction = async () => (await db.select().from(meetingActions).where(and(eq(meetingActions.orgId, orgId), eq(meetingActions.sourceKey, 'finding:vendor'))))[0]!;
const vendorTask = async () => (await db.select().from(tasks).where(and(eq(tasks.orgId, orgId), eq(tasks.approvalId, 'agent:vendor'))))[0]!;

describe('a task has a version and a history', () => {
  it('starts at version 1 with a created line, and every move adds one line and one version', async () => {
    const t = await createTask(db, owner(), plain);
    expect(t.version).toBe(1);
    expect(said(await eventsOf(t.id))).toEqual([[1, 'created', null, { status: 'open' }]]);
    const done = await updateTask(db, as('gm', 'u2'), t.id, 'done', { version: 1 });
    expect(done.version).toBe(2);
    const back = await updateTask(db, owner(), t.id, 'reopen', { version: 2 });
    expect(back.version).toBe(3);
    const rows = await eventsOf(t.id);
    expect(said(rows)).toEqual([[1, 'created', null, { status: 'open' }], [2, 'status', 'open', 'done'], [3, 'status', 'done', 'open']]);
    expect(rows.map((e) => [e.userId, e.actor, e.unversioned])).toEqual([['u1', 'person', false], ['u2', 'person', false], ['u1', 'person', false]]);
    // The list hands the version a change sends back.
    expect((await listTasks(db, orgId, null, 'floor')).find((x) => x.id === t.id)!.version).toBe(3);
  });

  it('a change from a stale version is refused with the saved decisions’ 409, and nothing is written', async () => {
    expect(STALE_TASK_SAYS).toBe(STALE_SAYS);
    const t = await createTask(db, owner(), plain);
    await updateTask(db, owner(), t.id, 'done', { version: 1 });
    // The second person still shows version 1. Done to cancelled is a move the table allows, so only the version stops it.
    const err = await updateTask(db, as('gm', 'u2'), t.id, 'cancel', { version: 1 }).catch((e) => e);
    expect(err.name).toBe('ConflictError');
    expect(err.message).toBe(STALE_SAYS);
    expect(err.detail).toMatchObject({ reason: 'stale_version', key: `task:${t.id}`, currentVersion: 2, expectedVersion: 1, current: { id: '2', value: { id: t.id, status: 'done', version: 2 } } });
    const res = errorResponse(err);
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ code: 'conflict', reason: 'stale_version', currentVersion: 2 });
    const [row] = await db.select().from(tasks).where(eq(tasks.id, t.id));
    expect([row!.status, row!.version]).toEqual(['done', 2]);
    expect(await eventsOf(t.id)).toHaveLength(2);
    // With the version they now see, it goes through.
    expect((await updateTask(db, as('gm', 'u2'), t.id, 'cancel', { version: 2 })).status).toBe('cancelled');
    // Not a version at all is a bad request, never a silent pass.
    for (const bad of ['2', 0, 1.5, -1]) await expect(updateTask(db, owner(), t.id, 'done', { version: bad })).rejects.toThrow(/version must be/);
  });

  it('a browser request with no version is still accepted, and marked on its history line and its log line', async () => {
    const t = await createTask(db, owner(), plain);
    const done = await updateTask(db, owner(), t.id, 'done', { was: 'open', browser: true });
    expect([done.status, done.version]).toEqual(['done', 2]);
    expect((await eventsOf(t.id)).map((e) => e.unversioned)).toEqual([false, true]);
    const log = (await db.select().from(auditLog).where(and(eq(auditLog.orgId, orgId), eq(auditLog.action, 'task.done'))))[0]!.detail as Record<string, unknown>;
    expect(log).toMatchObject({ id: t.id, from: 'open', to: 'done', version: 2, unversioned: true });
    // One that does send it is not marked; the status the person was looking at is still checked first, as before.
    await updateTask(db, owner(), t.id, 'reopen', { version: 2, browser: true });
    expect((await eventsOf(t.id)).at(-1)!.unversioned).toBe(false);
    await expect(updateTask(db, owner(), t.id, 'cancel', { was: 'done', version: 3 })).rejects.toMatchObject({ detail: { reason: 'stale_status' } });
  });

  it('the nightly check writes its own lines, and the same reading again leaves the version alone', async () => {
    const made = await priced();
    expect((await updateTask(db, owner(), made.id, 'done', { version: 1 })).status).toBe('done');
    await shows44();
    expect((await verifyTasks(db, orgId)).verified).toEqual([made.id]);
    const [done] = await db.select().from(tasks).where(eq(tasks.id, made.id));
    expect(done!.status).toBe('verified');
    const rows = await eventsOf(made.id);
    expect(rows.map((e) => [e.version, e.event, e.actor, e.userId])).toEqual([[1, 'created', 'person', 'u1'], [2, 'status', 'person', 'u1'], [3, 'status', 'system', null], [3, 'evidence', 'system', null]]);
    expect(done!.version).toBe(3);
    await verifyTasks(db, orgId);
    expect((await db.select().from(tasks).where(eq(tasks.id, made.id)))[0]!.version).toBe(3);
  });
});

describe('who may read a task’s history', () => {
  it('a role that may see the task reads who changed what, when, from what to what', async () => {
    const t = await createTask(db, owner(), plain);
    await updateTask(db, as('gm', 'u2'), t.id, 'done', { version: 1 });
    for (const role of ['owner', 'gm', 'floor', 'accountant'] as const) {
      const h = await taskHistory(db, as(role), t.id);
      expect(h).toMatchObject({ id: t.id, version: 2, status: 'done', owner: null, due: null });
      expect(h.history.map((e) => [e.event, e.from, e.to, e.by, e.version])).toEqual([['created', null, { status: 'open' }, 'Maria', 1], ['status', 'open', 'done', 'Gina', 2]]);
      expect(h.history.every((e) => !Number.isNaN(Date.parse(e.at)))).toBe(true);
    }
    // No account id is handed out.
    expect(JSON.stringify(await taskHistory(db, as('floor'), t.id))).not.toMatch(/"u[123]"|userId|ownerId/);
  });

  it('a coaching task’s history is hidden whole from floor and accountant, as the task is', async () => {
    const t = await createTask(db, as('gm'), { roomId: 'oakland', system: 'x', title: 'x', diff: [], approvalId: 'staff:kayla-p:talk' });
    expect((await taskHistory(db, as('gm'), t.id)).history).toHaveLength(1);
    expect((await taskHistory(db, owner(), t.id)).history).toHaveLength(1);
    for (const role of ['floor', 'accountant'] as const) await expect(taskHistory(db, as(role), t.id)).rejects.toThrow('no such task');
    // Another group's task, a made-up id and a room that is not theirs.
    await expect(taskHistory(db, { ...owner(), orgId: '00000000-0000-4000-8000-000000000000' }, t.id)).rejects.toThrow('no such task');
    await expect(taskHistory(db, owner(), 'nope')).rejects.toThrow('no such task');
    await expect(taskHistory(db, { ...as('gm'), rooms: ['berkeley'] }, t.id)).rejects.toThrow(/not one of yours/);
  });

  it('what the data showed is said to have changed, but shown only to roles given names', async () => {
    const made = await priced();
    await updateTask(db, owner(), made.id, 'done', { version: 1 });
    await shows44();
    await verifyTasks(db, orgId);
    const full = (await taskHistory(db, as('gm'), made.id)).history.find((e) => e.event === 'evidence')!;
    expect(full.by).toBe('Coversight');
    expect((full.to as { note: string }).note).toMatch(/shows the new price/);
    for (const role of ['floor', 'accountant'] as const) {
      const e = (await taskHistory(db, as(role), made.id)).history.find((x) => x.event === 'evidence')!;
      expect([e.from, e.to, e.by]).toEqual([null, null, 'Coversight']);
    }
  });

  it('is read through the tasks route: GET /api/tasks?history=<id> needs a session like the list', async () => {
    const res = await tasksGet(new Request('http://x/api/tasks?history=00000000-0000-4000-8000-000000000000'));
    expect(res.status).toBe(401);
  });
});

describe('owner and due date are typed columns, kept in step with the meeting action', () => {
  it('a meeting action gets the account behind its typed owner and its date; its task starts with both', async () => {
    await meet(accept('dec:vendor'));
    const a = await vendorAction();
    expect([a.owner, a.ownerId, a.due, a.dueOn, a.version]).toEqual(['Gina', 'u2', '2026-11-13', '2026-11-13', 1]);
    const t = await vendorTask();
    expect([t.ownerId, t.dueOn, t.version]).toEqual(['u2', '2026-11-13', 1]);
    expect(said(await eventsOf(t.id))).toEqual([
      [1, 'created', null, { status: 'open', from: 'meeting' }], [1, 'owner', { ownerId: null }, { ownerId: 'u2', owner: 'Gina' }], [1, 'due', null, '2026-11-13'],
    ]);
    expect(await taskHistory(db, owner(), t.id)).toMatchObject({ owner: 'Gina', due: '2026-11-13' });
  });

  it('a new owner or date on the action moves the task with it: one version, one line each, by the person who changed it', async () => {
    await meet(accept('dec:vendor'));
    const a = await vendorAction();
    const t = await vendorTask();
    await updateAction(db, as('gm', 'u2'), { id: a.id, version: 1, patch: { owner: 'Devon', due: '2026-11-20' } }, MEETING);
    const [a2, t2] = [await vendorAction(), await vendorTask()];
    expect([a2.owner, a2.ownerId, a2.due, a2.dueOn, a2.version]).toEqual(['Devon', 'u3', '2026-11-20', '2026-11-20', 2]);
    expect([t2.ownerId, t2.dueOn, t2.version]).toEqual(['u3', '2026-11-20', 2]);
    const lines = (await taskHistory(db, owner(), t.id)).history.filter((e) => e.version === 2);
    expect(lines.map((e) => [e.event, e.from, e.to, e.by])).toEqual([['owner', { owner: 'Gina' }, { owner: 'Devon' }, 'Gina'], ['due', '2026-11-13', '2026-11-20', 'Gina']]);
    // A person's Done from the tab that still shows the old owner is refused; the same change again moves nothing.
    await expect(updateTask(db, owner(), t.id, 'done', { version: 1 })).rejects.toMatchObject({ detail: { reason: 'stale_version' } });
    await updateAction(db, owner(), { id: a.id, version: 2, patch: { owner: 'Devon' } }, MEETING);
    expect([(await vendorAction()).version, (await vendorTask()).version]).toEqual([2, 2]);
  });

  it('a typed name that is no one account keeps the name on the action, and the task reads it from there', async () => {
    await meet(accept('dec:vendor', 'Chef Paolo'));
    const [a, t] = [await vendorAction(), await vendorTask()];
    expect([a.owner, a.ownerId, t.ownerId, t.dueOn]).toEqual(['Chef Paolo', null, null, '2026-11-13']);
    expect(await taskHistory(db, owner(), t.id)).toMatchObject({ owner: 'Chef Paolo', due: '2026-11-13' });
    // A row from before the columns (nothing typed on either): still read from the action's old columns.
    await db.update(tasks).set({ dueOn: null }).where(eq(tasks.id, t.id));
    await db.update(meetingActions).set({ dueOn: null }).where(eq(meetingActions.id, a.id));
    expect(await taskHistory(db, owner(), t.id)).toMatchObject({ owner: 'Chef Paolo', due: '2026-11-13' });
    expect(await actionHistory(db, owner(), a.id)).toMatchObject({ owner: 'Chef Paolo', due: '2026-11-13' });
  });

  it('the list hands each task its owner by name and its date, so a screen can show them (B4.1b screen part)', async () => {
    await meet(accept('dec:vendor'));
    const mine = async (role: Role) => (await listTasks(db, orgId, as(role).rooms, role)).find((t) => t.approvalId === 'agent:vendor') as unknown as { owner: string | null; due: string | null; version: number };
    expect(await mine('owner')).toMatchObject({ owner: 'Gina', due: '2026-11-13', version: 1 });
    // A task with no action behind it has neither: nothing is made up.
    const t = await createTask(db, owner(), plain);
    expect((await listTasks(db, orgId, null, 'owner')).find((x) => x.id === t.id)).toMatchObject({ owner: null, due: null });
    // A typed name that is no account is read from the action; a name the group's data holds reads "A team member" to floor and accountant.
    const a = await vendorAction();
    await updateAction(db, owner(), { id: a.id, version: 1, patch: { owner: 'Luis', due: '2026-11-20' } }, MEETING);
    expect(await mine('owner')).toMatchObject({ owner: 'Luis', due: '2026-11-20' });
    for (const role of ['floor', 'accountant'] as const) expect(await mine(role)).toMatchObject({ owner: TEAM_MEMBER_SAYS, due: '2026-11-20' });
    // The system's own read (jobs, the crew) is the rows as stored.
    expect((await listTasks(db, orgId))[0]).not.toHaveProperty('owner');
  });

  it('when the owner loses access, the action and its task lose their owner in step, and the history says so', async () => {
    await meet(accept('dec:vendor'));
    await removeMember(db, owner(), 'u2');
    const [a, t] = [await vendorAction(), await vendorTask()];
    expect([a.owner, a.ownerId, a.version, t.ownerId, t.version]).toEqual(['', null, 2, null, 2]);
    const h = await actionHistory(db, owner(), a.id);
    expect(h.history.at(-2)).toMatchObject({ event: 'owner', from: { owner: 'Gina' }, to: { owner: null }, by: 'Maria', version: 2 });
    expect((await taskHistory(db, owner(), t.id)).history.at(-1)).toMatchObject({ event: 'owner', from: { owner: 'Gina' }, to: { owner: null }, version: 2 });
  });
});

describe('a task’s typed owner and date are always the ones of the action its finding reads from (review of B4.1b)', () => {
  /** A task's own columns against what a reader of the finding's action is given. */
  const inStep = async () => {
    const t = await vendorTask();
    const a = (await actionForFinding(db, orgId, 'oakland', 'vendor'))!;
    return [[t.ownerId, t.dueOn], [a.ownerId, a.dueOn]];
  };

  it('a change to a closed action for the same finding leaves the task with the live action’s owner and date', async () => {
    await meet(accept('dec:vendor'));
    const t = await vendorTask();
    // An older action for the same finding, long closed (Devon's, in October).
    const [old] = await db.insert(meetingActions).values({ orgId, roomId: 'oakland', sourceKey: 'finding:vendor', findingId: 'vendor', title: 'Call the vendor', owner: 'Devon', ownerId: 'u3', due: '2026-10-01', dueOn: '2026-10-01', status: 'done', closedAt: new Date('2026-10-02T00:00:00Z'), updatedAt: new Date('2026-10-02T00:00:00Z') }).returning();
    await updateAction(db, owner(), { id: old!.id, version: 1, patch: { due: '2026-10-05' } }, MEETING);
    expect((await db.select().from(meetingActions).where(eq(meetingActions.id, old!.id)))[0]!.due).toBe('2026-10-05');
    const now = await vendorTask();
    expect([now.ownerId, now.dueOn, now.version]).toEqual(['u2', '2026-11-13', 1]);
    expect(await eventsOf(t.id)).toHaveLength(3);
    const [task, action] = await inStep();
    expect(task).toEqual(action);
    // The tab that shows the task at version 1 is not stale: nothing about the task moved.
    expect((await updateTask(db, as('gm', 'u2'), t.id, 'done', { version: 1 })).status).toBe('done');
  });

  it('closing the live action, then changing an older one, keeps the task on whichever the finding now reads from', async () => {
    await meet(accept('dec:vendor'));
    const a = await vendorAction();
    const [old] = await db.insert(meetingActions).values({ orgId, roomId: 'oakland', sourceKey: 'finding:vendor', findingId: 'vendor', title: 'Call the vendor', owner: 'Devon', ownerId: 'u3', due: '2026-10-01', dueOn: '2026-10-01', status: 'done', closedAt: new Date('2026-10-02T00:00:00Z'), updatedAt: new Date('2026-10-02T00:00:00Z') }).returning();
    // Closed as done (changed on purpose, loop audit stage 4: closed as cancelled now ends the task too, so it no longer follows).
    await updateAction(db, owner(), { id: a.id, version: 1, patch: { status: 'done' } }, MEETING);
    let [task, action] = await inStep();
    expect(task).toEqual(action);
    expect(task).toEqual(['u2', '2026-11-13']);
    // No live action now: the newest one is read, so a later change to the older action is the task's too, and says so.
    await updateAction(db, owner(), { id: old!.id, version: 1, patch: { due: '2026-10-05' } }, new Date(MEETING.getTime() + 60_000));
    [task, action] = await inStep();
    expect(task).toEqual(action);
    expect(task).toEqual(['u3', '2026-10-05']);
    const all = (await taskHistory(db, owner(), (await vendorTask()).id)).history;
    // Version 2: the task took the action's step (done); version 3: it followed the older action.
    expect(all.filter((e) => e.version === 2).map((e) => [e.event, e.from, e.to])).toEqual([['status', 'open', 'done']]);
    expect(all.filter((e) => e.version === 3).map((e) => [e.event, e.from, e.to])).toEqual([['owner', { owner: 'Gina' }, { owner: 'Devon' }], ['due', '2026-11-13', '2026-10-05']]);
  });

  it('an action from before the typed columns: a new date keeps the task’s owner, fills the action’s account, and writes no owner line', async () => {
    await meet(accept('dec:vendor'));
    const a = await vendorAction();
    const t = await vendorTask();
    // As migration 0022 leaves every action that was already there: the typed name and the text date only.
    await db.update(meetingActions).set({ ownerId: null, dueOn: null }).where(eq(meetingActions.id, a.id));
    await unlocked(db, taskEvents, () => db.delete(taskEvents).where(eq(taskEvents.meetingActionId, a.id)));
    // Read: the account is found from the typed name, so the task and its finding's action agree before any write.
    let [task, action] = await inStep();
    expect(task).toEqual(action);
    await updateAction(db, owner(), { id: a.id, version: 1, patch: { due: '2026-11-20' } }, MEETING);
    const [a2, t2] = [await vendorAction(), await vendorTask()];
    expect([a2.owner, a2.ownerId, a2.due, a2.dueOn, a2.version]).toEqual(['Gina', 'u2', '2026-11-20', '2026-11-20', 2]);
    expect([t2.ownerId, t2.dueOn, t2.version]).toEqual(['u2', '2026-11-20', 2]);
    expect(said((await eventsOf(t.id)).filter((e) => e.version === 2))).toEqual([[2, 'due', '2026-11-13', '2026-11-20']]);
    expect((await actionHistory(db, owner(), a.id)).history.map((e) => [e.version, e.event, e.from, e.to])).toEqual([[2, 'due', '2026-11-13', '2026-11-20']]);
    [task, action] = await inStep();
    expect(task).toEqual(action);
  });

  it('a task from before the typed columns too: it says the change it was shown, and nothing that did not change', async () => {
    await meet(accept('dec:vendor'));
    const a = await vendorAction();
    const t = await vendorTask();
    await db.update(meetingActions).set({ ownerId: null, dueOn: null }).where(eq(meetingActions.id, a.id));
    await db.update(tasks).set({ ownerId: null, dueOn: null }).where(eq(tasks.id, t.id));
    await unlocked(db, taskEvents, () => db.delete(taskEvents).where(eq(taskEvents.taskId, t.id)));
    // Read from the action's old columns, as before the migration.
    expect(await taskHistory(db, owner(), t.id)).toMatchObject({ owner: 'Gina', due: '2026-11-13', version: 1 });
    // A change that is not to the owner or the date (the action is put on hold elsewhere) moves nothing on the task.
    await updateAction(db, owner(), { id: a.id, version: 1, patch: { reason: 'Waiting on the rep' } }, MEETING);
    expect((await vendorTask()).version).toBe(1);
    expect(await eventsOf(t.id)).toHaveLength(0);
    // A new date: one line, the date; the owner is the same person as before and is not said to have changed.
    await updateAction(db, owner(), { id: a.id, patch: { due: '2026-11-20' } }, MEETING);
    const t2 = await vendorTask();
    expect([t2.ownerId, t2.dueOn, t2.version]).toEqual(['u2', '2026-11-20', 2]);
    expect(said(await eventsOf(t.id))).toEqual([[2, 'due', '2026-11-13', '2026-11-20']]);
    // A new owner: said from the owner the task was read with.
    await updateAction(db, owner(), { id: a.id, patch: { owner: 'Devon' } }, MEETING);
    expect((await taskHistory(db, owner(), t.id)).history.at(-1)).toMatchObject({ event: 'owner', from: { owner: 'Gina' }, to: { owner: 'Devon' }, version: 3 });
    const [task, action] = await inStep();
    expect(task).toEqual(action);
  });
});

describe('a finding’s task follows its action under every id that work can carry (review of B4.1c, migration 0024)', () => {
  // Oakland's sample has all three: the void rule is the work of finding `voids`, the delivery price rise of
  // `delivery`, Today's overtime card of `ot` (findingBehind). The ids are the screens' own, never typed figures.
  const WORK: [string, string][] = [['void-reason', 'voids'], ['delivery-markup', 'delivery'], ['today:ot', 'ot']];
  const sent = { roomId: 'oakland', title: 'x', system: 'Anywhere', diff: [] as [string, string, string][] };
  const agreed = (finding: string) => addAction(db, { orgId, roomId: 'oakland', sourceKey: `finding:${finding}`, findingId: finding, title: 'Agreed in the meeting', owner: 'Gina', due: '2026-11-13', status: 'open' }, { userId: 'u1' });
  const taskOf = async (id: string) => (await db.select().from(tasks).where(eq(tasks.id, id)))[0]!;

  it.each(WORK)('a task filed under %s keeps the owner and date of finding %s’s action when the action moves', async (approvalId, finding) => {
    const a = await agreed(finding);
    const t = await createTask(db, owner(), { ...sent, approvalId });
    const made = await taskOf(t.id);
    expect([made.approvalId, made.findingId, made.ownerId, made.dueOn, made.version]).toEqual([approvalId, finding, 'u2', '2026-11-13', 1]);
    await updateAction(db, as('gm', 'u2'), { id: a.id, version: 1, patch: { owner: 'Devon', due: '2026-11-20' } }, MEETING);
    const now = await taskOf(t.id);
    const read = (await actionForFinding(db, orgId, 'oakland', finding))!;
    expect([read.ownerId, read.dueOn]).toEqual(['u3', '2026-11-20']);
    expect([now.ownerId, now.dueOn, now.version]).toEqual(['u3', '2026-11-20', 2]);
    const h = await taskHistory(db, owner(), t.id);
    expect(h).toMatchObject({ owner: 'Devon', due: '2026-11-20', version: 2 });
    expect(h.history.filter((e) => e.version === 2).map((e) => [e.event, e.from, e.to, e.by])).toEqual([['owner', { owner: 'Gina' }, { owner: 'Devon' }, 'Gina'], ['due', '2026-11-13', '2026-11-20', 'Gina']]);
  });

  it('an action agreed after the task was made is the task’s owner and date too, and a hand-over clears both in step', async () => {
    const t = await createTask(db, owner(), { ...sent, approvalId: 'void-reason' });
    expect([(await taskOf(t.id)).findingId, (await taskOf(t.id)).ownerId]).toEqual(['voids', null]);
    await agreed('voids');
    expect([(await taskOf(t.id)).ownerId, (await taskOf(t.id)).dueOn, (await taskOf(t.id)).version]).toEqual(['u2', '2026-11-13', 2]);
    await removeMember(db, owner(), 'u2');
    const now = await taskOf(t.id);
    expect([now.ownerId, now.version]).toEqual([null, 3]);
    expect((await taskHistory(db, owner(), t.id)).history.at(-1)).toMatchObject({ event: 'owner', from: { owner: 'Gina' }, to: { owner: null }, version: 3 });
  });

  it('a task from before the column (no finding stored) is still found by its id’s family, and one the family does not name is left as it was', async () => {
    const a = await agreed('voids');
    const family = await createTask(db, owner(), { ...sent, approvalId: 'agent:voids' });
    expect((await taskOf(family.id)).findingId).toBe('voids');
    // As migration 0024 leaves every task already there, and as code from before it writes one: no finding stored.
    await db.update(tasks).set({ findingId: null }).where(eq(tasks.id, family.id));
    // A void-rule task from before it never had an owner or a date (the code before B4.1b gave it none).
    const [old] = await db.insert(tasks).values({ orgId, roomId: 'oakland', approvalId: 'void-reason', title: 'Require a reason code', system: 'Toast', steps: [], expect: {}, status: 'open' }).returning();
    await updateAction(db, owner(), { id: a.id, version: 1, patch: { owner: 'Devon', due: '2026-11-20' } }, MEETING);
    const now = await taskOf(family.id);
    expect([now.findingId, now.ownerId, now.dueOn, now.version]).toEqual([null, 'u3', '2026-11-20', 2]);
    expect(await taskHistory(db, owner(), family.id)).toMatchObject({ owner: 'Devon', due: '2026-11-20' });
    const left = await taskOf(old!.id);
    expect([left.findingId, left.ownerId, left.dueOn, left.version]).toEqual([null, null, null, 1]);
    expect(await taskHistory(db, owner(), old!.id)).toMatchObject({ owner: null, due: null, history: [] });
  });
});

describe('a meeting action has a version and a history', () => {
  it('a change from the list sent from a stale version is refused with the same 409; none sent is accepted and marked', async () => {
    await meet(accept('dec:vendor'));
    const a = await vendorAction();
    await updateAction(db, owner(), { id: a.id, version: 1, patch: { due: '2026-11-18' } }, MEETING);
    const err = await updateAction(db, as('gm', 'u2'), { id: a.id, version: 1, patch: { status: 'done' } }, MEETING).catch((e) => e);
    expect(err.name).toBe('ConflictError');
    expect(err.message).toBe(STALE_SAYS);
    expect(err.detail).toMatchObject({ reason: 'stale_version', key: `meeting-action:${a.id}`, currentVersion: 2, expectedVersion: 1, current: { id: '2', value: { id: a.id, due: '2026-11-18', status: 'open', version: 2 } } });
    expect(JSON.stringify(err.detail)).not.toMatch(/history/);
    expect(errorResponse(err).status).toBe(409);
    expect((await vendorAction()).status).toBe('open');
    // No version (a tab from before versions): accepted, and marked.
    const after = await updateAction(db, as('gm', 'u2'), { id: a.id, patch: { status: 'done' } }, MEETING);
    expect(after.actions.find((x) => x.id === a.id)).toMatchObject({ status: 'done', version: 3 });
    const h = await actionHistory(db, owner(), a.id);
    expect(h.history.map((e) => [e.version, e.event, e.from, e.to, e.by, e.unversioned ?? false])).toEqual([
      [1, 'created', null, { status: 'open' }, 'Maria', false], [1, 'owner', { owner: null }, { owner: 'Gina' }, 'Maria', false], [1, 'due', null, '2026-11-13', 'Maria', false],
      [2, 'due', '2026-11-13', '2026-11-18', 'Maria', false], [3, 'status', 'open', 'done', 'Gina', true],
    ]);
    const log = (await db.select().from(auditLog).where(and(eq(auditLog.orgId, orgId), eq(auditLog.action, 'meeting.action')))).map((r) => r.detail as Record<string, unknown>);
    expect(log.map((d) => [d.version, d.unversioned ?? false])).toEqual([[2, false], [3, true]]);
  });

  it('floor and accountant read the history of an action they are shown, never of one held back, and a named teammate reads plainly', async () => {
    expect(TEAM_MEMBER_SAYS).toBe(OWNER_SAYS);
    // Luis is on Oakland's team in the sample: an owner typed with his name is "A team member" to these roles.
    await meet(accept('dec:vendor', 'Luis'));
    const a = await vendorAction();
    await updateAction(db, owner(), { id: a.id, version: 1, patch: { owner: 'Gina' } }, MEETING);
    for (const role of ['floor', 'accountant'] as const) {
      const h = await actionHistory(db, as(role), a.id);
      expect(h.owner).toBe('Gina');
      expect(h.history.filter((e) => e.event === 'owner').map((e) => [e.from, e.to])).toEqual([[{ owner: null }, { owner: OWNER_SAYS }], [{ owner: OWNER_SAYS }, { owner: 'Gina' }]]);
      expect(JSON.stringify(h)).not.toMatch(/Luis/);
    }
    expect(JSON.stringify(await actionHistory(db, owner(), a.id))).toMatch(/Luis/);
    // An action about one person is not listed for these roles, and its history is "no such action".
    const [held] = await db.insert(meetingActions).values({ orgId, roomId: 'oakland', sourceKey: 'signal:staff:kayla', title: 'A word with Kayla', owner: 'Maria', due: '2026-11-13' }).returning();
    expect((await actionHistory(db, owner(), held!.id)).id).toBe(held!.id);
    for (const role of ['floor', 'accountant'] as const) await expect(actionHistory(db, as(role), held!.id)).rejects.toThrow('no such action');
    await expect(actionHistory(db, { ...as('gm'), rooms: ['berkeley'] }, a.id)).rejects.toThrow(/not one of yours/);
  });
});

describe('finalizing a meeting never writes over an action that someone changed since the meeting read it (review of B4.1b)', () => {
  const NEXT = new Date('2026-11-17T17:00:00Z');
  const later = (mins: number) => new Date(NEXT.getTime() + mins * 60_000);
  /** Next week's meeting, started with last week's vendor action on its agenda as a follow-up. */
  async function followUp() {
    await meet(accept('dec:vendor'));
    const a = await vendorAction();
    const before = await loadMeeting(db, owner(), 'oakland', NEXT);
    const agenda = buildAgenda(deriveRoom(SEED, 'oakland'), { sample: true, now: NEXT, actions: before.actions }) as unknown as Agenda;
    const live = (await startMeeting(db, owner(), { roomId: 'oakland', agenda, attendees: ['Maria'] }, NEXT)).live!;
    const item = agenda.items.find((x) => x.id === `follow:${a.id}`)!;
    expect(item).toBeTruthy();
    return { a, live, item, st: live.state as St };
  }
  const reassign = (st: St, item: Item, at: Date, who = 'Maria', due = '2026-11-19') => setOutcome(st, item, { status: 'reassigned', action: { owner: who, due } }, at) as St;
  const finalized = async () => (await db.select().from(auditLog).where(and(eq(auditLog.orgId, orgId), eq(auditLog.action, 'meeting.finalized')))).length;

  it('is refused with the saved decisions’ 409 naming the action, and nothing of the meeting is written', async () => {
    const { a, live, item, st } = await followUp();
    const t = await vendorTask();
    const state = reassign(st, item, later(1));
    const saved = await saveMeeting(db, owner(), { id: live.id, version: live.version, state }, later(1));
    // While the meeting is open, a GM changes the action from the list, from the version they were shown.
    await updateAction(db, as('gm', 'u2'), { id: a.id, version: 1, patch: { owner: 'Devon', due: '2026-11-25' } }, later(2));
    // Another decision of the same meeting, which would set a finding aside and make a new action.
    const other = (live.agenda as Agenda).items.find((x) => x.id.startsWith('dec:') && x.id !== 'dec:vendor')!;
    const both = setOutcome(state, other, { status: 'rejected', reason: 'Not for us' }, later(3)) as St;
    const saved2 = await saveMeeting(db, owner(), { id: live.id, version: saved.version, state: both }, later(3));
    const rows = async () => [(await db.select().from(meetingActions).where(eq(meetingActions.orgId, orgId))).length, (await db.select().from(taskEvents).where(eq(taskEvents.orgId, orgId))).length, await finalized()];
    const was = await rows();

    const err = await finalizeMeeting(db, owner(), { id: live.id, version: saved2.version, state: both }, later(10)).catch((e) => e);
    expect(err.name).toBe('ConflictError');
    expect(err.detail).toMatchObject({ reason: 'stale_version', key: `meeting-action:${a.id}`, currentVersion: 2, expectedVersion: 1, current: { id: '2', value: { id: a.id, owner: 'Devon', due: '2026-11-25', version: 2 } } });
    expect(err.message).toMatch(/was changed .* while this meeting was open/);
    expect(JSON.stringify(err.detail)).not.toMatch(/history/);
    const res = errorResponse(err);
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ code: 'conflict', reason: 'stale_version', key: `meeting-action:${a.id}`, currentVersion: 2 });

    // The GM's change stands, in the action and in its task; no line was added to either history.
    const [a2, t2] = [await vendorAction(), await vendorTask()];
    expect([a2.owner, a2.ownerId, a2.due, a2.version]).toEqual(['Devon', 'u3', '2026-11-25', 2]);
    expect([t2.id, t2.ownerId, t2.dueOn, t2.version]).toEqual([t.id, 'u3', '2026-11-25', 2]);
    // Nothing else of the finalize was written: the meeting is still live at the same version, no record, no new
    // action, no finding set aside, no log line.
    expect(await rows()).toEqual(was);
    const now = await loadMeeting(db, owner(), 'oakland', later(11));
    expect([now.live?.id, now.live?.version, now.live?.status]).toEqual([live.id, saved2.version, 'live']);
    expect(now.history.some((h) => h.id === live.id)).toBe(false);
    // What the meeting read is the server's own note: it is not handed to the page.
    expect(JSON.stringify(now.live!.agenda)).not.toMatch(/actionsRead/);

    // Sent again unchanged, it is refused again: being told once is not a go-ahead.
    await expect(finalizeMeeting(db, owner(), { id: live.id, version: saved2.version, state: both }, later(12))).rejects.toMatchObject({ detail: { reason: 'stale_version', key: `meeting-action:${a.id}` } });
    // Decided again after being told (the person has now been given the action as it stands), it goes through.
    const again = reassign(both, item, later(13));
    const done = await finalizeMeeting(db, owner(), { id: live.id, version: saved2.version, state: again }, later(14));
    expect(done.live).toBeNull();
    const a3 = await vendorAction();
    expect([a3.owner, a3.ownerId, a3.due, a3.version]).toEqual(['Maria', 'u1', '2026-11-19', 3]);
    expect((await actionHistory(db, owner(), a.id)).history.filter((e) => e.event === 'owner').map((e) => [e.version, e.from, e.to, e.by])).toEqual([
      [1, { owner: null }, { owner: 'Gina' }, 'Maria'], [2, { owner: 'Gina' }, { owner: 'Devon' }, 'Gina'], [3, { owner: 'Devon' }, { owner: 'Maria' }, 'Maria'],
    ]);
  });

  it('a decision changed after the action moved, but before anyone was told, is refused too; a save after being told clears it', async () => {
    const { a, live, item, st } = await followUp();
    const s1 = await saveMeeting(db, owner(), { id: live.id, version: live.version, state: reassign(st, item, later(1)) }, later(1));
    await updateAction(db, as('gm', 'u2'), { id: a.id, patch: { due: '2026-11-25' } }, later(2));
    // The chair picks another date without having been shown the GM's (the agenda is frozen from the start).
    const changed = reassign(st, item, later(3), 'Maria', '2026-11-21');
    const s2 = await saveMeeting(db, owner(), { id: live.id, version: s1.version, state: changed }, later(3));
    await expect(finalizeMeeting(db, owner(), { id: live.id, version: s2.version, state: changed }, later(4))).rejects.toMatchObject({ detail: { reason: 'stale_version', currentVersion: 2, expectedVersion: 1 } });
    expect((await vendorAction()).due).toBe('2026-11-25');
    // Told, they decide again and it is saved as the meeting goes; finishing then needs nothing more.
    const again = reassign(changed, item, later(5), 'Maria', '2026-11-26');
    const s3 = await saveMeeting(db, owner(), { id: live.id, version: s2.version, state: again }, later(5));
    await finalizeMeeting(db, owner(), { id: live.id, version: s3.version, state: again }, later(6));
    expect([(await vendorAction()).due, (await vendorAction()).version]).toEqual(['2026-11-26', 3]);
  });

  it('closing in the meeting an action that was changed from the list is refused the same way; one nobody touched is not', async () => {
    const { a, live, item, st } = await followUp();
    await updateAction(db, as('gm', 'u2'), { id: a.id, version: 1, patch: { owner: 'Devon' } }, later(1));
    const state = setOutcome(st, item, { status: 'cancelled' }, later(2)) as St;
    const saved = await saveMeeting(db, owner(), { id: live.id, version: live.version, state }, later(2));
    await expect(finalizeMeeting(db, owner(), { id: live.id, version: saved.version, state }, later(3))).rejects.toMatchObject({ detail: { reason: 'stale_version', key: `meeting-action:${a.id}` } });
    expect((await vendorAction()).status).toBe('open');
    // Left as it is ("kept"), the meeting writes nothing to it and finishes.
    const kept = setOutcome(state, item, { status: 'kept' }, later(4)) as St;
    const done = await finalizeMeeting(db, owner(), { id: live.id, version: saved.version, state: kept }, later(5));
    expect(done.live).toBeNull();
    expect([(await vendorAction()).owner, (await vendorAction()).version]).toEqual(['Devon', 2]);
  });

  it('a hand-over while the meeting is open is not a save of the action: the meeting still finishes, as before; a change from the list after it is refused', async () => {
    const { a, live, item, st } = await followUp();
    const state = reassign(st, item, later(1), 'Devon');
    const saved = await saveMeeting(db, owner(), { id: live.id, version: live.version, state }, later(1));
    await removeMember(db, owner(), 'u2');
    expect([(await vendorAction()).owner, (await vendorAction()).version]).toEqual(['', 2]);
    // From the list, after the hand-over: someone picks it up and moves the date.
    await updateAction(db, owner(), { id: a.id, version: 2, patch: { due: '2026-11-28' } }, later(2));
    await expect(finalizeMeeting(db, owner(), { id: live.id, version: saved.version, state }, later(3))).rejects.toMatchObject({ detail: { reason: 'stale_version', key: `meeting-action:${a.id}`, currentVersion: 3, expectedVersion: 1 } });
    expect([(await vendorAction()).due, (await vendorAction()).version]).toEqual(['2026-11-28', 3]);
  });

  it('with only the hand-over between, the meeting finishes and names the new owner', async () => {
    const { a, live, item, st } = await followUp();
    await removeMember(db, owner(), 'u2');
    const state = reassign(st, item, later(2), 'Devon');
    const saved = await saveMeeting(db, owner(), { id: live.id, version: live.version, state }, later(2));
    await finalizeMeeting(db, owner(), { id: live.id, version: saved.version, state }, later(3));
    expect([(await vendorAction()).id, (await vendorAction()).owner, (await vendorAction()).ownerId, (await vendorAction()).version]).toEqual([a.id, 'Devon', 'u3', 3]);
  });

  it('a live action for a finding that the meeting would update (decided again in the meeting) is held to the same rule', async () => {
    // Last week the finding was deferred: a live action with no owner. This week's agenda offers the finding again.
    await meet((ag, st) => setOutcome(st, ag.items.find((x) => x.id === 'dec:vendor')!, { status: 'deferred', reason: 'After the holidays' }, MEETING) as St);
    const a = await vendorAction();
    expect([a.status, a.version]).toEqual(['deferred', 1]);
    const at = new Date('2027-01-12T17:00:00Z');
    const before = await loadMeeting(db, owner(), 'oakland', at);
    const agenda = buildAgenda(deriveRoom(SEED, 'oakland'), { sample: true, now: at, actions: before.actions }) as unknown as Agenda;
    const item = agenda.items.find((x) => x.id === 'dec:vendor')!;
    expect(item).toBeTruthy();
    const live = (await startMeeting(db, owner(), { roomId: 'oakland', agenda, attendees: ['Maria'] }, at)).live!;
    const state = accept('dec:vendor', 'Maria', '2027-01-15')(agenda, live.state as St);
    const saved = await saveMeeting(db, owner(), { id: live.id, version: live.version, state }, at);
    // From the list, meanwhile: the deferred action is given to Devon.
    await updateAction(db, as('gm', 'u2'), { id: a.id, version: 1, patch: { owner: 'Devon' } }, new Date(at.getTime() + 60_000));
    await expect(finalizeMeeting(db, owner(), { id: live.id, version: saved.version, state }, new Date(at.getTime() + 120_000))).rejects.toMatchObject({ detail: { reason: 'stale_version', key: `meeting-action:${a.id}`, currentVersion: 2, expectedVersion: 1 } });
    const now = await vendorAction();
    expect([now.owner, now.status, now.version]).toEqual(['Devon', 'deferred', 2]);
    expect(await vendorTask()).toBeUndefined();
  });

  it('a meeting started before this rule (nothing noted of what it read) finishes as it did', async () => {
    const { a, live, item, st } = await followUp();
    const [row] = await db.select().from(meetingSessions).where(eq(meetingSessions.id, live.id));
    const { actionsRead: _none, ...old } = row!.agenda as Record<string, unknown>;
    void _none;
    await db.update(meetingSessions).set({ agenda: old }).where(eq(meetingSessions.id, live.id));
    await updateAction(db, as('gm', 'u2'), { id: a.id, version: 1, patch: { owner: 'Devon' } }, later(1));
    const state = reassign(st, item, later(2));
    await finalizeMeeting(db, owner(), { id: live.id, version: live.version, state }, later(3));
    expect((await vendorAction()).owner).toBe('Maria');
  });
});

