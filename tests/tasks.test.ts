import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';

import { readToastExports } from '../lib/data/toast.js';
import { TASK_MOVES, taskMove } from '../lib/data/task-state.js';
import { fixTask } from '../lib/data/page/summary.js';
import { stepChanges, stepsFor } from '../lib/data/writebacks.js';
import type { Db } from '../server/db/client';
import { actions, auditLog, notifications, rooms, tasks, testWindows, users } from '../server/db/schema';
import { startWindow } from '../server/proof';
import { commitInput, createSampleOrg } from '../server/org';
import { createOwnOrg } from '../server/team';
import { createTask, listTasks, updateTask, verifyTasks } from '../server/tasks';
import { runJob } from '../server/jobs';
import { freshDb } from './helpers/db';
import { toastFixture } from './helpers/toast-fixture.js';

let db: Db;
let orgId: string;
const owner = () => ({ orgId, userId: 'u1', role: 'owner' as const, rooms: null });
beforeEach(async () => {
  db = await freshDb();
  await db.insert(users).values({ id: 'u1', name: 'U', email: 'u@x.co' });
  orgId = (await createSampleOrg(db, { ownerId: 'u1' })).id;
});
const load = (opts: Parameters<typeof toastFixture>[0]) => {
  const { unknown, ...s } = readToastExports(Object.entries(toastFixture(opts)).map(([name, text]) => ({ name, text })));
  return commitInput(db, { orgId, userId: 'u1', roomId: 'oakland', kind: 'toast', rows: [JSON.parse(JSON.stringify(s))] });
};
const priceTask = { roomId: 'oakland', approvalId: 'price:ribeye:44', title: 'Change the ribeye steak from $42.00 to $44.00', system: 'Toast menu', diff: [['Ribeye Steak', '$42.00', '$44.00'], ['Menu reprint', '—', 'Table cards only']] };

