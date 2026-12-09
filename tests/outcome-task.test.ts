// B4.4: a decision in the weekly meeting and an item of This Week's plan about the same finding are one
// action: one task on Today, made through createTask, whichever of the two came first.
import { and, eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';

import { SEED } from '../lib/data/seed.js';
import { deriveRoom } from '../lib/data/model.js';
import { buildAgenda, setOutcome, startState } from '../lib/data/page/meeting.js';
import type { Db } from '../server/db/client';
import { auditLog, meetingActions, tasks, users } from '../server/db/schema';
import { createSampleOrg } from '../server/org';
import { finalizeMeeting, loadMeeting, saveMeeting, startMeeting } from '../server/page/meeting';
import { commitWeekPlan, weekSummary } from '../server/page/week';
import { createTask } from '../server/tasks';
import { freshDb } from './helpers/db';

type Item = { id: string; title: string; action?: { sourceKey: string; title: string } };
type Agenda = { roomId: string; items: Item[] };
type St = ReturnType<typeof startState>;
type Who = { orgId: string; userId: string; role: 'owner' | 'gm' | 'floor' | 'accountant'; rooms: string[] | null };
const MEETING = new Date('2026-11-10T17:00:00Z');
const WEEK = new Date('2026-10-27T12:00:00Z');

let db: Db;
let orgId: string;
const owner = (): Who => ({ orgId, userId: 'u1', role: 'owner', rooms: null });
beforeEach(async () => {
  db = await freshDb();
  await db.insert(users).values([{ id: 'u1', name: 'Maria', email: 'u@x.co' }, { id: 'u2', name: 'Gina', email: 'g@x.co' }]);
  orgId = (await createSampleOrg(db, { ownerId: 'u1' })).id;
});

/** Run one meeting on Oakland and finalize it with the outcomes `decide` records. */
async function meet(v: Who, decide: (a: Agenda, st: St) => St, at = MEETING) {
  const before = await loadMeeting(db, v, 'oakland', at);
  const agenda = buildAgenda(deriveRoom(SEED, 'oakland'), { sample: true, now: at, actions: before.actions }) as unknown as Agenda;
  const live = (await startMeeting(db, v, { roomId: 'oakland', agenda, attendees: ['Maria'] }, at)).live!;
  const state = decide(agenda, live.state as St);
  const saved = await saveMeeting(db, v, { id: live.id, version: live.version, state }, at);
  return finalizeMeeting(db, v, { id: live.id, version: saved.version, state }, new Date(at.getTime() + 10 * 60_000));
}
const accept = (itemId: string, edit: { title?: string } = {}, status = 'accepted') => (a: Agenda, st: St) => {
  const it = a.items.find((x) => x.id === itemId)!;
  return setOutcome(st, it, { status, action: { title: edit.title ?? it.title, owner: 'Gina', due: '2026-11-13', priority: 'normal', doneWhen: 'Confirmed in writing', approval: 'None' } }, MEETING) as St;
};
const both = (...fs: ((a: Agenda, st: St) => St)[]) => (a: Agenda, st: St) => fs.reduce((s, f) => f(a, s), st);
const plan = (v: Who, ids: string[]) => commitWeekPlan(db, v, { roomId: 'oakland', week: '2026-10-19', items: ids.map((id) => ({ id, owner: 'Gina', due: '2026-10-30' })) }, WEEK);
const roomTasks = () => db.select().from(tasks).where(and(eq(tasks.orgId, orgId), eq(tasks.roomId, 'oakland')));

describe('one action per outcome', () => {
  it('a finding accepted in the meeting is one task on Today, written by the server', async () => {
    await meet(owner(), accept('dec:vendor'));
    const rows = await roomTasks();
    expect(rows.map((t) => [t.approvalId, t.status, t.createdBy])).toEqual([['agent:vendor', 'open', 'u1']]);
    // The words are the server's finding, as for any `agent:` approval (refuseFinding).
    const c = deriveRoom(SEED, 'oakland').candidates.find((x: { id: string }) => x.id === 'vendor') as { title: string };
    expect(rows[0]!.title).toBe(c.title);
    expect(rows[0]!.system).toBe('Vendor');
    // Still one meeting action: the meeting's record of who and when is not replaced by the task.
    expect(await db.select().from(meetingActions).where(eq(meetingActions.orgId, orgId))).toHaveLength(1);
    const made = (await db.select().from(auditLog).where(and(eq(auditLog.orgId, orgId), eq(auditLog.action, 'task.created')))).map((a) => a.detail as { from?: string });
    expect(made).toEqual([expect.objectContaining({ approvalId: 'agent:vendor', from: 'meeting' })]);
  });

  it('the plan committing the same finding points at the same task, and commits twice without a second one', async () => {
    await meet(owner(), accept('dec:vendor'));
    const [first] = await roomTasks();
    const res = await plan(owner(), ['vendor']);
    expect((await roomTasks()).map((t) => t.id)).toEqual([first!.id]);
    const item = res.plan.items.find((i: { id: string }) => i.id === 'vendor') as { status: string; progress: string | null; task: { id: string; status: string } | null };
    expect(item.task).toEqual({ id: first!.id, status: 'open' });
    expect(item.progress).toBe('In Today’s tasks');
    // The item's own status is still the plan's: a person moves it along.
    expect(item.status).toBe('planned');
    await plan(owner(), ['vendor']);
    expect(await roomTasks()).toHaveLength(1);
    // And what This Week reads later is the same.
    const later = await weekSummary(db, owner(), 'oakland', WEEK);
    expect((later.plan.items.find((i: { id: string }) => i.id === 'vendor') as { task: { id: string } | null }).task?.id).toBe(first!.id);
  });

  it('the plan first, the meeting second: still one task', async () => {
    await plan(owner(), ['vendor']);
    expect((await roomTasks()).map((t) => t.approvalId)).toEqual(['agent:vendor']);
    await meet(owner(), accept('dec:vendor'));
    expect(await roomTasks()).toHaveLength(1);
  });

  it('a task another screen already made for the finding is the one both point at', async () => {
    const c = deriveRoom(SEED, 'oakland').candidates.find((x: { id: string }) => x.id === 'vendor') as { title: string };
    const lever = await createTask(db, owner(), { roomId: 'oakland', approvalId: 'lever:vendor', title: c.title, system: 'Vendor', diff: [] });
    await meet(owner(), accept('dec:vendor'));
    const res = await plan(owner(), ['vendor']);
    expect((await roomTasks()).map((t) => t.id)).toEqual([lever.id]);
    expect((res.plan.items.find((i: { id: string }) => i.id === 'vendor') as { task: { id: string } | null }).task?.id).toBe(lever.id);
  });

  it('an outcome that still needs someone’s approval makes no task by itself; once approved, it is the one the plan shows', async () => {
    // A price change says "Owner approves the price change": the meeting and the plan do not stand in for that approval.
    await meet(owner(), both(accept('dec:ribeye'), accept('dec:vendor')));
    await plan(owner(), ['ribeye', 'vendor']);
    expect((await roomTasks()).map((t) => t.approvalId)).toEqual(['agent:vendor']);
    const c = deriveRoom(SEED, 'oakland').candidates.find((x: { id: string }) => x.id === 'ribeye') as { item: string; to: number };
    const approved = await createTask(db, owner(), { roomId: 'oakland', approvalId: `price:${c.item}:${c.to}`, title: 'x', system: 'Toast menu', diff: [] });
    const later = await weekSummary(db, owner(), 'oakland', WEEK);
    const item = later.plan.items.find((i: { id: string }) => i.id === 'ribeye') as { status: string; task: { id: string } | null };
    expect(item.task?.id).toBe(approved.id);
    expect(item.status).toBe('doing'); // as before: an approved price change is under way
    expect(await roomTasks()).toHaveLength(2);
  });

  it('what the room agreed in other words, or only wants evidence for, is not turned into the finding’s task', async () => {
    await meet(owner(), accept('dec:vendor', { title: 'Ask the fish vendor for a second quote' }));
    expect(await roomTasks()).toHaveLength(0);
    await meet(owner(), (a, st) => setOutcome(st, a.items.find((x) => x.id.startsWith('follow:'))!, { status: 'cancelled' }, MEETING) as St, new Date(MEETING.getTime() + 7 * 864e5));
    await meet(owner(), accept('dec:vendor', {}, 'evidence'), new Date(MEETING.getTime() + 14 * 864e5));
    expect(await roomTasks()).toHaveLength(0);
  });

  it('a role that may not act on a room’s work gets no task made for it, and the outcome is still saved', async () => {
    const accountant: Who = { orgId, userId: 'u2', role: 'accountant', rooms: null };
    const res = await plan(accountant, ['vendor']);
    expect(res.plan.committed).toMatchObject({ revision: 1 });
    expect(await roomTasks()).toHaveLength(0);
    // A floor manager acts on the room's work: theirs is made.
    await plan({ orgId, userId: 'u2', role: 'floor', rooms: ['oakland'] }, ['vendor']);
    expect((await roomTasks()).map((t) => [t.approvalId, t.createdBy])).toEqual([['agent:vendor', 'u2']]);
  });

  // Review of B4.4a, finding 1: createTask deduped on the exact approval id only, so the finding's task under
  // `agent:` did not stop Lever Check's `lever:` (or the Menu page's `menu:`) from being a second open one.
  it('the plan first, Lever Check second: Lever Check is handed the plan’s task, not a second one', async () => {
    await plan(owner(), ['vendor']);
    const [first] = await roomTasks();
    const c = deriveRoom(SEED, 'oakland').candidates.find((x: { id: string }) => x.id === 'vendor') as { title: string };
    const lever = await createTask(db, owner(), { roomId: 'oakland', approvalId: 'lever:vendor', title: c.title, system: 'Vendor', diff: [] });
    expect(lever.id).toBe(first!.id);
    expect((await roomTasks()).map((t) => t.approvalId)).toEqual(['agent:vendor']);
    // Marked done, it is still the finding's one task for every screen's id.
    await db.update(tasks).set({ status: 'done', doneAt: new Date() }).where(eq(tasks.id, first!.id));
    expect((await createTask(db, owner(), { roomId: 'oakland', approvalId: 'lever:vendor', title: c.title, system: 'Vendor', diff: [] })).id).toBe(first!.id);
    expect(await roomTasks()).toHaveLength(1);
  });

  it('the meeting first, Lever Check second, then the plan: one task', async () => {
    await meet(owner(), accept('dec:vendor'));
    const [first] = await roomTasks();
    const c = deriveRoom(SEED, 'oakland').candidates.find((x: { id: string }) => x.id === 'vendor') as { title: string };
    const lever = await createTask(db, owner(), { roomId: 'oakland', approvalId: 'lever:vendor', title: c.title, system: 'Vendor', diff: [] });
    expect(lever.id).toBe(first!.id);
    await plan(owner(), ['vendor']);
    expect((await roomTasks()).map((t) => t.id)).toEqual([first!.id]);
  });

  it('a finding’s task under one id does not stand in for another finding, or for an approval that is not a finding', async () => {
    await plan(owner(), ['vendor']);
    const other = (deriveRoom(SEED, 'oakland').candidates as { id: string; title: string; kind: string }[]).find((x) => x.id !== 'vendor' && x.kind !== 'price' && x.kind !== 'markup')!;
    const second = await createTask(db, owner(), { roomId: 'oakland', approvalId: `lever:${other.id}`, title: other.title, system: 'x', diff: [] }).catch((e: Error) => e);
    // Whatever the server says about the other finding (made, or held for data), it is never handed the vendor task.
    const [vendor] = (await roomTasks()).filter((t) => t.approvalId === 'agent:vendor');
    expect((second as { id?: string }).id).not.toBe(vendor!.id);
    expect((await roomTasks()).filter((t) => t.approvalId.endsWith(':vendor'))).toHaveLength(1);
  });

  // Review of B4.4a, finding 2: the lookup counted open and done only, so committing the plan again after the
  // data had confirmed the finding's task (or had not shown it) opened a second task for the same work.
  for (const status of ['verified', 'mismatch'] as const) {
    it(`the plan committed again after the finding’s task is ${status}: that task is still the one, no second`, async () => {
      await plan(owner(), ['vendor']);
      const [first] = await roomTasks();
      await db.update(tasks).set({ status, doneAt: new Date(), checkedAt: new Date() }).where(eq(tasks.id, first!.id));
      const res = await plan(owner(), ['vendor']);
      expect((await roomTasks()).map((t) => [t.id, t.status])).toEqual([[first!.id, status]]);
      expect((res.plan.items.find((i: { id: string }) => i.id === 'vendor') as { task: { id: string; status: string } | null }).task).toEqual({ id: first!.id, status });
      // The meeting agreeing it again finds it too.
      await meet(owner(), accept('dec:vendor'));
      expect(await roomTasks()).toHaveLength(1);
      expect(await db.select().from(auditLog).where(and(eq(auditLog.orgId, orgId), eq(auditLog.action, 'task.created')))).toHaveLength(1);
    });
  }

  it('the same holds when the settled task is another screen’s (Lever Check made it, the data did not show it)', async () => {
    const c = deriveRoom(SEED, 'oakland').candidates.find((x: { id: string }) => x.id === 'vendor') as { title: string };
    const lever = await createTask(db, owner(), { roomId: 'oakland', approvalId: 'lever:vendor', title: c.title, system: 'Vendor', diff: [] });
    await db.update(tasks).set({ status: 'mismatch', doneAt: new Date(), checkedAt: new Date() }).where(eq(tasks.id, lever.id));
    await plan(owner(), ['vendor']);
    expect((await roomTasks()).map((t) => [t.id, t.status])).toEqual([[lever.id, 'mismatch']]);
  });

  it('a person approving a finding the data did not show is handed that task, never a second (founder decision (j))', async () => {
    // Changed on purpose (2026-12-08): before, approving a mismatch again on its own screen started a new task.
    const c = deriveRoom(SEED, 'oakland').candidates.find((x: { id: string }) => x.id === 'vendor') as { title: string };
    const lever = await createTask(db, owner(), { roomId: 'oakland', approvalId: 'lever:vendor', title: c.title, system: 'Vendor', diff: [] });
    await db.update(tasks).set({ status: 'mismatch', doneAt: new Date(), checkedAt: new Date() }).where(eq(tasks.id, lever.id));
    const again = await createTask(db, owner(), { roomId: 'oakland', approvalId: 'lever:vendor', title: c.title, system: 'Vendor', diff: [] });
    expect(again.id).toBe(lever.id);
    expect(again.status).toBe('mismatch');
    // Confirmed by the data: approving it again hands back the confirmed task.
    await db.update(tasks).set({ status: 'verified' }).where(eq(tasks.id, lever.id));
    expect((await createTask(db, owner(), { roomId: 'oakland', approvalId: 'agent:vendor', title: c.title, system: 'Vendor', diff: [] })).id).toBe(lever.id);
    const res = await plan(owner(), ['vendor']);
    expect(await roomTasks()).toHaveLength(1);
    expect((res.plan.items.find((i: { id: string }) => i.id === 'vendor') as { task: { id: string } | null }).task?.id).toBe(lever.id);
  });

  // Review of B4.4e: a finding could still be two open tasks through an id outside agent:/lever:/menu:. Lever Check
  // files the voids finding as `void-reason` and the delivery finding as `delivery-markup` (fixTask), and Today's
  // written overtime card (`today:ot`) is filled from the overtime finding's own hours.
  const cand = (roomId: string, pick: (c: { id: string; kind: string; ot?: unknown }) => boolean) => (deriveRoom(SEED, roomId).candidates as { id: string; title: string; kind: string; ot?: unknown }[]).find(pick)!;
  const ask = (roomId: string, approvalId: string) => createTask(db, owner(), { roomId, approvalId, title: 'x', system: 'x', diff: [] });
  const tasksOf = async (roomId: string) => (await db.select().from(tasks).where(and(eq(tasks.orgId, orgId), eq(tasks.roomId, roomId)))).map((t) => t.approvalId);

  it('the voids finding committed to the plan, then the void rule from Lever Check: one task', async () => {
    await plan(owner(), ['voids']);
    const [first] = await roomTasks();
    expect(first!.approvalId).toBe('agent:voids');
    expect((await ask('oakland', 'void-reason')).id).toBe(first!.id);
    expect(await tasksOf('oakland')).toEqual(['agent:voids']);
  });

  it('the void rule first, then the plan committing the voids finding: one task, and the plan shows it', async () => {
    const rule = await ask('oakland', 'void-reason');
    await plan(owner(), ['voids']);
    expect(await tasksOf('oakland')).toEqual(['void-reason']);
    const item = (await weekSummary(db, owner(), 'oakland', WEEK)).plan.items.find((i: { id: string }) => i.id === 'voids') as { task: { id: string } | null; progress: string | null };
    expect(item.task?.id).toBe(rule.id);
    expect(item.progress).toBe('In Today’s tasks');
  });

  it('the overtime finding from Lever Check and Today’s overtime card are one task, whichever comes first', async () => {
    const ot = cand('oakland', (c) => !!c.ot);
    const lever = await ask('oakland', `lever:${ot.id}`);
    expect((await ask('oakland', 'today:ot')).id).toBe(lever.id);
    expect(await tasksOf('oakland')).toEqual([`lever:${ot.id}`]);
    // The other way round, in a room whose finding has another id than the card.
    const bk = cand('berkeley', (c) => !!c.ot);
    expect(bk.id).not.toBe('ot');
    const card = await ask('berkeley', 'today:ot');
    expect((await ask('berkeley', `agent:${bk.id}`)).id).toBe(card.id);
    expect(await tasksOf('berkeley')).toEqual(['today:ot']);
  });

  it('the delivery price rise and the delivery finding are one task, whichever comes first', async () => {
    const wc = cand('walnut', (c) => c.kind === 'markup');
    const rise = await ask('walnut', 'delivery-markup');
    expect((await ask('walnut', `agent:${wc.id}`)).id).toBe(rise.id);
    expect(await tasksOf('walnut')).toEqual(['delivery-markup']);
    const bk = cand('berkeley', (c) => c.kind === 'markup');
    const first = await ask('berkeley', `agent:${bk.id}`).catch((e: Error) => e);
    if (first instanceof Error) return; // held or refused in this room: nothing to hand back
    expect((await ask('berkeley', 'delivery-markup').catch(() => first)).id).toBe(first.id);
    expect((await tasksOf('berkeley')).filter((x) => x === 'delivery-markup')).toEqual([]);
  });

  it('an id outside the families stands in only for its own finding', async () => {
    await plan(owner(), ['vendor']);
    const rule = await ask('oakland', 'void-reason');
    const card = await ask('oakland', 'today:ot');
    expect(new Set([rule.id, card.id, (await roomTasks()).find((t) => t.approvalId === 'agent:vendor')!.id]).size).toBe(3);
    // Walnut's Controls finding is about comps, not voids after send: the void rule is not its task.
    const comps = await ask('walnut', 'agent:wc-comps').catch((e: Error) => e);
    const there = await ask('walnut', 'void-reason').catch((e: Error) => e);
    if (!(comps instanceof Error) && !(there instanceof Error)) expect(there.id).not.toBe(comps.id);
  });

  it('menu:<id> for a finding that is not a Menu finding is refused, not handed that finding’s task', async () => {
    await plan(owner(), ['vendor']);
    await expect(ask('oakland', 'menu:vendor')).rejects.toThrow(/no longer in this room/);
    expect(await tasksOf('oakland')).toEqual(['agent:vendor']);
    // A price is not a menu:<id> finding either, even with its finding's task there under lever:.
    const price = cand('oakland', (c) => c.kind === 'price');
    const made = await ask('oakland', `lever:${price.id}`).catch((e: Error) => e);
    if (!(made instanceof Error)) await expect(ask('oakland', `menu:${price.id}`)).rejects.toThrow(/no longer in this room/);
    // A Menu finding that is not a price is still one task under either id.
    const mix = await ask('berkeley', 'agent:bk-mix');
    expect((await ask('berkeley', 'menu:bk-mix')).id).toBe(mix.id);
  });
});

// Loop audit, stage 4: the meeting action, the plan item and the task are one piece of work with one state.
describe('one state for the work', () => {
  const action = async () => (await db.select().from(meetingActions).where(and(eq(meetingActions.orgId, orgId), eq(meetingActions.sourceKey, 'finding:vendor'))))[0]!;
  it('ticking the task off on Today closes the meeting action, with where it came from in its history', async () => {
    await meet(owner(), accept('dec:vendor'));
    const [t] = await roomTasks();
    const { updateTask } = await import('../server/tasks');
    await updateTask(db, owner(), t!.id, 'done');
    const a = await action();
    expect(a.status).toBe('done');
    expect(JSON.stringify(a.history)).toMatch(/ticked off on Today/);
    // The plan item reads the same task.
    const res = await plan(owner(), ['vendor']);
    expect((res.plan.items.find((i: { id: string }) => i.id === 'vendor') as { task: { status: string } }).task.status).toBe('done');
  });

  it('closing the meeting action as cancelled ends its task as declined', async () => {
    await meet(owner(), accept('dec:vendor'));
    const { updateAction } = await import('../server/page/meeting');
    const a = await action();
    await updateAction(db, owner(), { id: a.id, patch: { status: 'cancelled' }, version: a.version }, MEETING);
    const [t] = await roomTasks();
    expect(t!.status).toBe('cancelled');
    expect((t!.outcome as { reported: { how: string; from: string } }).reported).toMatchObject({ how: 'decline', from: 'meeting' });
  });

  it('dropping the plan item ends its task and the meeting action, and the plan says why', async () => {
    await meet(owner(), accept('dec:vendor'));
    await plan(owner(), ['vendor']);
    const { updateWeekPlanItem } = await import('../server/page/week');
    const res = await updateWeekPlanItem(db, owner(), { roomId: 'oakland', week: '2026-10-19', id: 'vendor', status: 'dropped' }, WEEK);
    const [t] = await roomTasks();
    expect(t!.status).toBe('cancelled');
    expect((await action()).status).toBe('cancelled');
    const item = res.plan.items.find((i: { id: string }) => i.id === 'vendor') as { status: string; progress: string | null };
    expect(item.status).toBe('dropped');
    expect(item.progress).toBe('Declined');
  });
});
