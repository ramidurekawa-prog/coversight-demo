// The save path's locks, on real PostgreSQL with real concurrent connections.
// The other tests run on PGlite, which has one connection, so two requests
// never truly overlap there. This file runs only when PG_TEST_URL names a
// scratch database (never production: it writes sample groups into it):
//   PG_TEST_URL=postgres://user:pass@127.0.0.1:5432/scratch pnpm exec vitest run tests/postgres-race.test.ts
import { randomUUID } from 'node:crypto';

import { and, desc, eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/postgres-js';
import { migrate } from 'drizzle-orm/postgres-js/migrator';
import postgres from 'postgres';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { deriveRoom } from '../lib/data/model.js';
import { buildAgenda, setOutcome } from '../lib/data/page/meeting.js';
import { SEED } from '../lib/data/seed.js';
import { changeAction, storedAction, writeAction } from '../server/action-lock';
import { dbStore } from '../server/agents/store';
import { setDb, type Db } from '../server/db/client';
import { readToastExports } from '../lib/data/toast.js';
import { GROUP, saveAction } from '../server/actions';
import { decide } from '../server/agents/service';
import { countInWindow } from '../server/auth-store';
import { loadTalkFor, runSous, talkSous } from '../server/ai/sous';
import { draftInvoice, finalizeInvoice } from '../server/billing';
import { actions, agentProposals, auditLog, checkpoints, events, inputHeads, inputRequests, inputs, invoices, jobQueue, meetingActions, memberships, notifications, posDays, schema, snapshots, taskEvents, tasks, testWindows, users, verifications } from '../server/db/schema';
import { drainJobs, enqueueJob, JOB_LEASE_MS, JOB_MAX_ATTEMPTS, type UnitRun } from '../server/job-queue';
import { drainEvents, type Handler } from '../server/events';
import { limitSaves, RATE, RateLimitError } from '../server/http';
import { commitInput, createSampleOrg } from '../server/org';
import { commitChecked } from '../server/page/inputs';
import { UNOWNED_WHY } from '../server/handover';
import { finalizeMeeting, loadMeeting, saveMeeting, startMeeting, updateAction } from '../server/page/meeting';
import { actOnToday, loadToday } from '../server/page/today';
import { clearServiceCache, LIVE_TTL_MS, liveService } from '../server/page/service';
import { commitWeekPlan, loadWeekPlan, updateWeekPlanItem } from '../server/page/week';
import { runProofLoop, runReverify, startWindow, stopWindow } from '../server/proof';
import { createTask, updateTask } from '../server/tasks';
import { createOwnOrg, removeMember, updateMember } from '../server/team';
import { connectToast } from '../server/toast-conn';

import { loadLive } from '../server/live';
import { mapToastDay } from '../lib/data/toast-api.js';
import { fakeToastApi, GUID, ordersFor, timeFor } from './helpers/fake-toast';
import { toastFixture } from './helpers/toast-fixture.js';
import { approveMonth, booksAgree, dataSince } from './helpers/billing';

// These tests start windows on data that arrived just now; the free shadow month's gate is held in tests/proof-safeguards.test.ts.
vi.mock('../server/billing', async (orig) => ({ ...(await orig<typeof import('../server/billing')>()), refuseInShadow: async () => {} }));

const url = process.env.PG_TEST_URL;
const ITEMS = ['Salmon fillet', 'Romaine hearts', 'Ribeye, choice', 'Chicken, whole'];
const waste = (i: number, qty = 1) => ({ item: ITEMS[i % ITEMS.length]!, qty, reason: 'trim', date: `2026-10-${String(10 + i).padStart(2, '0')}` });
const invoice = (i: number) => ({ item: `Item ${i}`, vendor: 'Vendor', unit: 'case', qty: 1 + i, unit_price: 10 + i, date: '2026-10-20' });

describe.skipIf(!url)('real PostgreSQL, many connections at once', () => {
  let sql: ReturnType<typeof postgres>;
  let db: Db;
  let orgId: string;
  let people: string[];
  const who = (userId: string) => ({ orgId, userId, role: 'owner' as const, rooms: null });
  const count = async (table: any, where: any) => (await db.select().from(table).where(where)).length;

  beforeAll(async () => {
    sql = postgres(url!, { max: 12, onnotice: () => {} });
    db = drizzle(sql, { schema }) as unknown as Db;
    await migrate(db as never, { migrationsFolder: new URL('../server/db/migrations', import.meta.url).pathname });
    setDb(db);
  }, 120_000);
  afterAll(async () => { setDb(null); await sql?.end(); });

  beforeEach(async () => {
    people = Array.from({ length: 8 }, () => `race-${randomUUID()}`);
    await db.insert(users).values(people.map((id) => ({ id, name: 'Racer', email: `${id}@example.com` })));
    orgId = (await createSampleOrg(db, { ownerId: people[0]! })).id;
  }, 120_000);

  it('eight people replacing one list from the same version: exactly one wins, seven are told', async () => {
    const results = await Promise.allSettled(people.map((p, i) => commitChecked(db, who(p), { roomId: 'oakland', kind: 'invoices', rows: [invoice(i)], opts: { replace: true }, expectedVersion: 0, attempt: `replace-${i}-${randomUUID().slice(0, 8)}` })));
    const won = results.filter((r) => r.status === 'fulfilled');
    const lost = results.filter((r) => r.status === 'rejected') as PromiseRejectedResult[];
    expect(won.length).toBe(1);
    expect(lost.length).toBe(7);
    for (const l of lost) expect(l.reason).toMatchObject({ name: 'ConflictError', detail: { reason: 'stale_version', currentVersion: 1 } });
    expect(await count(inputs, and(eq(inputs.orgId, orgId), eq(inputs.kind, 'invoices')))).toBe(1);
    const [head] = await db.select().from(inputHeads).where(and(eq(inputHeads.orgId, orgId), eq(inputHeads.roomId, 'oakland'), eq(inputHeads.kind, 'invoices')));
    expect(head).toMatchObject({ version: 1 });
    expect(await count(events, eq(events.orgId, orgId))).toBe(1);
  }, 120_000);

  it('two managers act on one task at the same moment (Done and Cancel): one wins, the other is refused, and the log shows one move', async () => {
    for (let i = 0; i < 6; i++) {
      const t = await createTask(db, who(people[0]!), { roomId: 'oakland', approvalId: `race-${i}-${randomUUID().slice(0, 8)}`, title: 'Require a reason code', system: 'Toast', diff: [['Void after send', 'Server can void', 'Manager only']] });
      const res = await Promise.allSettled([updateTask(db, who(people[0]!), t.id, 'done', { was: 'open' }), updateTask(db, who(people[1]!), t.id, 'cancel', { was: 'open' })]);
      expect(res.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
      const lost = res.find((r) => r.status === 'rejected') as PromiseRejectedResult;
      expect(lost.reason.name).toBe('ConflictError');
      const [row] = await db.select().from(tasks).where(eq(tasks.id, t.id));
      const moves = (await db.select().from(auditLog).where(eq(auditLog.orgId, orgId))).filter((a) => (a.detail as { id?: string })?.id === t.id && a.action !== 'task.created');
      expect(moves).toHaveLength(1);
      expect((moves[0]!.detail as { to: string }).to).toBe(row!.status);
    }
  }, 60_000);

  // B4.1b (migration 0022): the version. Both moves below are allowed by the table of moves from where the task
  // stands, so before versions the later one was simply applied over the earlier (last save wins).
  it('two people change one task from the same version at the same moment: one is saved, the other is refused as stale, and the history has one line', async () => {
    for (let i = 0; i < 6; i++) {
      const t = await createTask(db, who(people[0]!), { roomId: 'oakland', approvalId: `race-v-${i}-${randomUUID().slice(0, 8)}`, title: 'Require a reason code', system: 'Toast', diff: [['Void after send', 'Server can void', 'Manager only']] });
      const done = await updateTask(db, who(people[0]!), t.id, 'done', { version: t.version });
      expect(done.version).toBe(2);
      const res = await Promise.allSettled([updateTask(db, who(people[0]!), t.id, 'reopen', { version: 2 }), updateTask(db, who(people[1]!), t.id, 'cancel', { version: 2 })]);
      expect(res.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
      const lost = res.find((r) => r.status === 'rejected') as PromiseRejectedResult;
      expect(lost.reason.name).toBe('ConflictError');
      expect(lost.reason.detail).toMatchObject({ reason: 'stale_version', key: `task:${t.id}`, currentVersion: 3, expectedVersion: 2 });
      const [row] = await db.select().from(tasks).where(eq(tasks.id, t.id));
      expect(row!.version).toBe(3);
      const lines = await db.select().from(taskEvents).where(eq(taskEvents.taskId, t.id));
      expect(lines.map((e) => e.version).sort()).toEqual([1, 2, 3]);
      expect(lines.find((e) => e.version === 3)).toMatchObject({ event: 'status', from: 'done', to: row!.status });
      expect((lost.reason.detail.current.value as { status: string }).status).toBe(row!.status);
    }
  }, 60_000);

  it('two people change one meeting action from the same version at the same moment: one is saved, the other is refused as stale', async () => {
    for (let i = 0; i < 6; i++) {
      const [a] = await db.insert(meetingActions).values({ orgId, roomId: 'oakland', sourceKey: `race:${randomUUID()}`, title: 'Call the vendor', owner: '', due: '2026-11-13' }).returning();
      const res = await Promise.allSettled([updateAction(db, who(people[0]!), { id: a!.id, version: 1, patch: { due: '2026-11-20' } }), updateAction(db, who(people[1]!), { id: a!.id, version: 1, patch: { status: 'done' } })]);
      expect(res.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
      const lost = res.find((r) => r.status === 'rejected') as PromiseRejectedResult;
      expect(lost.reason.detail).toMatchObject({ reason: 'stale_version', key: `meeting-action:${a!.id}`, currentVersion: 2, expectedVersion: 1 });
      const [row] = await db.select().from(meetingActions).where(eq(meetingActions.id, a!.id));
      expect(row!.version).toBe(2);
      // Exactly one of the two changes is in the row, and the history has that one line.
      expect([row!.due === '2026-11-20', row!.status === 'done'].filter(Boolean)).toHaveLength(1);
      expect((await db.select().from(taskEvents).where(eq(taskEvents.meetingActionId, a!.id))).map((e) => e.version)).toEqual([2]);
    }
  }, 60_000);

  it('a finding’s task made at the same moment its meeting action changes ends with the action’s owner and date (review of B4.1d)', async () => {
    const solo = `solo-${randomUUID()}`;
    const name = `Solo ${solo.slice(5, 13)}`;
    await db.insert(users).values({ id: solo, name, email: `${solo}@example.com` });
    await db.insert(memberships).values({ orgId, userId: solo, role: 'gm', rooms: ['oakland'] });
    // How long making the task takes alone, so the change can be aimed at every point of it.
    const t0 = performance.now();
    await createTask(db, who(people[0]!), { roomId: 'oakland', approvalId: 'agent:vendor', title: 'x', system: 'x', diff: [] });
    const took = performance.now() - t0;
    for (let i = 0; i < 40; i++) {
      await db.delete(tasks).where(eq(tasks.orgId, orgId));
      await db.delete(meetingActions).where(eq(meetingActions.orgId, orgId));
      const [a] = await db.insert(meetingActions).values({ orgId, roomId: 'oakland', sourceKey: 'finding:vendor', findingId: 'vendor', title: 'Call the vendor', owner: '', due: '2026-11-13' }).returning();
      const res = await Promise.allSettled([
        createTask(db, who(people[0]!), { roomId: 'oakland', approvalId: 'agent:vendor', title: 'x', system: 'x', diff: [] }),
        // Started a little later each round, so the change lands at every point of the task's own transaction.
        new Promise((r) => setTimeout(r, (took * 1.2 * i) / 40)).then(() => updateAction(db, who(people[1]!), { id: a!.id, version: 1, patch: { owner: name, due: '2026-11-20' } })),
      ]);
      expect(res.map((r) => r.status)).toEqual(['fulfilled', 'fulfilled']);
      const [row] = await db.select().from(tasks).where(and(eq(tasks.orgId, orgId), eq(tasks.approvalId, 'agent:vendor')));
      // Whichever went first, the task reads what the action says now.
      expect([row!.ownerId, row!.dueOn], `round ${i}`).toEqual([solo, '2026-11-20']);
    }
  });

  it('a new owner on a meeting action and Done on its task at the same moment: no deadlock, every change is one version and one line, and whichever lands second is refused as stale', async () => {
    const solo = `solo-${randomUUID()}`;
    await db.insert(users).values({ id: solo, name: `Solo ${solo.slice(5, 13)}`, email: `${solo}@example.com` });
    await db.insert(memberships).values({ orgId, userId: solo, role: 'gm', rooms: ['oakland'] });
    for (let i = 0; i < 6; i++) {
      const t = await createTask(db, who(people[0]!), { roomId: 'oakland', approvalId: 'agent:vendor', title: 'x', system: 'x', diff: [] });
      expect([t.version, t.ownerId]).toEqual([1, null]);
      const [a] = await db.insert(meetingActions).values({ orgId, roomId: 'oakland', sourceKey: 'finding:vendor', findingId: 'vendor', title: 'Call the vendor', owner: '', due: '2026-11-13' }).returning();
      const res = await Promise.allSettled([updateAction(db, who(people[0]!), { id: a!.id, version: 1, patch: { owner: `Solo ${solo.slice(5, 13)}` } }), updateTask(db, who(people[1]!), t.id, 'done', { version: 1 })]);
      // Done on the task also closes its meeting action (one state for the work, loop audit stage 4). So the owner
      // change lands when it got the action first; behind a Done that already closed the action it is refused as
      // stale, and the person reloads to a closed action. Done is refused as stale behind an owner change that moved
      // the task. Never both refused, never one written over the other.
      expect(res.some((r) => r.status === 'fulfilled')).toBe(true);
      for (const r of res) if (r.status === 'rejected') expect((r as PromiseRejectedResult).reason.detail).toMatchObject({ reason: 'stale_version', currentVersion: 2 });
      const [row] = await db.select().from(tasks).where(eq(tasks.id, t.id));
      const [after] = await db.select().from(meetingActions).where(eq(meetingActions.id, a!.id));
      if (res[0]!.status === 'fulfilled') {
        expect(row!.ownerId).toBe(solo);
        expect([row!.status, row!.version]).toEqual(res[1]!.status === 'fulfilled' ? ['done', 3] : ['open', 2]);
      } else {
        expect([row!.status, row!.version, row!.ownerId]).toEqual(['done', 2, null]);
        expect(after!.status).toBe('done');
      }
      // A task that ended done closed its action too.
      if (row!.status === 'done') expect(after!.status).toBe('done');
      const lines = await db.select().from(taskEvents).where(eq(taskEvents.taskId, t.id));
      expect([...new Set(lines.map((e) => e.version))].sort()).toEqual(Array.from({ length: row!.version }, (_, n) => n + 1));
      // Clear the way for the next round: one live action per source, one task under way per finding.
      await db.delete(meetingActions).where(eq(meetingActions.id, a!.id));
      await db.update(tasks).set({ status: 'cancelled' }).where(eq(tasks.id, t.id));
    }
  }, 60_000);

  // Handoff of 2026-12-18, fix 2: the task, the meeting action and the plan item move in one transaction.
  it('Done on Today and Cancel in the meeting at the same moment: the winner shows on Today, the meeting and This week, and a retry adds no second move', async () => {
    const now = new Date('2026-10-27T12:00:00Z');
    const week = '2026-10-19';
    for (let i = 0; i < 6; i++) {
      await commitWeekPlan(db, who(people[0]!), { roomId: 'oakland', week, items: [{ id: 'vendor', owner: 'Maria', due: '2026-10-30' }] }, now);
      const t = await createTask(db, who(people[0]!), { roomId: 'oakland', approvalId: 'agent:vendor', title: 'x', system: 'x', diff: [] });
      const [a] = await db.insert(meetingActions).values({ orgId, roomId: 'oakland', sourceKey: 'finding:vendor', findingId: 'vendor', title: 'Call the vendor', owner: 'Maria', due: '2026-11-13' }).returning();
      const today = () => updateTask(db, who(people[1]!), t.id, 'done', { version: t.version });
      const meeting = () => updateAction(db, who(people[2]!), { id: a!.id, version: a!.version, patch: { status: 'cancelled' } });
      const res = await Promise.allSettled([today(), meeting()]);
      // Exactly one lands; the other is refused as stale (its record moved on), never written over the first.
      expect(res.filter((r) => r.status === 'fulfilled'), `round ${i}`).toHaveLength(1);
      for (const r of res) if (r.status === 'rejected') expect((r as PromiseRejectedResult).reason.detail, `round ${i}`).toMatchObject({ reason: 'stale_version' });
      const todayWon = res[0]!.status === 'fulfilled';
      const read = async () => {
        const [task] = await db.select().from(tasks).where(eq(tasks.id, t.id));
        const [act] = await db.select().from(meetingActions).where(eq(meetingActions.id, a!.id));
        const item = (await loadWeekPlan(db, orgId, 'oakland')).plan!.items.find((x) => x.id === 'vendor')!;
        return [task!.status, act!.status, item.status];
      };
      expect(await read(), `round ${i}`).toEqual(todayWon ? ['done', 'done', 'done'] : ['cancelled', 'cancelled', 'dropped']);
      // The winner retried (a double tap, a lost reply): refused, nothing moves, one status line each.
      await expect(todayWon ? today() : meeting()).rejects.toThrow();
      expect(await read(), `round ${i}`).toEqual(todayWon ? ['done', 'done', 'done'] : ['cancelled', 'cancelled', 'dropped']);
      const taskLines = await db.select().from(taskEvents).where(and(eq(taskEvents.taskId, t.id), eq(taskEvents.event, 'status')));
      const actLines = await db.select().from(taskEvents).where(and(eq(taskEvents.meetingActionId, a!.id), eq(taskEvents.event, 'status')));
      expect([taskLines.length, actLines.length], `round ${i}`).toEqual([1, 1]);
      await db.delete(meetingActions).where(eq(meetingActions.id, a!.id));
      await db.update(tasks).set({ status: 'cancelled' }).where(eq(tasks.id, t.id));
    }
  }, 240_000);

  it('Done on Today and Drop on This week at the same moment: one wins on every page, never a mix', async () => {
    const now = new Date('2026-10-27T12:00:00Z');
    const week = '2026-10-19';
    for (let i = 0; i < 6; i++) {
      await commitWeekPlan(db, who(people[0]!), { roomId: 'oakland', week, items: [{ id: 'vendor', owner: 'Maria', due: '2026-10-30' }] }, now);
      const t = await createTask(db, who(people[0]!), { roomId: 'oakland', approvalId: 'agent:vendor', title: 'x', system: 'x', diff: [] });
      const [a] = await db.insert(meetingActions).values({ orgId, roomId: 'oakland', sourceKey: 'finding:vendor', findingId: 'vendor', title: 'Call the vendor', owner: 'Maria', due: '2026-11-13' }).returning();
      const res = await Promise.allSettled([
        updateTask(db, who(people[1]!), t.id, 'done', { version: t.version }),
        updateWeekPlanItem(db, who(people[2]!), { roomId: 'oakland', week, id: 'vendor', status: 'dropped' }, now),
      ]);
      expect(res.some((r) => r.status === 'fulfilled'), `round ${i}`).toBe(true);
      const [task] = await db.select().from(tasks).where(eq(tasks.id, t.id));
      const [act] = await db.select().from(meetingActions).where(eq(meetingActions.id, a!.id));
      const item = (await loadWeekPlan(db, orgId, 'oakland')).plan!.items.find((x) => x.id === 'vendor')!;
      // Done first: the drop is refused (it was done on Today). Drop first: Done is refused (the task was declined).
      expect(res.filter((r) => r.status === 'fulfilled'), `round ${i}`).toHaveLength(1);
      expect([task!.status, act!.status, item.status], `round ${i}`).toEqual(res[0]!.status === 'fulfilled' ? ['done', 'done', 'done'] : ['cancelled', 'cancelled', 'dropped']);
      await db.delete(meetingActions).where(eq(meetingActions.id, a!.id));
      await db.update(tasks).set({ status: 'cancelled' }).where(eq(tasks.id, t.id));
    }
  }, 240_000);

  it('a meeting finalized and its follow-up action changed from the list at the same moment: one of the two is refused as stale, never one written over the other', async () => {
    // Review of B4.1b: finalizing wrote to an action through no version check, so a change from the list made while
    // the meeting was open was overwritten. The meeting keeps the version it read; whichever gets the room's
    // meeting-actions lock second finds the row moved and is refused whole.
    const AT = new Date('2026-11-17T17:00:00Z');
    let refusedMeeting = 0;
    let refusedList = 0;
    for (let i = 0; i < 8; i++) {
      const [a] = await db.insert(meetingActions).values({ orgId, roomId: 'oakland', sourceKey: `race:${randomUUID()}`, title: 'Call the vendor', owner: 'Racer One', due: '2026-11-13' }).returning();
      const before = await loadMeeting(db, who(people[0]!), 'oakland', AT);
      const agenda = buildAgenda(deriveRoom(SEED, 'oakland'), { sample: true, now: AT, actions: before.actions.filter((x) => x.id === a!.id) }) as unknown as { items: { id: string }[] };
      const item = agenda.items.find((x) => x.id === `follow:${a!.id}`)!;
      expect(item).toBeTruthy();
      const live = (await startMeeting(db, who(people[0]!), { roomId: 'oakland', agenda, attendees: ['Racer'] }, AT)).live!;
      const state = setOutcome(live.state, item, { status: 'reassigned', action: { owner: 'Racer Two', due: '2026-11-19' } }, AT);
      const saved = await saveMeeting(db, who(people[0]!), { id: live.id, version: live.version, state }, AT);
      const res = await Promise.allSettled([
        finalizeMeeting(db, who(people[0]!), { id: live.id, version: saved.version, state }, new Date(AT.getTime() + 10 * 60_000)),
        updateAction(db, who(people[1]!), { id: a!.id, version: 1, patch: { owner: 'Racer Three', due: '2026-11-25' } }, new Date(AT.getTime() + 5 * 60_000)),
      ]);
      // Exactly one is saved; the other is told the action moved on, with the 409 a stale saved decision gets.
      expect(res.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
      const lost = res.find((r) => r.status === 'rejected') as PromiseRejectedResult;
      expect(lost.reason.detail).toMatchObject({ reason: 'stale_version', key: `meeting-action:${a!.id}`, currentVersion: 2, expectedVersion: 1 });
      const [row] = await db.select().from(meetingActions).where(eq(meetingActions.id, a!.id));
      const lines = (await db.select().from(taskEvents).where(eq(taskEvents.meetingActionId, a!.id))).map((e) => [e.version, e.event, e.userId]).sort();
      const after = await loadMeeting(db, who(people[0]!), 'oakland', AT);
      const logged = await count(auditLog, and(eq(auditLog.orgId, orgId), eq(auditLog.action, 'meeting.finalized')));
      if (res[0]!.status === 'fulfilled') {
        // The meeting got there first: its owner and date, one version, and the list's change is nowhere.
        expect([row!.owner, row!.due, row!.version]).toEqual(['Racer Two', '2026-11-19', 2]);
        expect(lines).toEqual([[2, 'due', people[0]], [2, 'owner', people[0]]]);
        expect(after.live).toBeNull();
        refusedList++;
      } else {
        // The list got there first: its change stands whole, and nothing of the meeting was written. It is still live.
        expect([row!.owner, row!.due, row!.version]).toEqual(['Racer Three', '2026-11-25', 2]);
        expect(lines).toEqual([[2, 'due', people[1]], [2, 'owner', people[1]]]);
        expect([after.live?.id, after.live?.version]).toEqual([live.id, saved.version]);
        expect(after.history.some((h) => h.id === live.id)).toBe(false);
        refusedMeeting++;
        // Decided again on what they were told, the meeting finishes over version 2, in order.
        const again = setOutcome(state, item, { status: 'reassigned', action: { owner: 'Racer Two', due: '2026-11-20' } }, new Date(AT.getTime() + 11 * 60_000));
        await finalizeMeeting(db, who(people[0]!), { id: live.id, version: saved.version, state: again }, new Date(AT.getTime() + 12 * 60_000));
        const [end] = await db.select().from(meetingActions).where(eq(meetingActions.id, a!.id));
        expect([end!.owner, end!.due, end!.version]).toEqual(['Racer Two', '2026-11-20', 3]);
      }
      expect(await count(auditLog, and(eq(auditLog.orgId, orgId), eq(auditLog.action, 'meeting.finalized')))).toBe(logged + (res[0]!.status === 'fulfilled' ? 0 : 1));
      // One live meeting per room: this round's is finished either way; the action is closed for the next round's agenda.
      await db.update(meetingActions).set({ status: 'done' }).where(eq(meetingActions.id, a!.id));
    }
    expect(refusedMeeting + refusedList).toBe(8);
  }, 120_000);

  it('two owners remove or demote each other at the same moment: the group always keeps an owner', async () => {
    for (let i = 0; i < 6; i++) {
      const [a, b] = [`own-a-${randomUUID()}`, `own-b-${randomUUID()}`];
      await db.insert(users).values([{ id: a, name: 'A', email: `${a}@example.com` }, { id: b, name: 'B', email: `${b}@example.com` }]);
      const g = await createOwnOrg(db, a, { name: `Two owners ${i}`, rooms: [{ name: 'Room', seats: 40 }] }, { blank: true });
      await db.insert(memberships).values({ orgId: g.id, userId: b, role: 'owner', rooms: null });
      const as = (userId: string) => ({ orgId: g.id, userId, role: 'owner' as const, rooms: null });
      const res = await Promise.allSettled(i % 2
        ? [removeMember(db, as(a), b), removeMember(db, as(b), a)]
        : [updateMember(db, as(a), b, { role: 'admin' }), updateMember(db, as(b), a, { role: 'admin' })]);
      expect(res.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
      const owners = (await db.select().from(memberships).where(eq(memberships.orgId, g.id))).filter((m) => m.role === 'owner');
      expect(owners).toHaveLength(1);
    }
  }, 60_000);

  it('one save sent eight times at once (a retry storm): stored once, the rest get the first result', async () => {
    const attempt = `storm-${randomUUID().slice(0, 8)}`;
    const results = await Promise.all(Array.from({ length: 8 }, () => commitChecked(db, who(people[0]!), { roomId: 'oakland', kind: 'waste', rows: [waste(0, 2)], attempt })));
    expect(new Set(results.map((r) => r.id)).size).toBe(1);
    expect(results.filter((r) => !r.replayed).length).toBe(1);
    expect(await count(inputs, and(eq(inputs.orgId, orgId), eq(inputs.kind, 'waste')))).toBe(1);
    expect(await count(inputRequests, and(eq(inputRequests.orgId, orgId), eq(inputRequests.key, attempt)))).toBe(1);
    expect(await count(auditLog, and(eq(auditLog.orgId, orgId), eq(auditLog.action, 'input.committed')))).toBe(1);
    expect(await count(events, eq(events.orgId, orgId))).toBe(1);
  }, 120_000);

  it('eight people adding rows at once: every row is kept, versions run 1 to 8 with no gap', async () => {
    const results = await Promise.all(people.map((p, i) => commitChecked(db, who(p), { roomId: 'oakland', kind: 'waste', rows: [waste(i, i + 1)], attempt: `add-${i}-${randomUUID().slice(0, 8)}` })));
    expect(results.map((r) => r.version).sort((a, b) => a! - b!)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    const [head] = await db.select().from(inputHeads).where(and(eq(inputHeads.orgId, orgId), eq(inputHeads.roomId, 'oakland'), eq(inputHeads.kind, 'waste')));
    const [current] = await db.select().from(inputs).where(eq(inputs.id, head!.inputId!));
    expect((current!.rows as unknown[]).length).toBe(8);
    // Each save is kept as its own revision; the newest by time is the one the pointer names.
    const all = await db.select().from(inputs).where(and(eq(inputs.orgId, orgId), eq(inputs.kind, 'waste'))).orderBy(desc(inputs.createdAt));
    expect(all.length).toBe(8);
    expect(all[0]!.id).toBe(head!.inputId);
    expect(all.map((r) => r.version)).toEqual([8, 7, 6, 5, 4, 3, 2, 1]);
  }, 120_000);

  it('four workers draining the outbox at once: each event is handled once', async () => {
    for (let i = 0; i < 6; i++) await commitChecked(db, who(people[0]!), { roomId: 'oakland', kind: 'waste', rows: [waste(i, i + 1)], attempt: `ev-${i}-${randomUUID().slice(0, 8)}` });
    const seen: string[] = [];
    const handler: Handler = async (_db, batch) => { seen.push(...batch.map((e) => e.id)); await new Promise((r) => setTimeout(r, 20)); };
    const runs = await Promise.all(['w1', 'w2', 'w3', 'w4'].map((worker) => drainEvents(db, { orgId, worker, handlers: { 'input.saved': handler } })));
    expect(runs.reduce((s, r) => s + r.done, 0)).toBe(6);
    expect(seen.length).toBe(6);
    expect(new Set(seen).size).toBe(6);
    expect(await count(events, and(eq(events.orgId, orgId), eq(events.status, 'done')))).toBe(6);
  }, 120_000);
  // The job queue (server/job-queue.ts, B9.2). `recompute` stands for any job here: the run itself is a stand-in,
  // so only the queue's own statements race. Fixed clocks: a lease is judged against the time a drain is given.
  describe('the job queue', () => {
    const t0 = new Date('2026-12-03T12:05:00Z');
    const at = (ms: number) => new Date(t0.getTime() + ms);
    const mine = () => db.select().from(jobQueue).where(eq(jobQueue.orgId, orgId));
    const workers = ['w1', 'w2', 'w3', 'w4'];

    it('two workers, one job: it runs once, six times over; and twelve jobs under four workers each run once', async () => {
      for (let i = 0; i < 6; i++) {
        const now = at(i * 2 * 3_600_000);
        // The slot delivered to several servers at once is one row.
        const added = await Promise.all(workers.map(() => enqueueJob(db, 'recompute', { orgId, now })));
        expect(added.reduce((a, r) => a + r.queued, 0)).toBe(1);
        const ran: string[] = [];
        const run: UnitRun = async (_db, job, org) => { ran.push(`${job}:${org}`); await new Promise((r) => setTimeout(r, 30)); return { orgId: org, ok: true, detail: {} }; };
        const out = await Promise.all(['w1', 'w2'].map((worker) => drainJobs(db, { now, worker, run })));
        expect(ran).toEqual([`recompute:${orgId}`]);
        expect(out.reduce((a, r) => a + r.claimed, 0)).toBe(1);
        expect(out.reduce((a, r) => a + r.done, 0)).toBe(1);
      }
      expect((await mine()).map((r) => [r.status, r.attempts])).toEqual(Array.from({ length: 6 }, () => ['done', 1]));
      const now = at(24 * 3_600_000);
      await db.insert(jobQueue).values(Array.from({ length: 12 }, (_, i) => ({ job: 'recompute', orgId, key: `many:${orgId}:${i}`, maxAttempts: JOB_MAX_ATTEMPTS, createdAt: new Date(now.getTime() + i) })));
      const seen: string[] = [];
      const run: UnitRun = async (_db, _job, org) => { seen.push(randomUUID()); await new Promise((r) => setTimeout(r, 15)); return { orgId: org, ok: true, detail: {} }; };
      const out = await Promise.all(workers.map((worker) => drainJobs(db, { now, worker, run })));
      expect(seen).toHaveLength(12);
      expect(out.reduce((a, r) => a + r.done, 0)).toBe(12);
      // More than one worker took part: the rows were shared out, not queued behind one lock.
      expect(out.filter((r) => r.claimed > 0).length).toBeGreaterThan(1);
      expect((await mine()).every((r) => r.status === 'done' && r.attempts === 1)).toBe(true);
    }, 120_000);

    it('a lease that expires: nobody takes the job while it holds, exactly one of four takes it after, and the first worker’s late answer changes nothing', async () => {
      await enqueueJob(db, 'recompute', { orgId, now: t0 });
      let letGo!: () => void;
      const stuck: UnitRun = async () => { await new Promise<void>((r) => { letGo = r; }); throw new Error('answered too late'); };
      const first = drainJobs(db, { now: t0, worker: 'gone', run: stuck });
      await expect.poll(async () => (await mine())[0]?.status).toBe('running');
      const ran: string[] = [];
      const run = (worker: string): UnitRun => async (_db, _job, org) => { ran.push(worker); await new Promise((r) => setTimeout(r, 30)); return { orgId: org, ok: true, detail: {} }; };
      // Inside the lease: four workers at once take nothing.
      const early = await Promise.all(workers.map((worker) => drainJobs(db, { now: at(JOB_LEASE_MS - 1000), worker, run: run(worker) })));
      expect(early.reduce((a, r) => a + r.claimed, 0)).toBe(0);
      expect(ran).toEqual([]);
      // Past it: exactly one takes it.
      const late = await Promise.all(workers.map((worker) => drainJobs(db, { now: at(JOB_LEASE_MS + 1000), worker, run: run(worker) })));
      expect(late.reduce((a, r) => a + r.claimed, 0)).toBe(1);
      expect(ran).toHaveLength(1);
      letGo();
      expect(await first).toMatchObject({ claimed: 1, done: 0, failed: 0, dead: 0 });
      const [row] = await mine();
      expect(row).toMatchObject({ status: 'done', attempts: 2, error: null, leaseOwner: null });
    }, 120_000);

    it('a run cut off on its last try, found by four workers at once: dead once, never run again, the owner told once', async () => {
      await db.insert(jobQueue).values({ job: 'recompute', orgId, key: `cut:${orgId}`, status: 'running', attempts: JOB_MAX_ATTEMPTS, maxAttempts: JOB_MAX_ATTEMPTS, leaseOwner: 'gone', leaseUntil: at(JOB_LEASE_MS), createdAt: t0 });
      let ran = 0;
      const run: UnitRun = async (_db, _job, org) => { ran++; return { orgId: org, ok: true, detail: {} }; };
      const out = await Promise.all(workers.map((worker) => drainJobs(db, { now: at(JOB_LEASE_MS + 1000), worker, run })));
      expect(out.reduce((a, r) => a + r.dead, 0)).toBe(1);
      expect(ran).toBe(0);
      expect((await mine())[0]).toMatchObject({ status: 'dead', leaseOwner: null });
      expect(await count(notifications, and(eq(notifications.orgId, orgId), eq(notifications.kind, 'job.dead')))).toBe(1);
    }, 120_000);
  });

  describe('money', () => {
    let real: string;
    const owner = () => ({ orgId: real, userId: people[0]!, role: 'owner' as const, rooms: null });
    const approve = (period: string) => approveMonth(db, owner(), period);
    beforeEach(async () => {
      real = (await createOwnOrg(db, people[0]!, { name: 'Harbor Hospitality', rooms: [{ name: 'Harbor Grill', seats: 90 }] })).id;
      await dataSince(db, real);
      await db.insert(testWindows).values({
        orgId: real, roomId: 'harbor-grill', lever: 'overtime', metric: 'otMinutes', title: 'Overtime: Kitchen overtime', direction: 'down', baseline: 240, centsPerUnitWeek: 15,
        startedAt: '2026-08-08', guard: { avgCheckBase: 30, turnBase: 70 }, status: 'verified', method: 'diff_in_diff', bookedCents: 2800, lowCents: 2800, closedAt: new Date('2026-09-05T12:00:00Z'),
      });
    }, 120_000);

    it('one month finalized six times at once: one final invoice, one finalize on the record', async () => {
      await approve('2026-10');
      const results = await Promise.allSettled(Array.from({ length: 6 }, () => finalizeInvoice(db, owner(), '2026-10')));
      const ok = results.filter((r) => r.status === 'fulfilled') as PromiseFulfilledResult<{ id: string; status: string; totalCents: number }>[];
      expect(ok.length).toBeGreaterThanOrEqual(1);
      expect(new Set(ok.map((r) => r.value.id)).size).toBe(1);
      for (const r of ok) expect(r.value).toMatchObject({ status: 'final', totalCents: 34900 + 1860 });
      expect(await count(invoices, and(eq(invoices.orgId, real), eq(invoices.period, '2026-10')))).toBe(1);
      expect(await count(auditLog, and(eq(auditLog.orgId, real), eq(auditLog.action, 'invoice.finalized')))).toBe(1);
    }, 120_000);

    it('two later months finalized at once after a reversal: the credit is returned once', async () => {
      await approve('2026-10');
      await finalizeInvoice(db, owner(), '2026-10');
      await db.update(testWindows).set({ status: 'reversed', bookedCents: 0, reversedAt: new Date('2026-10-22T00:00:00Z') }).where(eq(testWindows.orgId, real));
      await draftInvoice(db, real, '2026-11');
      await draftInvoice(db, real, '2026-12');
      await approve('2026-11');
      await Promise.allSettled([
        finalizeInvoice(db, owner(), '2026-11'),
        (async () => { await approve('2026-12'); return finalizeInvoice(db, owner(), '2026-12'); })(),
      ]);
      const finals = await db.select().from(invoices).where(and(eq(invoices.orgId, real), eq(invoices.status, 'final')));
      const credits = finals.flatMap((f) => (f.lines as { kind: string; cents: number }[]).filter((l) => l.kind === 'credit'));
      expect(credits.map((c) => c.cents)).toEqual([-600]);
    }, 120_000);
  });

  // F07: a test window closes, reverses and stops by compare-and-set on the status the run read.
  describe('proof', () => {
    const cut = Date.UTC(2026, 9, 25);
    const summary = (opts: Parameters<typeof toastFixture>[0]) => {
      const files = toastFixture(opts);
      const { unknown: _unknown, ...s } = readToastExports(Object.entries(files).map(([name, text]) => ({ name, text })));
      return JSON.parse(JSON.stringify(s));
    };
    const now = new Date('2026-11-23T12:00:00Z');
    /** A real group whose overtime test has all four weeks in and is ready to close as verified on the next run. */
    async function readyToClose() {
      const real = (await createOwnOrg(db, people[0]!, { name: `Race Group ${randomUUID().slice(0, 8)}`, rooms: [{ name: 'Main Street', seats: 80 }] })).id;
      const v = { orgId: real, userId: people[0]!, role: 'owner' as const, rooms: null };
      await commitInput(db, { ...v, roomId: 'main-street', kind: 'toast', rows: [summary({})] });
      const w = await startWindow(db, v, { roomId: 'main-street', lever: 'overtime' });
      await commitInput(db, { ...v, roomId: 'main-street', kind: 'toast', rows: [summary({ weeks: 17, end: Date.UTC(2026, 10, 22), otCut: cut })] });
      return { real, v, w };
    }
    const audits = async (orgId: string, action: string) => (await db.select().from(auditLog).where(and(eq(auditLog.orgId, orgId), eq(auditLog.action, action)))).length;
    const told = async (orgId: string, kind: string) => (await db.select().from(notifications).where(and(eq(notifications.orgId, orgId), eq(notifications.kind, kind)))).length;
    const statusOf = async (id: string) => (await db.select().from(testWindows).where(eq(testWindows.id, id)))[0]!.status;

    it('six runs of the proof loop at once: the test closes once, is recorded once and tells people once', async () => {
      const { real, w } = await readyToClose();
      const runs = await Promise.all(Array.from({ length: 6 }, () => runProofLoop(db, real, now)));
      expect(runs.flatMap((r) => r.closed ?? [])).toEqual([w.id]);
      expect(await statusOf(w.id)).toBe('verified');
      expect(await audits(real, 'window.verified')).toBe(1);
      expect(await told(real, 'window.verified')).toBe(1);
      // Each week's reading is stored once, whichever run got there first.
      expect(await count(checkpoints, eq(checkpoints.windowId, w.id))).toBe(4);
    }, 120_000);

    it('six reverifications at once after a guardrail breaks: reversed once, recorded once, told once', async () => {
      const { real, w } = await readyToClose();
      await runProofLoop(db, real, now);
      expect(await statusOf(w.id)).toBe('verified');
      // The guest-spend baseline the test froze, doubled: the latest week now reads as a drop far past the limit.
      const g = (await db.select().from(testWindows).where(eq(testWindows.id, w.id)))[0]!.guard as { avgCheckBase: number };
      await db.update(testWindows).set({ guard: { ...g, avgCheckBase: g.avgCheckBase * 2 } }).where(eq(testWindows.id, w.id));
      const runs = await Promise.all(Array.from({ length: 6 }, () => runReverify(db, real)));
      expect(runs.flatMap((r) => r.reversed)).toEqual([w.id]);
      const [row] = await db.select().from(testWindows).where(eq(testWindows.id, w.id));
      expect(row).toMatchObject({ status: 'reversed', bookedCents: 0 });
      expect(await audits(real, 'window.reversed')).toBe(1);
      expect(await told(real, 'window.reversed')).toBe(1);
    }, 120_000);

    it('a Stop pressed while the proof loop closes the test: exactly one of them happens, and the record says which', async () => {
      // A Stop sent with the run never raced it: the Stop is two short statements and the run reads the whole group
      // first, so the Stop always finished before the run had read the test. Here the two are made to overlap: the
      // test's row is held (as a slow writer would hold it) until the Stop and the run have both read the test as
      // running and each is waiting to write its ending. Then the row is let go, and the one that asked first
      // writes; the other finds the test no longer as it read it. Which asked first alternates round by round.
      const waiting = async (n: number) => {
        for (let i = 0; i < 4000; i++) {
          const [r] = await sql`select count(*)::int as n from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'`;
          if (r!.n >= n) return;
          await new Promise((res) => setTimeout(res, 5));
        }
        throw new Error(`fewer than ${n} writers reached the held row`);
      };
      const ends: string[] = [];
      for (let i = 0; i < 6; i++) {
        const { real, v, w } = await readyToClose();
        let letGo!: () => void;
        let holding!: () => void;
        const gate = new Promise<void>((r) => { letGo = r; });
        const held = new Promise<void>((r) => { holding = r; });
        // The lock a plain update takes: it holds back both endings and nothing the run does before its own.
        const holder = sql.begin(async (tx) => { await tx`select id from test_windows where id = ${w.id} for no key update`; holding(); await gate; });
        await held;
        const start = { stop: () => stopWindow(db, v, w.id), run: () => runProofLoop(db, real, now) };
        const order = i % 2 ? (['run', 'stop'] as const) : (['stop', 'run'] as const);
        const going: Partial<Record<'stop' | 'run', Promise<PromiseSettledResult<unknown>>>> = {};
        for (const [n, k] of order.entries()) {
          going[k] = start[k]().then((value) => ({ status: 'fulfilled' as const, value }), (reason) => ({ status: 'rejected' as const, reason }));
          await waiting(n + 1);
        }
        letGo();
        await holder;
        const [stop, run] = [await going.stop!, await going.run!];
        expect(run.status).toBe('fulfilled');
        const closed = (run as PromiseFulfilledResult<{ closed?: string[] }>).value.closed ?? [];
        const status = await statusOf(w.id);
        ends.push(status);
        if (order[0] === 'stop') {
          // The Stop asked first: nothing is verified, booked or announced, though the run had read the test as running.
          expect(stop.status).toBe('fulfilled');
          expect(status).toBe('stopped');
          expect(closed).toEqual([]);
          expect([await audits(real, 'window.stopped'), await audits(real, 'window.verified'), await told(real, 'window.verified')]).toEqual([1, 0, 0]);
          expect((await db.select().from(testWindows).where(eq(testWindows.id, w.id)))[0]!.bookedCents).toBe(0);
        } else {
          // The close asked first: the Stop, which had read the test as running, is refused and leaves no line.
          expect(stop.status).toBe('rejected');
          expect(((stop as PromiseRejectedResult).reason as Error).message).toMatch(/already closed/);
          expect(status).toBe('verified');
          expect(closed).toEqual([w.id]);
          expect([await audits(real, 'window.stopped'), await audits(real, 'window.verified'), await told(real, 'window.verified')]).toEqual([0, 1, 1]);
        }
      }
      // Both endings were seen, three rounds each.
      expect(ends).toEqual(['stopped', 'verified', 'stopped', 'verified', 'stopped', 'verified']);
    }, 240_000);

    it('two people press Stop on one test at once: stopped once, one line on the record', async () => {
      const { real, v, w } = await readyToClose();
      const res = await Promise.allSettled([stopWindow(db, v, w.id), stopWindow(db, { ...v, userId: people[1]! }, w.id)]);
      expect(res.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
      expect(await statusOf(w.id)).toBe('stopped');
      expect(await audits(real, 'window.stopped')).toBe(1);
    }, 120_000);
  });

  // Saved decisions (server/actions.ts): a key is a list of rows and the newest row is the value.
  describe('saved decisions', () => {
    const manager = () => ({ orgId, userId: people[1]!, role: 'gm' as const, rooms: ['oakland'] });
    const floor = (i = 2) => ({ orgId, userId: people[i]!, role: 'floor' as const, rooms: ['oakland'] });
    const latest = async (key: string, roomId = 'oakland') => (await db.select().from(actions).where(and(eq(actions.orgId, orgId), eq(actions.roomId, roomId), eq(actions.key, key))).orderBy(desc(actions.at), desc(actions.id)).limit(1))[0]?.value;
    const iso = () => new Date().toISOString();

    it('a manager and a floor manager save the ideas list at the same moment: no idea held back from the floor manager is lost', async () => {
      const heldIds: string[] = [];
      for (let i = 0; i < 8; i++) {
        const stored = ((await latest('ideas')) ?? []) as { id: string; title: string; at: string }[];
        // What a floor manager's page holds: the list without the ideas that name someone on the team.
        const shown = stored.filter((x) => !heldIds.includes(x.id));
        const held = { id: `held-${i}`, title: `Ask Ana B. about covering the patio, round ${i}`, at: iso() };
        const mine = { id: `floor-${i}`, title: `Try a second printer at the pass, round ${i}`, at: iso() };
        heldIds.push(held.id);
        const res = await Promise.allSettled([
          saveAction(db, manager(), { roomId: 'oakland', key: 'ideas', value: [...stored, held] }),
          saveAction(db, floor(), { roomId: 'oakland', key: 'ideas', value: [...shown, mine] }),
        ]);
        expect(res.map((r) => r.status)).toEqual(['fulfilled', 'fulfilled']);
        // The floor manager's reply never carries the held idea, whoever went first.
        expect(((res[1] as PromiseFulfilledResult<{ value: { id: string }[] }>).value.value).some((x) => heldIds.includes(x.id))).toBe(false);
        const after = ((await latest('ideas')) ?? []) as { id: string }[];
        expect(heldIds.filter((id) => !after.some((x) => x.id === id))).toEqual([]);
      }
      expect(await count(actions, and(eq(actions.orgId, orgId), eq(actions.key, 'ideas')))).toBe(16);
      expect(await count(auditLog, and(eq(auditLog.orgId, orgId), eq(auditLog.action, 'action.ideas')))).toBe(16);
    }, 120_000);

    it('two people save one list whole from the same version at the same moment: exactly one is stored, the other is refused and told to reload (room, group and person keys)', async () => {
      // Founder, 2026-12-04: the later save is refused; never merged, never last save wins.
      const owner = (i: number) => ({ orgId, userId: people[i]!, role: 'owner' as const, rooms: null });
      const cases: { key: string; room: string; body: Record<string, unknown>; who: [number, number]; values: [unknown, unknown] }[] = [
        { key: 'plan', room: 'oakland', body: { roomId: 'oakland' }, who: [0, 0], values: [{ hours: 1 }, { hours: 2 }] },
        { key: 'accountant.calendar', room: GROUP, body: {}, who: [0, 0], values: [{ calendar: '445' }, { calendar: '454' }] },
        // One person, two tabs.
        { key: 'labour.view', room: `user:${people[0]!}`, body: {}, who: [0, 0], values: ['gm', 'ops'] },
      ];
      for (const c of cases) {
        let version: string | null = null;
        for (let round = 0; round < 6; round++) {
          const res = await Promise.allSettled(c.values.map((value, i) => saveAction(db, owner(c.who[i]!), { ...c.body, key: c.key, value, expected: version }, undefined, { browser: true })));
          const won = res.filter((r) => r.status === 'fulfilled') as PromiseFulfilledResult<{ id: string; value: unknown }>[];
          const lost = res.filter((r) => r.status === 'rejected') as PromiseRejectedResult[];
          expect([c.key, round, won.length, lost.length]).toEqual([c.key, round, 1, 1]);
          // The one refused is told whose value stands: the row the other one wrote.
          expect(lost[0]!.reason).toMatchObject({ name: 'ConflictError', detail: { reason: 'stale_version', key: c.key, current: { id: won[0]!.value.id, value: won[0]!.value.value } } });
          const rows = await db.select().from(actions).where(and(eq(actions.orgId, orgId), eq(actions.roomId, c.room), eq(actions.key, c.key))).orderBy(desc(actions.at), desc(actions.id));
          expect(rows).toHaveLength(round + 1);
          expect(rows[0]!.id).toBe(won[0]!.value.id);
          version = won[0]!.value.id;
        }
        // One line on the record per stored row; a refused save leaves none.
        expect(await count(auditLog, and(eq(auditLog.orgId, orgId), eq(auditLog.action, `action.${c.key}`)))).toBe(6);
      }
    }, 120_000);

    it('six people decide six different Today cards at the same moment, then take them back at once: every decision lands', async () => {
      const when = new Date();
      const all = { orgId, userId: people[0]!, role: 'owner' as const, rooms: null };
      const ids = (await loadToday(db, all, 'oakland', when)).cards.map((c: { id: string }) => c.id) as string[];
      expect(ids.length).toBeGreaterThanOrEqual(4);
      for (let round = 0; round < 3; round++) {
        await Promise.all(ids.map((cardId, i) => actOnToday(db, { ...all, userId: people[i % people.length]! }, { roomId: 'oakland', op: 'assign', cardId, to: 'gm' }, when)));
        const q = (await latest('queue')) as { assigned: Record<string, unknown>; person: Record<string, boolean> };
        expect(Object.keys(q.assigned).sort()).toEqual([...ids].sort());
        // Each decided card carries the server's mark, so a reduced role is told them apart without a model run.
        expect(Object.keys(q.person).sort()).toEqual([...ids].sort());
        await Promise.all(ids.map((cardId, i) => actOnToday(db, { ...all, userId: people[i % people.length]! }, { roomId: 'oakland', op: 'undo', cardId }, when)));
        expect(Object.keys(((await latest('queue')) as { assigned: Record<string, unknown> }).assigned)).toEqual([]);
      }
      // One row and one line on the record per decision: none doubled, none dropped.
      expect(await count(actions, and(eq(actions.orgId, orgId), eq(actions.key, 'queue')))).toBe(ids.length * 6);
      expect(await count(auditLog, and(eq(auditLog.orgId, orgId), eq(auditLog.action, 'action.queue')))).toBe(ids.length * 6);
    }, 240_000);

    it('Today is opened (and writes its marks) while a decision is saved: the decision and the marks are both kept', async () => {
      const when = new Date();
      const all = { orgId, userId: people[0]!, role: 'owner' as const, rooms: null };
      const ids = (await loadToday(db, all, 'oakland', when)).cards.map((c: { id: string }) => c.id) as string[];
      const pairs = Math.floor(ids.length / 2);
      expect(pairs).toBeGreaterThanOrEqual(2);
      for (let i = 0; i < pairs; i++) {
        const [a, b] = [ids[2 * i]!, ids[2 * i + 1]!];
        // A decision saved whole by a browser carries no mark: the next read of Today works it out and stores it.
        const was = ((await latest('queue')) ?? { done: {}, refused: {} }) as { done: Record<string, string>; refused: Record<string, string>; assigned?: Record<string, unknown> };
        await saveAction(db, all, { roomId: 'oakland', key: 'queue', value: { ...was, assigned: { ...(was.assigned ?? {}), [a]: { to: 'kitchen', at: iso() } } } });
        expect((((await latest('queue')) as { person?: Record<string, boolean> }).person ?? {})[a]).toBeUndefined();
        await Promise.all([
          loadToday(db, all, 'oakland', when),
          loadToday(db, { ...all, userId: people[3]! }, 'oakland', when),
          actOnToday(db, { ...all, userId: people[1]! }, { roomId: 'oakland', op: 'assign', cardId: b, to: 'gm' }, when),
        ]);
        const q = (await latest('queue')) as { assigned: Record<string, unknown>; person: Record<string, boolean> };
        expect(Object.keys(q.assigned)).toEqual(expect.arrayContaining([a, b]));
        expect(typeof q.person[a]).toBe('boolean');
        expect(typeof q.person[b]).toBe('boolean');
      }
    }, 240_000);

    it('a manager decides a card about one person while a floor manager saves the queue: the manager’s decision is kept', async () => {
      const when = new Date();
      // The overtime card names one person: a floor manager's Today does not build it or show a decision on it.
      expect((await loadToday(db, floor(), 'oakland', when)).cards.some((c: { id: string }) => c.id === 'ot')).toBe(false);
      const later = (ms: number) => new Promise((r) => setTimeout(r, ms));
      for (let i = 0; i < 4; i++) {
        const shown = (await loadToday(db, floor(), 'oakland', when)).state as { done: Record<string, string>; refused: Record<string, string>; snoozed: Record<string, string>; assigned: Record<string, { to: string; at: string }> };
        expect(shown.assigned.ot).toBeUndefined();
        // The floor manager's page saves the queue whole, as it was shown it (no overtime card), again and again
        // while the manager's decision is being worked out and written: before it, during it and after it.
        const theirs = (n: number) => later(n * 15).then(() => saveAction(db, floor(2 + (n % 4)), { roomId: 'oakland', key: 'queue', value: { done: shown.done, refused: shown.refused, snoozed: shown.snoozed, assigned: { ...shown.assigned, count: { to: 'kitchen', at: iso() } } } }));
        const res = await Promise.allSettled([
          actOnToday(db, manager(), { roomId: 'oakland', op: 'assign', cardId: 'ot', to: 'owner' }, when),
          ...Array.from({ length: 40 }, (_, n) => theirs(n)),
        ]);
        expect(res.filter((r) => r.status === 'rejected')).toEqual([]);
        const q = (await latest('queue')) as { assigned: Record<string, { to: string }>; person: Record<string, boolean> };
        expect(q.assigned.ot).toMatchObject({ to: 'owner' });
        expect(q.person.ot).toBe(true);
        // What the floor manager is sent back never carries it.
        for (const r of res.slice(1)) expect((r as PromiseFulfilledResult<{ value: { assigned?: Record<string, unknown> } }>).value.value.assigned?.ot).toBeUndefined();
        await actOnToday(db, manager(), { roomId: 'oakland', op: 'undo', cardId: 'ot' }, when);
      }
    }, 240_000);
  });

  // Every other writer of the `actions` table (server/action-lock.ts): read, change and write under the key's lock.
  describe('writers of a saved key outside /api/actions', () => {
    const all = () => ({ orgId, userId: people[0]!, role: 'owner' as const, rooms: null });

    it('two people move two different actions of this week’s plan at the same moment: both moves are kept', async () => {
      const now = new Date('2026-10-27T12:00:00Z');
      const week = '2026-10-19';
      const steps = ['doing', 'done', 'planned'];
      await commitWeekPlan(db, all(), { roomId: 'oakland', week, items: [{ id: 'ribeye', owner: 'Gina', due: '2026-10-30' }, { id: 'vendor', owner: 'Maria', due: '2026-11-02' }] }, now);
      for (let i = 0; i < 9; i++) {
        const to = steps[i % steps.length]!;
        const res = await Promise.allSettled([
          updateWeekPlanItem(db, all(), { roomId: 'oakland', week, id: 'ribeye', status: to }, now),
          updateWeekPlanItem(db, { ...all(), userId: people[1]! }, { roomId: 'oakland', week, id: 'vendor', status: to }, now),
        ]);
        expect(res.map((r) => r.status)).toEqual(['fulfilled', 'fulfilled']);
        const { plan } = await loadWeekPlan(db, orgId, 'oakland');
        expect(plan!.items.map((x) => [x.id, x.status])).toEqual([['ribeye', to], ['vendor', to]]);
      }
      // One row and one line on the record per commit and per move.
      expect(await count(actions, and(eq(actions.orgId, orgId), eq(actions.key, 'week.plan')))).toBe(19);
      expect(await count(auditLog, and(eq(auditLog.orgId, orgId), eq(auditLog.action, 'action.week.plan')))).toBe(19);
    }, 240_000);

    // The scripted purchasing conversation (tests/converse.test.ts), up to the choices; the last line picks one.
    const NIGHT = new Date('2026-10-28T03:15:00Z');
    const offline = (async () => { throw new Error('offline'); }) as unknown as typeof fetch;
    const talkIn = (group: string) => (userId: string, body: Record<string, unknown>) => talkSous(db, { orgId: group, userId, role: 'owner' as const, rooms: null }, { roomId: 'oakland', page: 'purchasing', ...body }, { now: NIGHT });
    async function toChoices(say: (userId: string, body: Record<string, unknown>) => Promise<unknown>, userId: string) {
      await say(userId, { text: 'How can I save money on purchasing?' });
      await say(userId, { answer: 'free' });
      await say(userId, { text: 'they are good, I want to keep them' });
      await say(userId, { text: 'yes, Pacific Seafood' });
    }
    const callIds = async (group: string) => (((await db.select().from(actions).where(and(eq(actions.orgId, group), eq(actions.roomId, 'oakland'), eq(actions.key, 'sous.calls'))).orderBy(desc(actions.at), desc(actions.id)).limit(1))[0]?.value ?? []) as { id: string }[]).map((c) => c.id);

    it('two people choose two different plans with Sous at the same moment: both calls are in the casebook', async () => {
      for (let round = 0; round < 3; round++) {
        const group = round ? (await createSampleOrg(db, { ownerId: people[0]! })).id : orgId;
        const say = talkIn(group);
        await toChoices(say, people[0]!);
        await toChoices(say, people[1]!);
        const res = await Promise.allSettled([say(people[0]!, { pick: 'ask-back' }), say(people[1]!, { pick: 'hold' })]);
        expect(res.map((r) => r.status)).toEqual(['fulfilled', 'fulfilled']);
        expect((await callIds(group)).sort()).toEqual(['talk:purchasing:ask-back', 'talk:purchasing:hold']);
      }
    }, 240_000);

    it('two people choose two different plans with Sous at the same moment: both taps and both “what works here” lines are kept', async () => {
      const ids = async (group: string, key: string) => ((((await storedAction(db, group, 'oakland', key))?.value ?? []) as { id: string }[]).map((x) => x.id)).filter((id) => id.startsWith('talk:')).sort();
      for (let round = 0; round < 3; round++) {
        const group = round ? (await createSampleOrg(db, { ownerId: people[0]! })).id : orgId;
        const say = talkIn(group);
        await toChoices(say, people[0]!);
        await toChoices(say, people[1]!);
        const res = await Promise.allSettled([say(people[0]!, { pick: 'ask-back' }), say(people[1]!, { pick: 'hold' })]);
        expect(res.map((r) => r.status)).toEqual(['fulfilled', 'fulfilled']);
        // Each choice adds one line to the room's tap log and one to what was acted on: a line added to the list as it
        // stood when the turn began wrote over the other person's line.
        expect(await ids(group, 'sous.learn'), `sous.learn, round ${round}`).toEqual(['talk:purchasing:ask-back', 'talk:purchasing:hold']);
        expect(await ids(group, 'brain.signals'), `brain.signals, round ${round}`).toEqual(['talk:purchasing:ask-back', 'talk:purchasing:hold']);
      }
    }, 240_000);

    it('two people tell Sous two lasting things at the same moment: both notes are in the room’s notebook', async () => {
      for (let round = 0; round < 3; round++) {
        const group = round ? (await createSampleOrg(db, { ownerId: people[0]! })).id : orgId;
        // A minute apart on the clock each turn is given, so the two notes are two notes by id as well as by words.
        const say = (userId: string, text: string, at: Date) => talkSous(db, { orgId: group, userId, role: 'owner' as const, rooms: null }, { roomId: 'oakland', page: 'purchasing', text }, { now: at });
        const later = new Date(NIGHT.getTime() + 60_000);
        await say(people[0]!, 'Can you scan for better supplier options?', NIGHT);
        await say(people[1]!, 'Can you scan for better supplier options?', later);
        const res = await Promise.allSettled([say(people[0]!, 'yes, until June', NIGHT), say(people[1]!, 'yes, until March', later)]);
        expect(res.map((r) => r.status)).toEqual(['fulfilled', 'fulfilled']);
        expect(res.map((r) => (r as PromiseFulfilledResult<{ saved: { note: string } | null }>).value.saved?.note)).toEqual(['We have a price deal with Bay Fish Co.: until June', 'We have a price deal with Bay Fish Co.: until March']);
        const notes = (((await storedAction(db, group, 'oakland', 'sous.notes'))?.value ?? []) as { text: string }[]).map((n) => n.text).filter((t) => t.startsWith('We have a price deal'));
        expect(notes.sort(), `round ${round}`).toEqual(['We have a price deal with Bay Fish Co.: until June', 'We have a price deal with Bay Fish Co.: until March']);
      }
    }, 240_000);

    it('one person talks to Sous about two rooms at the same moment (two tabs): both conversations are kept, in one row', async () => {
      const me = { ...all(), userId: people[2]! };
      const say = (roomId: string, body: Record<string, unknown>) => talkSous(db, me, { roomId, page: 'purchasing', ...body }, { now: NIGHT });
      const rooms = ['oakland', 'berkeley'];
      for (let round = 0; round < 5; round++) {
        // Start both over, one after the other, then open both at once.
        if (round) for (const r of rooms) await say(r, { reset: true });
        const res = await Promise.allSettled(rooms.map((r) => say(r, { text: 'How can I save money on purchasing?' })));
        expect(res.map((r) => r.status)).toEqual(['fulfilled', 'fulfilled']);
        for (const r of rooms) expect((await loadTalkFor(db, me, r)).thread, `${r}, round ${round}`).not.toBeNull();
        expect(await count(actions, and(eq(actions.orgId, orgId), eq(actions.roomId, `user:${me.userId}`), eq(actions.key, 'sous.thread')))).toBe(1);
      }
    }, 240_000);

    it('a weekly meeting is finalized while a save of the room’s set-aside findings is in flight: both stay set aside', async () => {
      const at = new Date('2026-11-10T17:00:00Z');
      const before = await loadMeeting(db, all(), 'oakland', at);
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const agenda = buildAgenda(deriveRoom(SEED, 'oakland'), { sample: true, now: at, actions: before.actions }) as any;
      const live = (await startMeeting(db, all(), { roomId: 'oakland', agenda, attendees: ['Racer'] }, at)).live!;
      // The meeting decides the ribeye finding is not for this room.
      const state = setOutcome(live.state, agenda.items.find((x: { id: string }) => x.id === 'dec:ribeye'), { status: 'rejected' }, at);
      const saved = await saveMeeting(db, all(), { id: live.id, version: live.version, state }, at);
      // A save of the same key that has read the stored value and holds the key's lock, as saveAction does, until let go.
      let letGo!: () => void;
      let holding!: () => void;
      const gate = new Promise<void>((r) => { letGo = r; });
      const held = new Promise<void>((r) => { holding = r; });
      const save = changeAction(db, orgId, 'oakland', 'findings', async (tx) => {
        const cur = ((await storedAction(tx, orgId, 'oakland', 'findings'))?.value ?? {}) as Record<string, string>;
        holding();
        await gate;
        await writeAction(tx, { orgId, roomId: 'oakland', key: 'findings', value: { ...cur, vendor: '2027-03-01T00:00:00.000Z' }, userId: people[1]! });
      });
      await held;
      const fin = finalizeMeeting(db, all(), { id: live.id, version: saved.version, state }, new Date(at.getTime() + 14 * 60_000));
      // The meeting gets as far as it can on its own (to the end, with no lock; to the lock, with one), then the save lands.
      await Promise.race([fin.catch(() => {}), new Promise((r) => setTimeout(r, 1500))]);
      letGo();
      await Promise.all([save, fin]);
      const findings = ((await storedAction(db, orgId, 'oakland', 'findings'))?.value ?? {}) as Record<string, string>;
      expect(Object.keys(findings).sort()).toEqual(['ribeye', 'vendor']);
    }, 120_000);

    it('two account mappings confirmed at the same moment: both stay in the group’s map', async () => {
      const boss = { orgId, userId: people[0]!, role: 'owner' as const, rooms: null };
      const want: string[] = [];
      for (let round = 0; round < 6; round++) {
        const levers = [`Lever${round}a`, `Lever${round}b`];
        const ids = await Promise.all(levers.map(async (lever) => (await db.insert(agentProposals).values({ orgId, key: `mapping:race:${lever}`, agent: 'ledger', kind: 'mapping', title: lever, payload: { lever, account: `40${round}0` } }).returning({ id: agentProposals.id }))[0]!.id));
        const done = await Promise.allSettled(ids.map((id) => decide(db, boss, id, { decision: 'accept' })));
        expect(done.map((d) => d.status)).toEqual(['fulfilled', 'fulfilled']);
        want.push(...levers);
        const map = ((await storedAction(db, orgId, GROUP, 'glmap'))?.value ?? {}) as Record<string, unknown>;
        for (const lever of want) expect(Object.keys(map), `round ${round}`).toContain(lever);
      }
    }, 120_000);

    it('the guardrail agent lowers two levers of one room at the same moment: both are lowered', async () => {
      const guardrail = { id: 'guardrail', permission: 'act' };
      const levers = ['Labour', 'Menu', 'Purchasing', 'Kitchen'];
      for (let round = 0; round < 6; round++) {
        const room = ['oakland', 'berkeley'][round % 2]!;
        const was = ((await storedAction(db, orgId, room, 'autonomy'))?.value ?? {}) as Record<string, number>;
        const [a, b] = [levers[round % 4]!, levers[(round + 1) % 4]!];
        const to = 3 - Math.floor(round / 2);
        await Promise.all([a, b].map((lever) => dbStore(db, orgId).apply(guardrail, { type: 'autonomy.lower', roomId: room, lever, from: to + 1, to })));
        expect((await storedAction(db, orgId, room, 'autonomy'))?.value).toEqual({ ...was, [a]: to, [b]: to });
      }
      expect(await count(actions, and(eq(actions.orgId, orgId), eq(actions.key, 'autonomy')))).toBe(12);
      expect(await count(auditLog, and(eq(auditLog.orgId, orgId), eq(auditLog.action, 'agents.autonomy.lower')))).toBe(12);
    }, 120_000);

    it('the nightly job logs its calls while someone chooses a plan with Sous: the casebook keeps both', async () => {
      // What the nightly job logs for Oakland when nobody else is writing.
      await runSous(db, orgId, { fetchImpl: offline, now: NIGHT });
      const nightly = await callIds(orgId);
      expect(nightly.length).toBeGreaterThan(0);
      // Sent together, the two never overlapped on the log: the job reads the whole group before it writes, the choice
      // is a few short statements, and the job reads the log again before writing, so this passed with the key's lock
      // taken out. Here they are made to overlap. A row of Oakland's call log is held back at the moment it is written
      // (a trigger on this scratch database that waits for a gate the test holds; gone again when the test ends), so
      // the first writer has read the log and is waiting to write when the second arrives. With the key's lock the
      // second waits its turn and builds on the first; without it both have read the same log, and one call is lost.
      const GATE = 'race:gate:sous.calls';
      const waiting = async (n: number) => {
        for (let i = 0; i < 6000; i++) {
          const [r] = await sql`select count(*)::int as n from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'`;
          if (r!.n >= n) return;
          await new Promise((res) => setTimeout(res, 5));
        }
        throw new Error(`fewer than ${n} writers reached the call log`);
      };
      await sql.unsafe(`
        create or replace function race_gate_calls() returns trigger language plpgsql as $$
        begin
          if new.key = 'sous.calls' and new.room_id = 'oakland' then perform pg_advisory_xact_lock_shared(hashtext('${GATE}')); end if;
          return new;
        end $$;
        drop trigger if exists race_gate_calls on actions;
        create trigger race_gate_calls before insert on actions for each row execute function race_gate_calls();
      `);
      try {
        for (let round = 0; round < 4; round++) {
          const group = (await createSampleOrg(db, { ownerId: people[0]! })).id;
          const say = talkIn(group);
          await toChoices(say, people[1]!);
          let letGo!: () => void;
          let holding!: () => void;
          const gate = new Promise<void>((r) => { letGo = r; });
          const held = new Promise<void>((r) => { holding = r; });
          const holder = sql.begin(async (tx) => { await tx`select pg_advisory_xact_lock(hashtext(${GATE}))`; holding(); await gate; });
          await held;
          const start = { job: () => runSous(db, group, { fetchImpl: offline, now: NIGHT }), pick: () => say(people[1]!, { pick: 'ask-back' }) };
          // Which one reaches the log first alternates: the job builds on the choice, and the choice on the job.
          const order = round % 2 ? (['pick', 'job'] as const) : (['job', 'pick'] as const);
          const going: Promise<PromiseSettledResult<unknown>>[] = [];
          try {
            for (const [n, k] of order.entries()) {
              going.push(start[k]().then((value) => ({ status: 'fulfilled' as const, value }), (reason) => ({ status: 'rejected' as const, reason })));
              // The first is waiting to write its row; the second is waiting for the key's lock (or, with no lock, to write its own).
              await waiting(n + 1);
            }
          } finally {
            letGo();
            await holder;
          }
          expect((await Promise.all(going)).map((r) => r.status), `round ${round}`).toEqual(['fulfilled', 'fulfilled']);
          expect((await callIds(group)).sort(), `round ${round}, ${order[0]} first`).toEqual([...nightly, 'talk:purchasing:ask-back'].sort());
        }
      } finally {
        await sql.unsafe('drop trigger if exists race_gate_calls on actions; drop function if exists race_gate_calls();');
      }
    }, 240_000);
  });

  // B9.6d: the everyday-save limit is one insert-or-add-one statement, so it must hold with no lock around it.
  // B4.4b: a person is taken out of the group while the open work that names them is being changed by someone else.
  describe('open work of a person losing access, changed at the same moment', () => {
    const AT = new Date('2026-11-10T17:00:00Z');
    const boss = () => ({ orgId, userId: people[0]!, role: 'owner' as const, rooms: null });
    let gina: string;
    const act = (sourceKey: string, due: string, roomId = 'oakland') => ({ orgId, roomId, sourceKey, title: `Do ${sourceKey}`, owner: 'Gina Park', due, status: 'open', createdBy: people[0]! });
    const row = async (sourceKey: string) => (await db.select().from(meetingActions).where(and(eq(meetingActions.orgId, orgId), eq(meetingActions.sourceKey, sourceKey))))[0]!;
    const lines = (a: { history: unknown }) => ((a.history as { event: string }[] | null) ?? []).map((h) => h.event);
    const CLEARED = 'owner cleared: no longer has access';
    const pause = (ms = 900) => new Promise((r) => setTimeout(r, ms));
    /** 'fulfilled', or why not (PostgreSQL's code first: 40P01 is a deadlock). */
    const settled = (r: PromiseSettledResult<unknown>) => (r.status === 'fulfilled' ? r.status : `${r.reason?.cause?.code ?? ''} ${String(r.reason?.message ?? r.reason).slice(0, 80)}`.trim());
    const isMember = async () => (await count(memberships, and(eq(memberships.orgId, orgId), eq(memberships.userId, gina)))) === 1;

    beforeEach(async () => {
      gina = `race-gina-${randomUUID()}`;
      await db.insert(users).values({ id: gina, name: 'Gina Park', email: `${gina}@example.com` });
      await db.insert(memberships).values({ orgId, userId: gina, role: 'gm', rooms: null });
    });

    /** A live meeting, saved, that closes these follow-ups (by source) and, when asked, says a finding is not for this room. */
    async function meeting(close: string[], reject?: string) {
      const before = await loadMeeting(db, boss(), 'oakland', AT);
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const agenda = buildAgenda(deriveRoom(SEED, 'oakland'), { sample: true, now: AT, actions: before.actions }) as any;
      const live = (await startMeeting(db, boss(), { roomId: 'oakland', agenda, attendees: ['Racer'] }, AT)).live!;
      let state = live.state;
      for (const key of close) {
        const item = agenda.items.find((x: { follow?: string }) => x.follow && before.actions.some((a) => a.id === x.follow && a.sourceKey === key));
        expect(item, `${key} is on the agenda`).toBeTruthy();
        state = setOutcome(state, item, { status: 'done' }, AT);
      }
      if (reject) state = setOutcome(state, agenda.items.find((x: { id: string }) => x.id === `dec:${reject}`), { status: 'rejected' }, AT);
      const saved = await saveMeeting(db, boss(), { id: live.id, version: live.version, state }, AT);
      return { id: live.id, version: saved.version, state };
    }
    /** Another connection holds one action's row until let go, so whoever reaches that row waits there. */
    function holdRow(id: string) {
      let letGo!: () => void;
      let ready!: () => void;
      const gate = new Promise<void>((r) => { letGo = r; });
      const held = new Promise<void>((r) => { ready = r; });
      const done = sql.begin(async (t) => { await t`select id from meeting_actions where id = ${id} for update`; ready(); await gate; });
      return { held, letGo, done };
    }

    // The meeting closes two of the person's actions in agenda order (by due date); the removal clears them in the
    // order it read them. Whichever row the meeting reaches second is held, so both are stopped mid-way. With no
    // shared lock, in one of the two orders each then holds the row the other needs (deadlock, 40P01): the meeting
    // fails, or the removal's hand-over is the one cancelled and the person stays the owner of open work.
    it.each([['race:a', 'race:b'], ['race:b', 'race:a']])('a meeting closes two of their actions (%s, then %s) while they are removed: both finish, and their other open work is released', async (first, second) => {
      await db.insert(meetingActions).values(act('race:b', second === 'race:b' ? '2026-11-02' : '2026-11-01'));
      await db.insert(meetingActions).values(act('race:a', second === 'race:a' ? '2026-11-02' : '2026-11-01'));
      await db.insert(meetingActions).values(act('race:other-room', '2026-12-20', 'berkeley'));
      const m = await meeting([first, second]);
      const hold = holdRow((await row(second)).id);
      await hold.held;
      const out = removeMember(db, boss(), gina);
      await Promise.race([out.catch(() => {}), pause()]);
      const fin = finalizeMeeting(db, boss(), { id: m.id, version: m.version, state: m.state }, new Date(AT.getTime() + 14 * 60_000));
      await Promise.race([fin.catch(() => {}), pause()]);
      hold.letGo();
      const res = await Promise.allSettled([out, fin, hold.done]);
      expect(res.map(settled)).toEqual(['fulfilled', 'fulfilled', 'fulfilled']);
      expect(await isMember()).toBe(false);
      expect([(await row('race:a')).status, (await row('race:b')).status]).toEqual(['done', 'done']);
      // The open action in the other room is not left with someone who can no longer act on it, and the managers are told.
      expect(await row('race:other-room')).toMatchObject({ status: 'open', owner: '', reason: UNOWNED_WHY });
      expect(await count(notifications, and(eq(notifications.orgId, orgId), eq(notifications.kind, 'team.unowned'), eq(notifications.roomId, 'berkeley')))).toBe(1);
    }, 120_000);

    // The meeting has closed the action and is about to finish (it waits for the room's set-aside findings); the
    // removal reads the person's open work in that moment. A closed action is the record of who did it: not touched.
    it('a meeting closes their action while they are removed: the closed action keeps its owner and its history', async () => {
      await db.insert(meetingActions).values([act('race:y', '2026-11-01'), act('race:other-room', '2026-12-20', 'berkeley')]);
      const m = await meeting(['race:y'], 'ribeye');
      let letGo!: () => void;
      let holding!: () => void;
      const gate = new Promise<void>((r) => { letGo = r; });
      const held = new Promise<void>((r) => { holding = r; });
      const save = changeAction(db, orgId, 'oakland', 'findings', async () => { holding(); await gate; });
      await held;
      const fin = finalizeMeeting(db, boss(), { id: m.id, version: m.version, state: m.state }, new Date(AT.getTime() + 14 * 60_000));
      await Promise.race([fin.catch(() => {}), pause()]);
      const out = removeMember(db, boss(), gina);
      await Promise.race([out.catch(() => {}), pause()]);
      letGo();
      await Promise.all([save, fin, out]);
      const y = await row('race:y');
      expect(y).toMatchObject({ status: 'done', owner: 'Gina Park', reason: null });
      expect(lines(y)).toEqual(['done (confirmed in a meeting)']);
      expect(await row('race:other-room')).toMatchObject({ status: 'open', owner: '', reason: UNOWNED_WHY });
    }, 120_000);

    // Marked done from the follow-through list (no meeting) in the moment the removal clears its owner: each writer
    // builds on what the other left, so who the owner was stays in the action's history.
    it('their action is marked done from the list while they are removed: neither history line is lost', async () => {
      await db.insert(meetingActions).values(act('race:y', '2026-11-01'));
      const y0 = await row('race:y');
      const hold = holdRow(y0.id);
      await hold.held;
      const out = removeMember(db, boss(), gina);
      await Promise.race([out.catch(() => {}), pause()]);
      const upd = updateAction(db, boss(), { id: y0.id, patch: { status: 'done' } }, AT);
      await Promise.race([upd.catch(() => {}), pause()]);
      hold.letGo();
      await Promise.all([out, upd, hold.done]);
      const y = await row('race:y');
      expect(y.status).toBe('done');
      // Cleared while it was still open, then closed: the line that says who the owner was is still there.
      expect(lines(y)).toEqual(y.owner === '' ? [CLEARED, 'done'] : ['done']);
    }, 120_000);

    // B3.3d: a meeting that is finalized reads who lost the room "since the meeting started" from the record's lines
    // by their time. A line took its time from now(), the moment its transaction began, so a change that began before
    // the meeting started and was made after it (it waited its turn behind another change to the group's members) was
    // dated before the meeting, and the person it took out stayed the owner of an open action. The same when it waits
    // later, in its hand-over, for the room's meeting actions: so the line is the last thing the change writes.
    // `change`: the two ways a person on the Team page takes the room away. `lock`: what it waits for.
    const removed = (id: string) => removeMember(db, boss(), id);
    const oneRoomLeft = (id: string) => updateMember(db, boss(), id, { role: 'gm', rooms: ['berkeley'] });
    it.each([
      ['removed from the group', 'another change to the members', removed, () => `members:${orgId}`],
      ['left with another room only', 'another change to the members', oneRoomLeft, () => `members:${orgId}`],
      ['removed from the group', 'the room’s meeting actions', removed, () => `meeting-actions:${orgId}:oakland`],
      ['left with another room only', 'the room’s meeting actions', oneRoomLeft, () => `meeting-actions:${orgId}:oakland`],
    ])('%s by a change that waited for %s while the meeting started: the meeting still writes their action with no owner', async (_how, _what, change, lock) => {
      // Someone else holds what the change needs (the members' lock, or the room's meeting actions) until let go.
      let letGo!: () => void;
      let holding!: () => void;
      const gate = new Promise<void>((r) => { letGo = r; });
      const held = new Promise<void>((r) => { holding = r; });
      const other = sql.begin(async (t) => { await t`select pg_advisory_xact_lock(hashtext(${lock()}))`; holding(); await gate; });
      await held;
      const out = change(gina);
      await Promise.race([out.catch(() => {}), pause()]);
      expect(await isMember()).toBe(true);
      // The meeting starts now, on the clock: after the change began, before it is made.
      const start = new Date();
      const before = await loadMeeting(db, boss(), 'oakland', start);
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const agenda = buildAgenda(deriveRoom(SEED, 'oakland'), { sample: true, now: start, actions: before.actions }) as any;
      const live = (await startMeeting(db, boss(), { roomId: 'oakland', agenda, attendees: ['Racer'] }, start)).live!;
      const item = agenda.items.find((x: { id: string }) => x.id === 'dec:vendor');
      const state = setOutcome(live.state, item, { status: 'accepted', action: { title: item.title, owner: 'Gina Park', due: '2099-01-01', priority: 'normal', doneWhen: 'Confirmed in writing', approval: 'None' } }, start);
      const saved = await saveMeeting(db, boss(), { id: live.id, version: live.version, state }, start);
      await pause(50);
      letGo();
      await Promise.all([out, other]);
      await finalizeMeeting(db, boss(), { id: live.id, version: saved.version, state }, new Date());
      const [vendor] = await db.select().from(meetingActions).where(and(eq(meetingActions.orgId, orgId), eq(meetingActions.meetingId, live.id), eq(meetingActions.sourceKey, 'finding:vendor')));
      expect([vendor!.status, vendor!.owner, vendor!.reason]).toEqual(['open', '', UNOWNED_WHY]);
      expect(lines(vendor!).at(-1)).toBe(CLEARED);
    }, 120_000);

    // This week's plan is one saved value, already read and written under its key's lock by both sides.
    it('their plan item is marked done, and another moved, while they are removed: every change is kept and a done item is not touched after', async () => {
      const now = new Date('2026-10-27T12:00:00Z');
      const week = '2026-10-19';
      for (let i = 0; i < 4; i++) {
        if (!(await isMember())) await db.insert(memberships).values({ orgId, userId: gina, role: 'gm', rooms: null });
        await db.insert(meetingActions).values(act(`race:plan-${i}`, '2026-11-01'));
        await commitWeekPlan(db, boss(), { roomId: 'oakland', week, items: [{ id: 'ribeye', owner: 'Maria', due: '2026-10-30' }, { id: 'vendor', owner: 'Gina Park', due: '2026-11-02' }] }, now);
        const res = await Promise.allSettled([
          removeMember(db, boss(), gina),
          updateWeekPlanItem(db, boss(), { roomId: 'oakland', week, id: 'vendor', status: 'done' }, now),
          updateWeekPlanItem(db, { ...boss(), userId: people[1]! }, { roomId: 'oakland', week, id: 'ribeye', status: 'doing' }, now),
        ]);
        expect(res.map(settled)).toEqual(['fulfilled', 'fulfilled', 'fulfilled']);
        const items = (await loadWeekPlan(db, orgId, 'oakland')).plan!.items as { id: string; owner: string; status: string; unowned?: string }[];
        expect(items.map((x) => [x.id, x.status])).toEqual([['ribeye', 'doing'], ['vendor', 'done']]);
        expect(items[0]).toMatchObject({ owner: 'Maria' });
        // Cleared before it was done (no owner, with the reason), or done first and then left as it was. Never half of each.
        expect([['', UNOWNED_WHY], ['Gina Park', undefined]]).toContainEqual([items[1]!.owner, items[1]!.unowned]);
        expect(await row(`race:plan-${i}`)).toMatchObject({ status: 'open', owner: '', reason: UNOWNED_WHY });
      }
    }, 240_000);
  });

  // Review of B4.4a: one finding is one task whichever id it is asked under. createTask's lock was keyed on the exact
  // approval id, so the plan's or the meeting's `agent:<id>` and Lever Check's `lever:<id>` never waited on each other.
  describe('one finding, asked for under every screen’s id at the same moment', () => {
    const AT = new Date('2026-11-10T17:00:00Z');
    const WEEK_NOW = new Date('2026-10-27T12:00:00Z');
    const vendorTasks = () => db.select().from(tasks).where(and(eq(tasks.orgId, orgId), eq(tasks.roomId, 'oakland')));
    const title = () => (deriveRoom(SEED, 'oakland').candidates.find((x: { id: string }) => x.id === 'vendor') as { title: string }).title;
    const ask = (userId: string, family: string) => createTask(db, who(userId), { roomId: 'oakland', approvalId: `${family}:vendor`, title: title(), system: 'Vendor', diff: [] });

    it('eight approvals of one finding at once, half as agent: and half as lever:: one task, and all eight are handed it', async () => {
      const results = await Promise.all(people.map((p, i) => ask(p, i % 2 ? 'lever' : 'agent')));
      const rows = await vendorTasks();
      expect(rows).toHaveLength(1);
      expect(new Set(results.map((t) => t.id))).toEqual(new Set([rows[0]!.id]));
      expect(await count(auditLog, and(eq(auditLog.orgId, orgId), eq(auditLog.action, 'task.created')))).toBe(1);
    }, 120_000);

    /** A meeting on Oakland, saved, that accepts the vendor finding as it stands. */
    async function agreed() {
      const before = await loadMeeting(db, who(people[0]!), 'oakland', AT);
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const agenda = buildAgenda(deriveRoom(SEED, 'oakland'), { sample: true, now: AT, actions: before.actions }) as any;
      const live = (await startMeeting(db, who(people[0]!), { roomId: 'oakland', agenda, attendees: ['Racer'] }, AT)).live!;
      const item = agenda.items.find((x: { id: string }) => x.id === 'dec:vendor');
      const state = setOutcome(live.state, item, { status: 'accepted', action: { title: item.title, owner: 'Racer', due: '2026-11-13', priority: 'normal', doneWhen: 'Confirmed in writing', approval: 'None' } }, AT);
      const saved = await saveMeeting(db, who(people[0]!), { id: live.id, version: live.version, state }, AT);
      return { id: live.id, version: saved.version, state };
    }
    const finalize = (m: Awaited<ReturnType<typeof agreed>>) => finalizeMeeting(db, who(people[0]!), m, new Date(AT.getTime() + 600_000));
    const commit = () => commitWeekPlan(db, who(people[1]!), { roomId: 'oakland', week: '2026-10-19', items: [{ id: 'vendor', owner: 'Racer', due: '2026-10-30' }] }, WEEK_NOW);

    // The overlap is held, not hoped for: another connection holds the lock the meeting's and the plan's task wait
    // on (the finding's; and the one keyed on `agent:vendor` that createTask took before this fix), so both have
    // looked for the finding's task, found none and stopped just short of making it. Lever Check is approved then.
    // Before the fix it took a different lock, made `lever:vendor` at once, and the two let go made `agent:vendor`.
    it('the meeting and the plan have both looked and are about to make the task when Lever Check is approved: one task', async () => {
      const m = await agreed();
      let letGo!: () => void;
      let ready!: () => void;
      const gate = new Promise<void>((r) => { letGo = r; });
      const held = new Promise<void>((r) => { ready = r; });
      const holder = sql.begin(async (t) => {
        for (const key of [`task:${orgId}:oakland:finding:vendor`, `task:${orgId}:oakland:agent:vendor`]) await t`select pg_advisory_xact_lock(hashtext(${key}))`;
        ready();
        await gate;
      });
      await held;
      const two = Promise.allSettled([finalize(m), commit()]);
      const waiting = async () => Number((await sql`select count(*)::int as n from pg_locks where locktype = 'advisory' and not granted and database = (select oid from pg_database where datname = current_database())`)[0]!.n);
      for (let i = 0; (await waiting()) < 2; i++) { expect(i, 'the meeting and the plan both reach the lock').toBeLessThan(400); await new Promise((r) => setTimeout(r, 50)); }
      const lever = ask(people[2]!, 'lever');
      // Long enough for an approval that waits on nobody to have been written.
      await Promise.race([lever, new Promise((r) => setTimeout(r, 1500))]);
      letGo();
      await holder;
      expect((await two).map((r) => r.status)).toEqual(['fulfilled', 'fulfilled']);
      const rows = await vendorTasks();
      expect(rows.map((t) => t.status)).toEqual(['open']);
      expect((await lever).id).toBe(rows[0]!.id);
      expect(await count(auditLog, and(eq(auditLog.orgId, orgId), eq(auditLog.action, 'task.created')))).toBe(1);
    }, 120_000);

    it('Lever Check approved over and over while the meeting is finalized and the plan committed: one task, and every approval is handed it', async () => {
      const m = await agreed();
      let running = true;
      const levers: Promise<{ id: string }>[] = [];
      const tapping = (async () => {
        for (let i = 0; running; i++) { levers.push(ask(people[2 + (i % 6)]!, 'lever')); await new Promise((r) => setTimeout(r, 15)); }
      })();
      const results = await Promise.allSettled([finalize(m), commit()]);
      levers.push(ask(people[2]!, 'lever'));
      running = false;
      await tapping;
      const handed = await Promise.all(levers);
      expect(results.map((r) => r.status)).toEqual(['fulfilled', 'fulfilled']);
      const rows = await vendorTasks();
      expect(rows.map((t) => t.status)).toEqual(['open']);
      expect(new Set(handed.map((t) => t.id))).toEqual(new Set([rows[0]!.id]));
      expect(await count(auditLog, and(eq(auditLog.orgId, orgId), eq(auditLog.action, 'task.created')))).toBe(1);
    }, 120_000);

    it.each(['verified', 'mismatch'] as const)('the finding’s task is %s when the meeting is finalized and the plan committed twice at the same moment: no second task', async (status) => {
      const first = await ask(people[2]!, 'lever');
      await db.update(tasks).set({ status, doneAt: new Date(), checkedAt: new Date() }).where(eq(tasks.id, first.id));
      const m = await agreed();
      const results = await Promise.allSettled([finalize(m), commit(), commit()]);
      // The plan is one saved list: two commits at once may be told to look again, never both lost.
      expect(results[0]!.status).toBe('fulfilled');
      expect(results.slice(1).some((r) => r.status === 'fulfilled')).toBe(true);
      expect((await vendorTasks()).map((t) => [t.id, t.status])).toEqual([[first.id, status]]);
      expect(await count(auditLog, and(eq(auditLog.orgId, orgId), eq(auditLog.action, 'task.created')))).toBe(1);
    }, 120_000);
  });

  describe('the save limit', () => {
    it('more saves than the limit sent at once from four server instances: exactly the limit is accepted', async () => {
      // Each instance has its own connections and its own memory of used-up keys.
      const pools = Array.from({ length: 4 }, () => postgres(url!, { max: 3, onnotice: () => {} }));
      try {
        const instances = pools.map((p) => drizzle(p, { schema }) as unknown as Db);
        const whoSaves = { orgId, userId: people[0]! };
        const extra = 60;
        const results = await Promise.allSettled(Array.from({ length: RATE.save.max + extra }, (_, i) => limitSaves(instances[i % instances.length]!, whoSaves)));
        const refused = results.filter((r) => r.status === 'rejected') as PromiseRejectedResult[];
        expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(RATE.save.max);
        expect(refused).toHaveLength(extra);
        for (const r of refused) {
          expect(r.reason).toBeInstanceOf(RateLimitError);
          expect(r.reason.retryAfter).toBeGreaterThan(0);
          expect(r.reason.retryAfter).toBeLessThanOrEqual(RATE.save.window);
        }
        const [row] = await db.select().from(verifications).where(eq(verifications.id, `rate:save:${orgId}:${people[0]}`));
        expect(row).toMatchObject({ value: String(RATE.save.max) });
        // Another person, and the same person in another group, are not held up by it.
        await expect(limitSaves(instances[0]!, { orgId, userId: people[1]! })).resolves.toBeUndefined();
        await expect(limitSaves(instances[1]!, { orgId: randomUUID(), userId: people[0]! })).resolves.toBeUndefined();
      } finally {
        await Promise.all(pools.map((p) => p.end()));
      }
    }, 120_000);

    it('a window that has ended, counted again by many at once: it starts once and still lets through only the limit', async () => {
      const rule = { window: 60, max: 20 };
      const key = `save:race:${randomUUID()}`;
      const then = Date.now() - 10 * 60_000;
      // Use the old window up, ten minutes ago.
      for (let i = 0; i < rule.max; i++) expect((await countInWindow(db, key, rule, then)).allowed).toBe(true);
      const pools = Array.from({ length: 3 }, () => postgres(url!, { max: 3, onnotice: () => {} }));
      try {
        const instances = pools.map((p) => drizzle(p, { schema }) as unknown as Db);
        const at = Date.now();
        const results = await Promise.all(Array.from({ length: 50 }, (_, i) => countInWindow(instances[i % instances.length]!, key, rule, at)));
        expect(results.filter((r) => r.allowed)).toHaveLength(rule.max);
        const [row] = await db.select().from(verifications).where(eq(verifications.id, `rate:${key}`));
        expect(row).toMatchObject({ value: String(rule.max) });
        expect(row!.expiresAt.getTime()).toBe(at + rule.window * 1000);
      } finally {
        await Promise.all(pools.map((p) => p.end()));
      }
    }, 120_000);
  });

  describe('the kept staffing call (B4.2)', () => {
    // Thursday Oct 29, 7:10 pm Pacific.
    const NOW = new Date('2026-10-30T02:10:00Z');
    const later = (ms: number) => new Date(NOW.getTime() + ms);
    const refs = { employees: [{ guid: 'e1', firstName: 'Ana', lastName: 'Ruiz' }, { guid: 'e2', firstName: 'Ben', lastName: 'Cho' }], jobs: [{ guid: 'j1', title: 'Server' }, { guid: 'j2', title: 'Line Cook' }] };
    const keptRow = async () => (await db.select().from(snapshots).where(and(eq(snapshots.orgId, orgId), eq(snapshots.roomId, 'oakland'), eq(snapshots.kind, 'service:dinner'))))[0]!.data as { at: string; failed?: { at: string } | null };
    /** A Toast that holds a pull at its orders request until the test lets it go, then answers or refuses. */
    function held(inner: typeof fetch, { refuse = false } = {}) {
      let release!: () => void, arrived!: () => void;
      const gate = new Promise<void>((r) => { release = r; });
      const waiting = new Promise<void>((r) => { arrived = r; });
      const f = (async (u: string, init?: RequestInit) => {
        if (String(u).includes('/orders/v2/ordersBulk')) {
          arrived();
          await gate;
          if (refuse) return new Response('{}', { status: 403, headers: { 'content-type': 'application/json' } });
        }
        return inner(u, init);
      }) as unknown as typeof fetch;
      return { f, release, waiting };
    }
    async function connected() {
      process.env.CREDENTIALS_KEY = 'k'.repeat(40);
      clearServiceCache();
      const api = fakeToastApi();
      await connectToast(db, who(people[0]!), { host: 'ws-api.toasttab.com', clientId: 'client-abcdef', secret: 'super-secret-value', restaurants: [{ guid: GUID, roomId: 'oakland' }] }, api.f);
      for (const day of ['2026-10-22', '2026-10-15', '2026-10-08']) {
        const m = mapToastDay({ orders: ordersFor(day) as never[], timeEntries: timeFor(day) as never[], refs: refs as never, tz: 'America/Los_Angeles' });
        await db.insert(posDays).values({ orgId, roomId: 'oakland', day, items: m.items, orders: m.orders, time: m.time, payments: m.payments });
      }
      return api;
    }

    it('a pull that began earlier and ends later does not replace the newer call; Today and Service answer with the newer one', async () => {
      const api = await connected();
      const a = held(api.f);
      const slow = liveService(db, who(people[0]!), 'oakland', { now: NOW, fetchImpl: a.f });
      await a.waiting;
      const newer = later(110_000);
      const b = await liveService(db, who(people[1]!), 'oakland', { now: newer, fetchImpl: api.f });
      expect(b.decision).toMatchObject({ state: 'fresh', at: newer.toISOString() });
      a.release();
      const answered = await slow;
      expect((await keptRow()).at).toBe(newer.toISOString());
      const today = await loadLive(db, who(people[0]!), 'oakland', { now: later(115_000), fetchImpl: api.f });
      expect(today.decision).toMatchObject({ state: 'fresh', at: newer.toISOString(), time: '19:11' });
      expect(answered.decision).toMatchObject({ state: 'fresh', at: newer.toISOString() });
      expect((await liveService(db, who(people[1]!), 'oakland', { now: later(115_000), fetchImpl: api.f })).decision).toEqual(today.decision);
    }, 120_000);

    it('a pull that fails after a newer one succeeded neither marks the newer call failed nor puts the older one back', async () => {
      const api = await connected();
      await liveService(db, who(people[0]!), 'oakland', { now: NOW, fetchImpl: api.f });
      clearServiceCache();
      const a = held(api.f, { refuse: true });
      const slow = liveService(db, who(people[0]!), 'oakland', { now: later(LIVE_TTL_MS + 10_000), fetchImpl: a.f });
      await a.waiting;
      const newer = later(LIVE_TTL_MS + 15_000);
      await liveService(db, who(people[1]!), 'oakland', { now: newer, fetchImpl: api.f });
      a.release();
      const answered = await slow;
      expect(answered).toMatchObject({ live: false, why: 'error' });
      const row = await keptRow();
      expect(row.at).toBe(newer.toISOString());
      expect(row.failed ?? null).toBeNull();
      const today = await loadLive(db, who(people[0]!), 'oakland', { now: later(LIVE_TTL_MS + 20_000), fetchImpl: api.f });
      expect(today.decision).toMatchObject({ state: 'fresh', why: null, at: newer.toISOString(), failedAt: null });
      expect(answered.decision).toEqual(today.decision);
    }, 120_000);

    it('eight pulls taken at eight moments and written at once: the call left is the newest, every time', async () => {
      const api = await connected();
      for (let round = 0; round < 3; round++) {
        clearServiceCache();
        const base = (round + 1) * 10 * 60_000;
        // Started newest first, so the oldest tends to be written last.
        const moments = Array.from({ length: 8 }, (_, i) => later(base + (7 - i) * 1000));
        const replies = await Promise.all(moments.map((now, i) => liveService(db, who(people[i]!), 'oakland', { now, fresh: true, fetchImpl: api.f })));
        const newest = moments[0]!.toISOString();
        expect((await keptRow()).at).toBe(newest);
        // No reader is told a call older than the one it took itself.
        replies.forEach((r, i) => expect(r.decision!.at! >= moments[i]!.toISOString()).toBe(true));
        expect((await loadLive(db, who(people[0]!), 'oakland', { now: moments[0]!, fetchImpl: api.f })).decision).toMatchObject({ state: 'fresh', at: newest });
      }
    }, 240_000);
  });
});