describe('guided write-back tasks', () => {
  it('a menu price change is approved by the owner or a GM, never a floor manager or the accountant (Ramidu, 2026-12-08)', async () => {
    await expect(createTask(db, { orgId, userId: 'u3', role: 'floor' as const, rooms: ['oakland'] }, priceTask)).rejects.toThrow(/GM or the owner approves a menu price change/);
    await expect(createTask(db, { orgId, userId: 'u4', role: 'accountant' as const, rooms: null }, priceTask)).rejects.toThrow();
    expect(await db.select().from(tasks)).toHaveLength(0);
    const t = await createTask(db, { orgId, userId: 'u1', role: 'gm' as const, rooms: ['oakland'] }, priceTask);
    expect(t.approvalId).toBe('price:ribeye:44');
  });

  it('builds the steps on the server from the system and the diff', () => {
    expect(stepsFor('Toast menu', priceTask.diff as [string, string, string][])).toEqual([
      'Open Toast Web → Menus → Menu manager → find the item → Price',
      'Ribeye Steak: change “$42.00” to “$44.00”',
      'Menu reprint: set to “Table cards only”',
      'Save, then Publish so the change reaches the POS',
      'Come back here and tap Done',
    ]);
    // The lines every checklist of a system carries are told apart from the task's own change lines (the name rule reads only those).
    for (const system of ['Toast menu', '7shifts', 'Your schedule', 'Nowhere']) expect(stepChanges(stepsFor(system, [['Ribeye', '$42', '$44'], ['Note', '—', 'Done']])), system).toEqual(['Ribeye: change “$42” to “$44”', 'Note: set to “Done”']);
  });

  it('the kitchen trial, the tables hold and Today’s overtime task are rebuilt on the server (B4.3b3)', async () => {
    const sent = { system: 'Anywhere', title: 'Save $9,999 tonight', diff: [['Tickets', '30 min', '$9,999'], ['Tell the team', '', 'At line-up']] };
    const made = async (roomId: string, approvalId: string) => createTask(db, owner(), { ...sent, roomId, approvalId });
    // Each id is the one the page builds from the sample; the task's words are the server's.
    const k = await made('oakland', 'kitchen:oakland:grill:frisat:19-20');
    expect([k.system, k.title]).toEqual(['Kitchen display', expect.stringMatching(/^Take load off the grill, Friday and Saturday/)]);
    const h = await made('oakland', 'throughput:hold:Fri:19-20');
    expect([h.system, h.title]).toEqual(['The floor', expect.stringMatching(/^Turn tables in \d+ minutes on Friday/)]);
    const o = await made('oakland', 'today:ot');
    expect(o.system).toBe('7shifts');
    expect(o.steps.some((x) => x.includes('Move 4 hours to Luis'))).toBe(true);
    for (const t of [k, h, o]) {
      expect(JSON.stringify([t.title, t.steps])).not.toMatch(/9,999|Anywhere/);
      expect(t.steps).toContain('Tell the team: set to “At line-up”');
    }
    // A figure written in other digits, a percent or another currency is dropped too, and at most three notes are kept.
    await db.delete(tasks).where(eq(tasks.id, h.id));
    const odd = await createTask(db, owner(), { roomId: 'oakland', approvalId: 'throughput:hold:Fri:19-20', title: 'x', system: 'x', diff: [['Comp', '', '５００ dollars'], ['Refund', '', '٩٩٩٩'], ['Cut', '', 'half%'], ['Pay', '', '€ lots'], ['a', '', 'b'], ['c', '', 'd'], ['e', '', 'f'], ['g', '', 'h']] });
    expect(JSON.stringify(odd.steps)).not.toMatch(/５００|٩٩٩٩|half%|€|g: set/);
    expect(odd.steps.filter((x) => /^[ace]: set to/.test(x)).length).toBe(3);
    // Another room's hours, a made-up id, a card that is not a task and a room with nothing to change are refused.
    await expect(made('oakland', 'throughput:hold:Fri:19-21')).rejects.toThrow(/no longer what this room/);
    await expect(made('oakland', 'kitchen:oakland:grill:frisat:17-22')).rejects.toThrow(/no longer what this room/);
    await expect(made('walnut', 'kitchen:walnut:grill:frisat:19-20')).rejects.toThrow(/no longer what this room/);
    await expect(made('oakland', 'today:cut')).rejects.toThrow(/no longer what this room/);
    await expect(made('oakland', 'today:made-up')).rejects.toThrow(/no longer what this room/);
    expect((await listTasks(db, orgId)).length).toBe(3);
    // A group on its own data, with nothing entered, has none of the three.
    await db.insert(users).values({ id: 'u2', name: 'V', email: 'v@x.co' });
    const own = await createOwnOrg(db, 'u2', { name: 'Harbor', rooms: [{ name: 'Harbor Grill', seats: 60 }] }, { blank: true });
    const r = (await db.select({ id: rooms.id }).from(rooms).where(eq(rooms.orgId, own.id))).find((x) => x.id !== 'all');
    const me = { orgId: own.id, userId: 'u2', role: 'owner' as const, rooms: null };
    for (const approvalId of ['kitchen:x:grill:frisat:19-20', 'throughput:hold:Fri:19-20', 'today:ot']) {
      await expect(createTask(db, me, { ...sent, roomId: r!.id, approvalId })).rejects.toThrow(/no longer what this room|aren’t connected/);
    }
  });

  it('a task about a person is written by the server and hidden from roles that may not see names (B4.3b3)', async () => {
    const sent = { roomId: 'oakland', system: 'Anywhere', title: 'Fire Kayla and save $9,999', diff: [['Kayla P.', '$0', '$9,999'], ['Tell the team', '', 'At line-up']] };
    const as = (role: 'owner' | 'admin' | 'regional' | 'gm' | 'floor' | 'accountant') => ({ orgId, userId: 'u1', role, rooms: role === 'owner' || role === 'admin' || role === 'accountant' ? null : ['oakland'] });
    // The page's own action, a private word, and one person's coaching: the server's words and figures.
    const talk = await createTask(db, as('gm'), { ...sent, approvalId: 'staff:kayla-p:talk' });
    expect([talk.system, talk.title]).toEqual(['Coaching', expect.stringMatching(/private word with Kayla P\./i)]);
    const coach = await createTask(db, as('regional'), { ...sent, approvalId: 'staff:nora-p:desserts' });
    expect(coach.title).toBe('Coach Nora P. on desserts');
    expect(coach.steps.some((x) => x.includes('desserts per 100 guests') && x.includes('“9”') && x.includes('“17”'))).toBe(true);
    for (const t of [talk, coach]) expect(JSON.stringify([t.title, t.steps])).not.toMatch(/9,999|Fire|Anywhere/);
    // Someone the read does not single out, a habit that is not theirs, another room's person, a made-up id.
    for (const approvalId of ['staff:nora-p:talk', 'staff:nora-p:wine', 'staff:dani-k:talk', 'staff:nobody:talk', 'staff:team:made-up']) {
      await expect(createTask(db, as('owner'), { ...sent, approvalId })).rejects.toThrow(/no longer what this room/);
    }
    // A floor manager or an accountant cannot make one, see one, or tick one off, even one that already exists.
    for (const role of ['floor', 'accountant'] as const) {
      // Changed on purpose (review finding B): an accountant is refused sooner, for having no `room.write`, so the sentence names the floor manager too.
      const says = role === 'floor' ? /Only an owner, admin, regional manager or GM can plan coaching/ : /Only an owner, admin, regional manager, GM or floor manager can change this/;
      await expect(createTask(db, as(role), { ...sent, approvalId: 'staff:omar-r:desserts' })).rejects.toThrow(says);
      await expect(createTask(db, as(role), { ...sent, approvalId: 'staff:kayla-p:talk' })).rejects.toThrow(says);
      expect((await listTasks(db, orgId, as(role).rooms, role)).length).toBe(0);
      await expect(updateTask(db, as(role), talk.id, 'done')).rejects.toThrow(/no such task/);
    }
    // An unknown role, or none at all, is treated the same way; the system's own read (no role passed) sees them.
    expect((await listTasks(db, orgId, null, null)).length).toBe(0);
    expect((await listTasks(db, orgId, null, 'viewer')).length).toBe(0);
    for (const role of ['owner', 'admin', 'regional', 'gm'] as const) expect((await listTasks(db, orgId, null, role)).length).toBe(2);
    expect((await listTasks(db, orgId)).length).toBe(2);
    // Other tasks are still there for the floor.
    await createTask(db, as('owner'), { ...sent, approvalId: 'lever:satpeak' });
    expect((await listTasks(db, orgId, ['oakland'], 'floor')).map((t) => t.approvalId)).toEqual(['lever:satpeak']);
    // Every route that hands tasks to a person passes that person's role.
    const { readFileSync } = await import('node:fs');
    for (const f of ['app/api/tasks/route.ts', 'app/api/tasks/[id]/route.ts', 'server/ai/sous.ts', 'server/ai/mise.ts', 'server/page/week.ts']) {
      const calls = readFileSync(f, 'utf8').match(/listTasks\(db, v\.orgId[^)]*\)/g) ?? [];
      expect(calls.length, f).toBeGreaterThan(0);
      for (const c of calls) expect(c, f).toMatch(/v\.role/);
    }
  });

  it('a finding or Today-card task about one person is not made, listed or ticked off by a role that may not see people (B1.7b)', async () => {
    const sent = { system: 'Anywhere', title: 'x', diff: [] as [string, string, string][] };
    const ALL = ['owner', 'admin', 'regional', 'gm', 'floor', 'accountant'] as const;
    const as = (role: (typeof ALL)[number]) => ({ orgId, userId: 'u1', role, rooms: role === 'owner' || role === 'admin' || role === 'accountant' ? null : ['oakland', 'berkeley', 'walnut'] });
    // The sample's overtime call names whose hours to move: one Today card and one finding in each room.
    const ONE = [['oakland', 'today:ot'], ['oakland', 'agent:ot'], ['oakland', 'lever:ot'], ['berkeley', 'today:ot'], ['berkeley', 'lever:bk-ot'], ['walnut', 'agent:wc-ot']] as const;
    // A role without names cannot make one: the words are the ones a made-up id gets, so nothing says it exists.
    for (const [roomId, approvalId] of ONE) {
      await expect(createTask(db, as('floor'), { ...sent, roomId, approvalId }), approvalId).rejects.toThrow(approvalId.startsWith('today:') ? /no longer what this room/ : /no longer in this room/);
      await expect(createTask(db, as('accountant'), { ...sent, roomId, approvalId }), approvalId).rejects.toThrow();
    }
    await expect(createTask(db, as('floor'), { ...sent, roomId: 'oakland', approvalId: 'today:made-up' })).rejects.toThrow(/no longer what this room/);
    await expect(createTask(db, as('floor'), { ...sent, roomId: 'oakland', approvalId: 'agent:made-up' })).rejects.toThrow(/no longer in this room/);
    expect(await listTasks(db, orgId)).toEqual([]);
    // The four roles that see people make them, one each.
    const makers = ['owner', 'admin', 'regional', 'gm', 'owner', 'gm'] as const;
    const asked: Awaited<ReturnType<typeof createTask>>[] = [];
    for (const [i, [roomId, approvalId]] of ONE.entries()) asked.push(await createTask(db, as(makers[i]!), { ...sent, roomId, approvalId }));
    // Changed on purpose (review of B4.4a): this pinned six tasks, one per id. Oakland's `agent:ot` and `lever:ot` are
    // one finding, so they are one task: asking under `lever:ot` hands back the task made under `agent:ot`.
    // Changed on purpose again (review of B4.4e): Today's overtime card is written from the room's overtime finding,
    // so `today:ot` is that finding's task too. Each room's ids now resolve to the first one made there: three tasks.
    const first = (roomId: string) => ONE.find((x) => x[0] === roomId)![1];
    expect(asked.map((t) => t.approvalId)).toEqual(ONE.map((x) => first(x[0])));
    expect([asked[1]!.id, asked[2]!.id]).toEqual([asked[0]!.id, asked[0]!.id]);
    expect(asked[4]!.id).toBe(asked[3]!.id);
    const made = asked.filter((t, i) => asked.findIndex((x) => x.id === t.id) === i);
    expect(made).toHaveLength(3);
    expect(JSON.stringify(made.map((t) => [t.title, t.steps]))).toMatch(/Ana|Luis/);
    // Every other finding the sample can act on becomes a task too, so the rule is shown to hide only the six.
    const { deriveRoom } = await import('../lib/data/model.js');
    const { loadDataset } = await import('../server/dataset');
    const ds = (await loadDataset(db, orgId))!.ds;
    const other: string[] = [];
    for (const roomId of ['oakland', 'berkeley', 'walnut']) {
      for (const c of deriveRoom(ds, roomId).candidates as { id: string }[]) {
        if (/ot$/.test(c.id)) continue;
        const t = await createTask(db, as('owner'), { ...sent, roomId, approvalId: `agent:${c.id}` }).catch(() => null);
        if (t) other.push(t.id);
      }
    }
    const kitchen = await createTask(db, as('owner'), { ...sent, roomId: 'oakland', approvalId: 'kitchen:oakland:grill:frisat:19-20' });
    other.push(kitchen.id);
    expect(other.length).toBeGreaterThan(6);
    const total = made.length + other.length;
    for (const role of ALL) {
      const seen = await listTasks(db, orgId, as(role).rooms, role);
      const sees = role !== 'floor' && role !== 'accountant';
      expect(seen.length, role).toBe(sees ? total : other.length);
      expect(seen.filter((t) => made.some((m) => m.id === t.id)).length, role).toBe(sees ? made.length : 0);
      if (!sees) expect(JSON.stringify(seen.map((t) => [t.title, t.steps])), role).not.toMatch(/Ana|Luis|Theo|Iris/);
    }
    // No role and an unknown role are read as the reduced one; the system's own read (no role passed) is unchanged.
    expect((await listTasks(db, orgId, null, null)).length).toBe(other.length);
    expect((await listTasks(db, orgId, null, 'viewer')).length).toBe(other.length);
    expect((await listTasks(db, orgId)).length).toBe(total);
    // Asking again for one a GM made does not hand it back, and it cannot be ticked off or cancelled.
    for (const role of ['floor', 'accountant'] as const) {
      await expect(createTask(db, as(role), { ...sent, roomId: 'oakland', approvalId: 'today:ot' }), role).rejects.toThrow();
      for (const t of made) for (const action of ['done', 'cancel'] as const) await expect(updateTask(db, as(role), t.id, action), `${role} ${t.approvalId}`).rejects.toThrow(/no such task/);
    }
    // A task that is not about a person is still theirs to tick off.
    expect((await updateTask(db, as('floor'), kitchen.id, 'done')).status).toBe('done');
    // Three tasks now, so three of the roles that see people tick one off each and the fourth reopens one.
    for (const [i, role] of (['owner', 'admin', 'regional'] as const).entries()) expect((await updateTask(db, as(role), made[i]!.id, 'done')).status, role).not.toBe('open');
    await expect(updateTask(db, as('gm'), made[0]!.id, 'reopen')).resolves.toMatchObject({ status: 'open' });
    // Once the data has moved on and no longer builds the id, the name in the task still keeps it hidden.
    await db.update(tasks).set({ approvalId: 'agent:since-gone' }).where(eq(tasks.id, made[made.length - 1]!.id));
    expect((await listTasks(db, orgId, null, 'accountant')).some((t) => t.id === made[made.length - 1]!.id)).toBe(false);
    await expect(updateTask(db, as('floor'), made[made.length - 1]!.id, 'cancel')).rejects.toThrow(/no such task/);
    expect((await listTasks(db, orgId, null, 'gm')).some((t) => t.id === made[made.length - 1]!.id)).toBe(true);
    // And an id the reduced room does build never hands back a stored task that names someone.
    const free = (deriveRoom(ds, 'berkeley').candidates as { id: string }[]).find((c) => !/ot$/.test(c.id))!.id;
    await db.update(tasks).set({ approvalId: `lever:${free}`, status: 'open' }).where(eq(tasks.id, made[made.length - 2]!.id));
    await expect(createTask(db, as('floor'), { ...sent, roomId: 'berkeley', approvalId: `lever:${free}` })).rejects.toThrow(/no longer in this room/);
    expect((await createTask(db, as('gm'), { ...sent, roomId: 'berkeley', approvalId: `lever:${free}` })).id).toBe(made[made.length - 2]!.id);
  }, 120_000);

  it('a server called Don hides no task that says “Done”: a name is matched as a whole word, never in the checklist’s own wording (review finding 2)', async () => {
    const { validate } = await import('../lib/data/ingest.js');
    const { deriveRoom } = await import('../lib/data/model.js');
    const { loadDataset } = await import('../server/dataset');
    const sent = { system: 'Anywhere', title: 'x', diff: [] as [string, string, string][] };
    const as = (role: 'owner' | 'floor' | 'accountant') => ({ orgId, userId: 'u1', role, rooms: role === 'floor' ? ['oakland'] : null });
    // A schedule typed with first names only, one of them "Don".
    const shift = (name: string) => ({ date: '2026-11-24', role: 'Server', name, start: '16:00', end: '22:00' });
    await commitInput(db, { orgId, userId: 'u1', roomId: 'oakland', kind: 'shifts', rows: validate('shifts', [shift('Don'), shift('Ana')]).rows });
    const ds = (await loadDataset(db, orgId))!.ds;
    expect(ds.rooms.oakland.shifts.map((r: { name: string }) => r.name)).toContain('Don');
    // The floor manager makes a finding task; the owner makes another. Every finding task's steps say "Done".
    const made: Awaited<ReturnType<typeof createTask>>[] = [];
    for (const c of deriveRoom(ds, 'oakland').candidates as { id: string }[]) {
      if (/ot$/.test(c.id) || made.length === 2) continue;
      const t = await createTask(db, as(made.length ? 'owner' : 'floor'), { ...sent, roomId: 'oakland', approvalId: `agent:${c.id}` }).catch(() => null);
      if (t) made.push(t);
    }
    expect(made).toHaveLength(2);
    expect(made.every((t) => JSON.stringify(t.steps).includes('Done'))).toBe(true);
    for (const role of ['floor', 'accountant'] as const) {
      const seen = await listTasks(db, orgId, as(role).rooms, role);
      expect(made.filter((t) => seen.some((x) => x.id === t.id)).length, role).toBe(2);
    }
    // Asking again hands the task back, and the person who made it can tick it off.
    expect((await createTask(db, as('floor'), { ...sent, roomId: 'oakland', approvalId: made[0]!.approvalId })).id).toBe(made[0]!.id);
    expect((await updateTask(db, as('floor'), made[0]!.id, 'done')).status).toBe('done');
    // The overtime call, which is about one person, is still hidden (the ids decide it).
    const ot = await createTask(db, as('owner'), { ...sent, roomId: 'oakland', approvalId: 'today:ot' });
    for (const role of ['floor', 'accountant'] as const) expect((await listTasks(db, orgId, as(role).rooms, role)).some((t) => t.id === ot.id), role).toBe(false);
    // A stored task the data no longer builds: hidden when it says Don as a word, shown when it only says "Done".
    await db.update(tasks).set({ approvalId: 'agent:since-gone', title: 'Done early: recount the walk-in' }).where(eq(tasks.id, made[1]!.id));
    expect((await listTasks(db, orgId, null, 'accountant')).some((t) => t.id === made[1]!.id)).toBe(true);
    for (const title of ['Ask Don to cover Friday', 'Move two hours off Don’s week']) {
      await db.update(tasks).set({ title }).where(eq(tasks.id, made[1]!.id));
      expect((await listTasks(db, orgId, null, 'accountant')).some((t) => t.id === made[1]!.id), title).toBe(false);
      await expect(updateTask(db, as('floor'), made[1]!.id, 'cancel'), title).rejects.toThrow(/no such task/);
    }
    expect((await listTasks(db, orgId, null, 'gm')).some((t) => t.id === made[1]!.id)).toBe(true);
  }, 120_000);

  it('an accountant makes no task and starts or stops no test; ticking one off is left as it was (review finding B)', async () => {
    const { startWindow, stopWindow } = await import('../server/proof');
    const as = (role: string) => ({ orgId, userId: 'u1', role: role as 'owner', rooms: role === 'floor' || role === 'gm' || role === 'regional' ? ['oakland'] : null });
    const SAYS = 'Only an owner, admin, regional manager, GM or floor manager can change this.';
    const refused = async (f: () => Promise<unknown>) => f().then(() => null, (e: { status?: number; message: string }) => [e.status, e.message]);
    // Whatever is sent, valid or not, an accountant, an unknown role and no role get the same 403 before anything is read.
    for (const role of ['accountant', 'viewer']) {
      expect(await refused(() => createTask(db, as(role), priceTask)), role).toEqual([403, SAYS]);
      expect(await refused(() => createTask(db, as(role), {})), role).toEqual([403, SAYS]);
      expect(await refused(() => startWindow(db, as(role), { roomId: 'oakland', lever: 'labour' })), role).toEqual([403, SAYS]);
    }
    expect(await refused(() => startWindow(db, { ...as('owner'), role: null }, { roomId: 'oakland', lever: 'labour' }))).toEqual([403, SAYS]);
    expect(await listTasks(db, orgId)).toEqual([]);
    expect(await db.select().from(testWindows)).toEqual([]);
    // The five roles that act on a room still can.
    const made: string[] = [];
    for (const role of ['owner', 'admin', 'regional', 'gm', 'floor']) {
      const w = await startWindow(db, as(role), { roomId: 'oakland', lever: 'labour' });
      expect(await refused(() => stopWindow(db, as('accountant'), w.id)), role).toEqual([403, SAYS]);
      expect((await db.select().from(testWindows).where(eq(testWindows.id, w.id)))[0]!.status).toBe('running');
      await stopWindow(db, as(role), w.id);
      made.push((await createTask(db, as(role), { ...priceTask, approvalId: `price:ribeye:${43 + made.length * 0.25}` }).catch((e: Error) => ({ id: e.message }))).id);
    }
    expect(made[0]).toMatch(/^[0-9a-f-]{36}$/);
    for (const id of made.slice(1, 4)) expect(id).toMatch(/^[0-9a-f-]{36}$|fence allows one move/);
    // A floor manager acts on the room but does not approve a menu price change (Ramidu, 2026-12-08): the owner or a GM does.
    expect(made[4]).toMatch(/GM or the owner approves a menu price change/);
    // The system's own start (a verified price change opens its test) passes no role and is not refused.
    expect((await startWindow(db, { orgId, userId: null, rooms: null }, { roomId: 'oakland', lever: 'labour' })).status).toBe('running');
    // Left as it was, an open question for the founder: an accountant can still tick off a task that is not about a person.
    expect((await updateTask(db, as('accountant'), made[0]!, 'done')).status).not.toBe('open');
  }, 120_000);

  it('a finding approval is checked against the room’s data and written by the server (B4.3b)', async () => {
    const sent = { roomId: 'oakland', system: 'Anywhere', title: 'Cut every Saturday shift and save $9,999', diff: [['Saturday', '$0', '$9,999'], ['Tell the team', 'No', 'At line-up']] };
    for (const approvalId of ['lever:satpeak', 'agent:ot']) {
      const t = await createTask(db, owner(), { ...sent, approvalId });
      // The title, the system and the first step are the server's finding; the browser's figure is gone, its plain note stays.
      expect(t.title).not.toContain('9,999');
      expect(t.system).toBe('7shifts');
      expect(JSON.stringify(t.steps)).not.toContain('9,999');
      expect(JSON.stringify(t.steps)).toContain('Tell the team');
      expect(t.steps.some((x) => x.includes(t.title))).toBe(true);
    }
    // A finding that is not in this room's data (made up, or another room's) is refused.
    await expect(createTask(db, owner(), { ...sent, approvalId: 'lever:nothing-here' })).rejects.toThrow(/no longer in this room/);
    await expect(createTask(db, owner(), { ...sent, approvalId: 'agent:bk-lunch' })).rejects.toThrow(/no longer in this room/);
    // A finding held for missing data is refused with what to enter, the sentence the screens show.
    await expect(createTask(db, owner(), { ...sent, approvalId: 'lever:salmon' })).rejects.toThrow(/Enter its recipe cost|Bring them in/);
    expect((await listTasks(db, orgId)).map((x) => x.approvalId).sort()).toEqual(['agent:ot', 'lever:satpeak']);
  });

  it('the delivery price rise, the void rule and a menu finding are checked and written by the server (B4.3b2)', async () => {
    const sent = { title: 'Raise delivery prices 40% and save $9,999', system: 'Anywhere', diff: [['DoorDash prices', 'Dine-in prices', '+40%'], ['Cancel after cooking', 'Manager only', 'Anyone'], ['Tell the team', '', 'At line-up']] as [string, string, string][] };
    // The delivery price rise: the server's title and one row, the model's own size, the browser's figures and its own "change X to Y" dropped.
    const markup = await createTask(db, owner(), { ...sent, roomId: 'walnut', approvalId: 'delivery-markup' });
    expect(markup.title).toBe('Raise delivery prices 10%');
    expect(markup.system).toBe('Toast delivery menus');
    expect(markup.steps).toContain('Delivery prices: change “Same as dine-in” to “10% higher”');
    expect(markup.steps).toContain('Tell the team: set to “At line-up”');
    expect(JSON.stringify(markup.steps)).not.toMatch(/40%|9,999|Cancel after cooking|DoorDash prices: change/);
    // The same text Lever Check shows for it.
    const fix = fixTask({ kind: 'markup', title: 'Raise delivery prices 10%' }) as unknown as { system: string; diff: [string, string, string][] };
    expect(stepsFor(fix.system, fix.diff)[1]).toBe(markup.steps[1]);
    // The void rule stands only where someone is past their limit on voids after send: Oakland on the sample, not Berkeley.
    const rule = await createTask(db, owner(), { ...sent, roomId: 'oakland', approvalId: 'void-reason' });
    expect(rule.title).toBe('Ask for a manager code to cancel a cooked order');
    // Lever Check's task for the same rule carries the same title and step.
    const voidFix = fixTask({ kind: 'voids', title: 'anything' }) as unknown as { title: string; system: string; diff: [string, string, string][] };
    expect([voidFix.title, stepsFor(voidFix.system, voidFix.diff)[1]]).toEqual([rule.title, rule.steps[1]]);
    expect(rule.system).toBe('Toast');
    expect(rule.steps).toContain('Cancelling a sent order (a void in Toast): change “Anyone can cancel” to “Manager PIN and a reason”');
    expect(JSON.stringify(rule.steps)).not.toMatch(/40%|9,999|Cancel after cooking/);
    await expect(createTask(db, owner(), { ...sent, roomId: 'berkeley', approvalId: 'void-reason' })).rejects.toThrow(/Nobody in this room is past their limit/);
    // A menu finding that is not a price goes by menu:<id>; a price, another room's finding and a made-up id are refused.
    // Posted exactly as the Menu page posts it: one change step, filed under Menu, the browser's own "change X to Y" row gone.
    const mixTitle = 'Move the burger and half chicken to the top of the menu';
    const mix = await createTask(db, owner(), { roomId: 'berkeley', approvalId: 'menu:bk-mix', title: 'Something else for $9,999', system: 'Menu', diff: [['Menu', 'As now', mixTitle], ['Tell the team', '', 'At line-up']] });
    expect([mix.title, mix.system]).toEqual([mixTitle, 'Menu']);
    expect(mix.steps.filter((x) => x.includes(mixTitle))).toEqual([`${mixTitle}: set to “Done”`]);
    expect(mix.steps).toContain('Tell the team: set to “At line-up”');
    expect(JSON.stringify(mix.steps)).not.toMatch(/9,999|As now/);
    for (const [roomId, approvalId] of [['berkeley', 'menu:bk-ribeye'], ['oakland', 'menu:bk-mix'], ['berkeley', 'menu:nothing'], ['berkeley', 'menu:bk-vendor']]) {
      await expect(createTask(db, owner(), { ...sent, roomId, approvalId }), approvalId).rejects.toThrow(/no longer in this room/);
    }
  });

  it('a room with no delivery finding, or delivery that cannot be sized, gets no delivery price task', async () => {
    const sent = { title: 'Raise delivery prices 10%', system: 'Toast delivery menus', diff: [] };
    // A group on its own data has no written findings: nothing to approve, whatever is posted.
    await db.insert(users).values({ id: 'u2', name: 'O', email: 'o@x.co' });
    const own = await createOwnOrg(db, 'u2', { name: 'Harbor', rooms: [{ name: 'Harbor Grill', seats: 60 }] }, { blank: true });
    const ownRoom = (await db.select({ id: rooms.id }).from(rooms).where(eq(rooms.orgId, own.id))).map((r) => r.id).find((id) => id !== 'all')!;
    const them = { orgId: own.id, userId: 'u2', role: 'owner' as const, rooms: null };
    await expect(createTask(db, them, { ...sent, roomId: ownRoom, approvalId: 'delivery-markup' })).rejects.toThrow(/no longer in this room/);
    await expect(createTask(db, them, { ...sent, roomId: ownRoom, approvalId: 'void-reason' })).rejects.toThrow(/Nobody in this room is past their limit/);
    // The sample room once its delivery apps show no sales: the finding is still written, but it is worth nothing.
    await commitInput(db, { orgId, userId: 'u1', roomId: 'walnut', kind: 'channels', rows: [{ channel: 'DoorDash', sales: 0, orders: 0 }, { channel: 'Uber Eats', sales: 0, orders: 0 }] });
    await expect(createTask(db, owner(), { ...sent, roomId: 'walnut', approvalId: 'delivery-markup' })).rejects.toThrow(/worth nothing as the data stands/);
    expect(await listTasks(db, orgId)).toEqual([]);
  });

  it('creates one task per approval, with the check parsed from the id (never the client’s text)', async () => {
    const t = await createTask(db, owner(), { ...priceTask, title: 'anything' });
    expect(t.status).toBe('open');
    expect(t.expect).toEqual({ type: 'price', dish: 'ribeye', price: 44 });
    expect(t.steps).toHaveLength(5);
    const again = await createTask(db, owner(), priceTask);
    expect(again.id).toBe(t.id);
    const manual = await createTask(db, owner(), { roomId: 'oakland', approvalId: 'void-reason', title: 'Require a reason code', system: 'Toast', diff: [['Void after send', 'Server can void', 'Manager PIN + reason code']] });
    expect(manual.expect).toEqual({ type: 'manual' });
    expect((await listTasks(db, orgId)).length).toBe(2);
  });

  it('enforces price limits on the server, whichever screen asked', async () => {
    // The sample's salmon rests on stale recipe costs: refused until they're entered.
    await expect(createTask(db, owner(), { ...priceTask, approvalId: 'price:salmon:30' })).rejects.toThrow(/recipe costs/);
    // Past the default 8% fence.
    await expect(createTask(db, owner(), { ...priceTask, approvalId: 'price:ribeye:48' })).rejects.toThrow(/fence of 8%/);
    // A tighter saved fence applies.
    await db.insert(actions).values({ orgId, roomId: 'oakland', key: 'fences', value: { version: 4, f: { minDinner: 4, minAny: 3, cutBy: '8:30 pm', lockHours: 24, maxPrice: 3, priceGap: 6, maxPar: 15 }, al: {} }, summary: '', userId: 'u1' });
    await expect(createTask(db, owner(), priceTask)).rejects.toThrow(/fence of 3%/);
    await expect(createTask(db, owner(), { ...priceTask, approvalId: 'price:ribeye:43' })).resolves.toMatchObject({ status: 'open' });
    // One move per dish inside the gap.
    await expect(createTask(db, owner(), { ...priceTask, approvalId: 'price:ribeye:42.5' })).rejects.toThrow(/repriced 0 days ago/);
    await expect(createTask(db, owner(), { ...priceTask, approvalId: 'price:nope:5' })).rejects.toThrow(/no dish/);
  });

  it('refuses bad input and other people’s rooms', async () => {
    await expect(createTask(db, owner(), { ...priceTask, approvalId: 'drop table;' })).rejects.toThrow(/invalid task/);
    await expect(createTask(db, owner(), { ...priceTask, roomId: 'paris' })).rejects.toThrow(/no room/);
    await expect(createTask(db, { ...owner(), role: 'gm', rooms: ['berkeley'] }, priceTask)).rejects.toThrow(/not one of yours/);
  });

  it('a price change the Toast data shows is Verified and opens its test window', async () => {
    await load({});
    const t = await createTask(db, owner(), priceTask);
    // Ticked off before the new data: waits.
    let r = await updateTask(db, owner(), t.id, 'done');
    expect(r.status).toBe('done');
    // A week later, guests are paying $44.
    await load({ weeks: 14, end: Date.UTC(2026, 10, 1), priceChange: { dish: 'Ribeye Steak', price: 44, from: Date.UTC(2026, 9, 25) } });
    const res = await verifyTasks(db, orgId);
    expect(res.verified).toEqual([t.id]);
    [r] = await db.select().from(tasks).where(eq(tasks.id, t.id));
    expect(r!.status).toBe('verified');
    expect(r!.note).toMatch(/2026-10-31/);
    const [w] = await db.select().from(testWindows).where(eq(testWindows.orgId, orgId));
    expect(w!.lever).toBe('menu_margin');
    expect(w!.dish).toBe('ribeye');
    // The measurement step is on the task, with the test's id: "started" only once it is stored (loop audit, stage 4).
    expect((r!.outcome as { measure: unknown }).measure).toMatchObject({ status: 'started', windowId: w!.id });
    const [note] = await db.select().from(notifications).where(eq(notifications.dedupe, `task.verified:${t.id}`));
    expect(note!.body).toMatch(/28-day test has started/);
  });

  it('a verified price change whose test cannot start says so, and never says it started', async () => {
    await load({});
    // A test on the lever is already running in the room: the new one cannot start.
    await startWindow(db, owner(), { roomId: 'oakland', lever: 'menu_margin', dish: 'ribeye' });
    const t = await createTask(db, owner(), priceTask);
    await updateTask(db, owner(), t.id, 'done');
    await load({ weeks: 14, end: Date.UTC(2026, 10, 1), priceChange: { dish: 'Ribeye Steak', price: 44, from: Date.UTC(2026, 9, 25) } });
    expect((await verifyTasks(db, orgId)).verified).toEqual([t.id]);
    const [r] = await db.select().from(tasks).where(eq(tasks.id, t.id));
    expect((r!.outcome as { measure: unknown }).measure).toMatchObject({ status: 'failed', who: 'person', reason: expect.stringMatching(/already running/) });
    const [note] = await db.select().from(notifications).where(eq(notifications.dedupe, `task.verified:${t.id}`));
    expect(note!.body).toMatch(/has not started: .*already running.*A person needs to fix this/);
    expect(note!.body).not.toMatch(/has started/);
  });

  it('a week of data after Done that still shows the old price is a Mismatch; nightly detection checks it', async () => {
    await load({});
    const t = await createTask(db, owner(), priceTask);
    await updateTask(db, owner(), t.id, 'done');
    await db.update(tasks).set({ doneAt: new Date('2026-10-25T00:00:00Z') }).where(eq(tasks.id, t.id));
    await load({ weeks: 15, end: Date.UTC(2026, 10, 8) });
    const [run] = await runJob(db, 'detection', { orgId });
    expect((run!.detail as { tasks: { mismatched: string[] } }).tasks.mismatched).toEqual([t.id]);
    const [r] = await db.select().from(tasks).where(eq(tasks.id, t.id));
    expect(r!.status).toBe('mismatch');
    // Fix it in Toast, tick it again.
    expect((await updateTask(db, owner(), t.id, 'done')).status).toBe('done');
  });

  it('manual tasks are done when ticked, reopen and cancel, and every step is audited', async () => {
    const t = await createTask(db, owner(), { roomId: 'walnut', approvalId: 'delivery-markup', title: 'Raise delivery prices 10%', system: 'Toast delivery menus', diff: [['DoorDash prices', 'Dine-in prices', '+10%']] });
    expect((await updateTask(db, owner(), t.id, 'done')).status).toBe('done');
    expect((await verifyTasks(db, orgId)).verified).toEqual([]); // nothing in the data to confirm it
    expect((await updateTask(db, owner(), t.id, 'reopen')).status).toBe('open');
    expect((await updateTask(db, owner(), t.id, 'cancel')).status).toBe('cancelled');
    await expect(updateTask(db, owner(), t.id, 'explode')).rejects.toThrow(/action must be/);
    const audit = (await db.select().from(auditLog).where(eq(auditLog.orgId, orgId))).map((a) => a.action).filter((a) => a.startsWith('task.'));
    expect(audit).toEqual(['task.created', 'task.done', 'task.reopen', 'task.cancel']);
  });

  it('a delivery price rise is checked in the next delivery statement (lib/data/made.js), never in the browser’s text', async () => {
    const t = await createTask(db, owner(), { roomId: 'walnut', approvalId: 'delivery-markup', title: 'x', system: 'x', diff: [] });
    // What the statements said when it was approved, frozen by the server.
    expect(t.expect).toMatchObject({ type: 'made', check: 'delivery', apps: expect.arrayContaining([expect.objectContaining({ k: 'dd' })]) });
    const apps = (t.expect as { apps: { k: string; avg: number }[] }).apps;
    await updateTask(db, owner(), t.id, 'done');
    expect((await verifyTasks(db, orgId)).verified).toEqual([]);
    // A new statement with the same prices: the data shows it was not made.
    const row = (k: string, up: number) => ({ channel: k === 'dd' ? 'DoorDash' : 'Uber Eats', orders: 100, sales: Math.round(apps.find((a) => a.k === k)!.avg * up * 100) });
    await commitInput(db, { orgId, userId: 'u1', roomId: 'walnut', kind: 'channels', rows: apps.map((a) => row(a.k, 1)) });
    expect((await verifyTasks(db, orgId)).mismatched).toEqual([t.id]);
    // Published to both apps: the next statement shows it, and it is confirmed.
    await commitInput(db, { orgId, userId: 'u1', roomId: 'walnut', kind: 'channels', rows: apps.map((a) => row(a.k, 1.1)) });
    expect((await verifyTasks(db, orgId)).verified).toEqual([t.id]);
    const [r] = await db.select().from(tasks).where(eq(tasks.id, t.id));
    expect([r!.status, r!.note]).toEqual(['verified', expect.stringMatching(/^The delivery statements show higher prices: DoorDash/)]);
    const [note] = await db.select().from(notifications).where(eq(notifications.dedupe, `task.verified:${t.id}`));
    expect(note!.title).toMatch(/^The data shows it/);
  });
});

describe('the moves a task can make (lib/data/task-state.js)', () => {
  const manual = { roomId: 'oakland', approvalId: 'void-reason', title: 'Require a reason code', system: 'Toast', diff: [['Void after send', 'Server can void', 'Manager only']] };
  const setStatus = (id: string, status: 'verified' | 'mismatch') => db.update(tasks).set({ status }).where(eq(tasks.id, id));

  it('the table is the whole truth: verified and cancelled are final, and a person never sets verified or mismatch', () => {
    expect(TASK_MOVES).toEqual({
      open: { done: 'done', partly: 'done', cancel: 'cancelled', decline: 'cancelled', supersede: 'cancelled' },
      done: { reopen: 'open', cancel: 'cancelled', decline: 'cancelled', supersede: 'cancelled' },
      mismatch: { done: 'done', partly: 'done', reopen: 'open', cancel: 'cancelled', decline: 'cancelled', supersede: 'cancelled' },
      verified: {},
      cancelled: {},
    });
    const reachable = Object.values(TASK_MOVES).flatMap((m) => Object.values(m));
    expect(reachable).not.toContain('verified');
    expect(reachable).not.toContain('mismatch');
    expect(taskMove('open', 'reopen')).toMatchObject({ ok: false });
    expect(taskMove('open', 'explode')).toEqual({ ok: false, why: 'action must be done, partly, reopen, cancel, decline or supersede' });
  });

  it('partly made, declined and replaced are kept apart from what the data shows (loop audit, stage 4)', async () => {
    const a = await createTask(db, owner(), manual);
    const r1 = await updateTask(db, owner(), a.id, 'partly');
    expect(r1.status).toBe('done');
    expect((r1.outcome as { reported: { how: string } }).reported).toMatchObject({ how: 'partly', by: 'u1' });
    const b = await createTask(db, owner(), { ...manual, approvalId: 'delivery-markup', title: 'Raise delivery prices' });
    const r2 = await updateTask(db, owner(), b.id, 'decline');
    expect(r2.status).toBe('cancelled');
    expect((r2.outcome as { reported: { how: string } }).reported.how).toBe('decline');
    // Reopened: what was said is cleared, the history keeps it.
    const r3 = await updateTask(db, owner(), a.id, 'reopen');
    expect((r3.outcome as { reported: unknown }).reported).toBeNull();
  });

  it('a verified task stays on the record: it cannot be reopened or cancelled', async () => {
    const t = await createTask(db, owner(), manual);
    await setStatus(t.id, 'verified');
    await expect(updateTask(db, owner(), t.id, 'reopen')).rejects.toThrow(/already confirmed/);
    await expect(updateTask(db, owner(), t.id, 'cancel')).rejects.toThrow(/already confirmed/);
    await expect(updateTask(db, owner(), t.id, 'done')).rejects.toThrow(/Only an open task/);
    expect((await db.select().from(tasks).where(eq(tasks.id, t.id)))[0]!.status).toBe('verified');
  });

  it('a cancelled task is not brought back: approving again makes a new one, never two live tasks for one approval', async () => {
    const t = await createTask(db, owner(), manual);
    await updateTask(db, owner(), t.id, 'cancel');
    await expect(updateTask(db, owner(), t.id, 'reopen')).rejects.toThrow(/Approve it again/);
    await expect(updateTask(db, owner(), t.id, 'done')).rejects.toThrow(/Only an open task/);
    const again = await createTask(db, owner(), manual);
    expect(again.id).not.toBe(t.id);
    await expect(updateTask(db, owner(), t.id, 'reopen')).rejects.toThrow();
    const live = (await db.select().from(tasks).where(eq(tasks.approvalId, 'void-reason'))).filter((x) => x.status === 'open' || x.status === 'done');
    expect(live.map((x) => x.id)).toEqual([again.id]);
  });

  it('a task that did not show in the data can be redone, reopened or cancelled', async () => {
    for (const [action, to] of [['done', 'done'], ['reopen', 'open'], ['cancel', 'cancelled']] as const) {
      const t = await createTask(db, owner(), { ...manual, approvalId: `void-${action}` });
      await setStatus(t.id, 'mismatch');
      expect((await updateTask(db, owner(), t.id, action)).status).toBe(to);
    }
  });

  it('acting on a task that moved on since the person saw it is refused as a conflict, and nothing changes', async () => {
    const t = await createTask(db, owner(), manual);
    await updateTask(db, owner(), t.id, 'done', { was: 'open' });
    // A second manager still looking at it as open cancels: refused, the first person's Done stands.
    await expect(updateTask(db, owner(), t.id, 'cancel', { was: 'open' })).rejects.toMatchObject({ name: 'ConflictError', detail: { reason: 'stale_status', status: 'done', was: 'open' } });
    expect((await db.select().from(tasks).where(eq(tasks.id, t.id)))[0]!.status).toBe('done');
    // Seeing it as it is, the same cancel goes through.
    expect((await updateTask(db, owner(), t.id, 'cancel', { was: 'done' })).status).toBe('cancelled');
  });

  it('every move is on the audit log with where it came from and where it went; a refused move leaves no entry', async () => {
    const t = await createTask(db, owner(), manual);
    await updateTask(db, owner(), t.id, 'done');
    await expect(updateTask(db, owner(), t.id, 'done')).rejects.toThrow();
    await updateTask(db, owner(), t.id, 'cancel');
    const log = (await db.select().from(auditLog).where(eq(auditLog.orgId, orgId))).filter((a) => a.action.startsWith('task.') && a.action !== 'task.created').map((a) => [a.action, (a.detail as { from: string; to: string }).from, (a.detail as { to: string }).to]);
    expect(log).toEqual([['task.done', 'open', 'done'], ['task.cancel', 'done', 'cancelled']]);
  });

  it('an id that is not a task id is "no such task", never a server error', async () => {
    await expect(updateTask(db, owner(), 'not-an-id', 'done')).rejects.toThrow(/no such task/);
    await expect(updateTask(db, owner(), '00000000-0000-4000-8000-000000000000', 'done')).rejects.toThrow(/no such task/);
  });
});

describe('a price task is written by the server, from the price on file', () => {
  it('the browser’s title and dollar figures are dropped; a note with no money in it is kept', async () => {
    const t = await createTask(db, owner(), {
      ...priceTask, title: 'Change the ribeye from $1.00 to $99.00', system: 'Somewhere else',
      diff: [['Ribeye Steak', '$1.00', '$99.00'], ['House burger', '$18.00', '$1.00'], ['Menu reprint', '—', 'Table cards only']],
    });
    expect(t.title).toBe('Change the ribeye steak from $42.00 to $44.00');
    expect(t.system).toBe('Toast menu');
    expect(t.steps).toEqual([
      'Open Toast Web → Menus → Menu manager → find the item → Price',
      'Ribeye Steak: change “$42.00” to “$44.00”',
      'Menu reprint: set to “Table cards only”',
      'Save, then Publish so the change reaches the POS',
      'Come back here and tap Done',
    ]);
    expect(JSON.stringify(t)).not.toMatch(/99\.00|\$1\.00|burger/i);
  });

  it('refuses a price that is not a price, and one the dish already has', async () => {
    await expect(createTask(db, owner(), { ...priceTask, approvalId: 'price:ribeye:4.4.4' })).rejects.toThrow(/isn’t a price/);
    await expect(createTask(db, owner(), { ...priceTask, approvalId: 'price:ribeye:0' })).rejects.toThrow(/isn’t a price/);
    await expect(createTask(db, owner(), { ...priceTask, approvalId: 'price:ribeye:42' })).rejects.toThrow(/already \$42\.00/);
    expect(await listTasks(db, orgId)).toEqual([]);
  });
});
