import { and, eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';

import { validate } from '../lib/data/ingest.js';
import type { Db } from '../server/db/client';
import { auditLog, tasks, users } from '../server/db/schema';
import { commitInput, createSampleOrg } from '../server/org';
import { clearServiceCache } from '../server/page/service';
import { loadStaffing, refuseShift } from '../server/page/staffing';
import { loadToday } from '../server/page/today';
import { createTask, listTasks, updateTask, verifyTasks } from '../server/tasks';
import { freshDb } from './helpers/db';

/* The pre-shift staffing call on the server, for a room run by hand: three
 * weeks of dinners by hour and tonight's schedule typed on Data. Tuesday
 * Nov 24, noon Pacific. */
let db: Db;
let orgId: string;
type V = { orgId: string; userId: string; role: 'owner' | 'admin' | 'gm' | 'floor'; rooms: string[] | null };
const owner = (): V => ({ orgId, userId: 'u1', role: 'owner', rooms: null });
const gm = (rooms: string[] | null = ['oakland']) => ({ orgId, userId: 'u2', role: 'gm' as const, rooms });
const floor = () => ({ orgId, userId: 'u3', role: 'floor' as const, rooms: ['oakland'] });
const NOW = new Date('2026-11-24T20:00:00Z');
const TUE = '2026-11-24';
const ID = 'shift:2026-11-24:dinner:start:server-diana-1630:1700';

const add = (iso: string, n: number) => new Date(Date.parse(`${iso}T12:00:00Z`) + n * 864e5).toISOString().slice(0, 10);
const HOURS = [[16, 6, 3], [17, 20, 4], [18, 36, 4], [19, 40, 4], [20, 24, 4], [21, 12, 4]];
const SERVICES = Array.from({ length: 21 }, (_, i) => add(TUE, -(i + 1))).flatMap((d) => HOURS.map(([h, covers, servers]) => ({ date: d, hour: `${h}:00`, covers, servers })));
const sh = (name: string, start: string, end: string, extra: Record<string, unknown> = {}) => ({ date: TUE, role: 'Server', name, start, end, rate: 24, ...extra });
const SHIFTS = [sh('Ana', '16:00', '22:00'), sh('Ben', '16:00', '22:00'), sh('Carlos', '16:00', '22:00'), sh('Diana', '16:30', '22:00')];
const rowsOf = (kind: string, r: unknown[]) => validate(kind, r).rows;
const commit = (kind: string, r: unknown[]) => commitInput(db, { orgId, userId: 'u1', roomId: 'oakland', kind, rows: rowsOf(kind, r) });
const approve = (v: V = owner(), approvalId = ID, extra: Record<string, unknown> = {}) =>
  createTask(db, v, { roomId: 'oakland', approvalId, title: 'Whatever the browser says', system: 'Somewhere', diff: [], ...extra }, { now: NOW });

beforeEach(async () => {
  db = await freshDb();
  clearServiceCache();
  await db.insert(users).values([{ id: 'u1', name: 'Maria', email: 'o@example.com' }, { id: 'u2', name: 'Marcus', email: 'g@example.com' }, { id: 'u3', name: 'Fay', email: 'f@example.com' }]);
  orgId = (await createSampleOrg(db, { ownerId: 'u1' })).id;
  await commit('services', SERVICES);
  await commit('shifts', SHIFTS);
});

describe('Staffing on the server', () => {
  it('reads the same call the browser shows, for the viewer’s own room only', async () => {
    const r = await loadStaffing(db, owner(), { roomId: 'oakland', date: TUE }, { now: NOW }) as Record<string, any>;
    expect(r.dinner).toMatchObject({ state: 'act', approvalId: ID, estimate: { cents: 1200, claim: 'est' } });
    expect(r.lunch.state).toBe('closed');
    await expect(loadStaffing(db, gm(['berkeley']), { roomId: 'oakland' }, { now: NOW })).rejects.toThrow(/not one of yours/);
    await expect(loadStaffing(db, owner(), { roomId: 'oakland', date: '2027-06-01' }, { now: NOW })).rejects.toThrow(/two months/);
  });

  it('approving re-checks the call and keeps the server’s own evidence, not the browser’s words', async () => {
    const t = await approve();
    expect(t.title).toBe('Start Diana at 5 pm, not 4:30 pm');
    expect(t.system).toBe('Your schedule');
    expect(t.expect).toEqual({ type: 'shift', date: TUE, meal: 'dinner', kind: 'start' });
    const ev = t.evidence as Record<string, any>;
    expect(ev).toMatchObject({ rule: 'staffing.v1', approvedByName: 'Maria', approvedRole: 'owner', estimate: { minutes: 30, rateCents: 2400, cents: 1200 } });
    expect(ev.version).toMatch(/^[0-9a-f]{8}$/);
    const [audit] = await db.select().from(auditLog).where(and(eq(auditLog.orgId, orgId), eq(auditLog.action, 'task.created')));
    expect(audit!.detail).toMatchObject({ approvalId: ID, evidence: true, version: ev.version });
  });

  it('a retry or a second manager on the same change gets the same task; a different change for the service is refused', async () => {
    const [a, b] = await Promise.all([approve(), approve(gm())]);
    expect(a.id).toBe(b.id);
    expect(await db.select().from(tasks).where(eq(tasks.approvalId, ID))).toHaveLength(1);
    await expect(approve(owner(), 'shift:2026-11-24:dinner:end:server-ana-1600:2000')).rejects.toThrow(/already has an approved staffing change/);
  });

  it('a floor manager can’t approve; a GM of another room can’t either', async () => {
    await expect(approve(floor())).rejects.toThrow(/floor manager/);
    await expect(approve(gm(['berkeley']))).rejects.toThrow(/not one of yours/);
    await expect(refuseShift(db, owner(), { roomId: 'oakland', approvalId: 'shift:nope' }, { now: NOW })).rejects.toThrow(/isn’t a staffing change/);
  });

  it('refuses when the facts moved since the card was shown, or the time to decide has passed', async () => {
    // Diana is now on at 5 already: the schedule fits, so the 4:30 change no longer stands.
    await commit('shifts', SHIFTS.map((s) => (s.name === 'Diana' ? { ...s, start: '17:00' } : s)));
    await expect(approve()).rejects.toThrow(/changed since it was shown|numbers moved/);
    await commit('shifts', SHIFTS);
    await expect(createTask(db, owner(), { roomId: 'oakland', approvalId: ID, title: 't', system: 's', diff: [] }, { now: new Date('2026-11-24T23:45:00Z') })).rejects.toThrow(/changed since it was shown/);
    await expect(approve()).resolves.toMatchObject({ approvalId: ID });
  });

  it('a send-home made up outside Service is refused by the same check Service runs', async () => {
    await expect(approve(owner(), 'cut:2026-11-24:20:00')).rejects.toThrow();
    expect(await db.select().from(tasks).where(eq(tasks.approvalId, 'cut:2026-11-24:20:00'))).toHaveLength(0);
  });

  it('Today shows the call as one card, and the approval moves it to Being handled', async () => {
    const t0 = await loadToday(db, owner(), 'oakland', NOW) as Record<string, any>;
    const card = t0.cards.find((c: { id: string }) => c.id === `staff:${TUE}:dinner`);
    expect(card).toMatchObject({ state: 'needs_review' });
    await approve();
    const t1 = await loadToday(db, owner(), 'oakland', NOW) as Record<string, any>;
    expect(t1.cards.find((c: { id: string }) => c.id === `staff:${TUE}:dinner`).state).toBe('approved');
  });

  it('clock-ins entered after the shift confirm the change, or say it fell short; nothing is counted as savings', async () => {
    const t = await approve();
    await updateTask(db, owner(), t.id, 'done');
    // A 15-minute-late start: $6 observed against the $12 estimated, so the task says it doesn't match yet.
    await commit('shifts', SHIFTS.map((s) => ({ ...s, clock_in: s.name === 'Diana' ? '16:45' : s.start, clock_out: s.end })));
    await verifyTasks(db, orgId);
    let [row] = await db.select().from(tasks).where(eq(tasks.id, t.id));
    expect(row!.status).toBe('mismatch');
    expect((row!.outcome as Record<string, any>).observed).toMatchObject({ minutes: 15, cents: 600, claim: 'obs' });
    expect((row!.outcome as Record<string, any>).qualified.state).toBe('not-eligible');
    await commit('shifts', SHIFTS.map((s) => ({ ...s, clock_in: s.name === 'Diana' ? '17:00' : s.start, clock_out: s.end })));
    await verifyTasks(db, orgId);
    [row] = await db.select().from(tasks).where(eq(tasks.id, t.id));
    expect(row!.status).toBe('verified');
    expect((row!.outcome as Record<string, any>).observed).toMatchObject({ minutes: 30, cents: 1200 });
  });
});

/* Review finding 1 (founder, 2026-12-03): floor managers keep names on the schedule only; nobody below GM, and
 * no accountant, gets a person's pay; an accountant gets no names. A one-person staffing change is stored with
 * the person's name and rate, so every path that hands the task over shapes it (server/tasks.ts tasksFor). */
describe('an approved one-person staffing change, by role', () => {
  const accountant = () => ({ orgId, userId: 'u1', role: 'accountant' as const, rooms: null });
  const PAY = /"rate":\s*24|"rateCents":\s*2400|"cents":\s*(1200|600)|\$24|\$12\.00|\$6\.00|rate on the schedule/;
  const NAMES = /\b(Diana|Ana|Ben|Carlos)\b/i;
  const text = (v: unknown) => JSON.stringify(v);
  /** Every reply that carries the task for one viewer. */
  const handed = async (v: { orgId: string; userId: string; role: 'owner' | 'admin' | 'gm' | 'floor' | 'accountant'; rooms: string[] | null }, id: string) => ({
    list: (await listTasks(db, orgId, v.rooms, v.role)).filter((t) => t.id === id),
    staffing: await loadStaffing(db, v, { roomId: 'oakland', date: TUE }, { now: NOW }),
    today: await loadToday(db, v, 'oakland', NOW),
  });

  it('a floor manager gets it with the name and without pay; an accountant without the name too; a GM as stored', async () => {
    const t = await approve();
    expect(text(t)).toMatch(PAY);
    expect((t.evidence as Record<string, any>).change.shift).toMatchObject({ name: 'Diana', rate: 24 });
    expect((t.evidence as Record<string, any>).estimate).toMatchObject({ rateCents: 2400, rateFrom: 'shift', rateLabel: 'Diana’s rate on the schedule' });

    // As stored for the roles that see people.
    const full = await handed(owner(), t.id);
    // Changed on purpose (B4.1f): a list read for a role also hands each task its owner by name and its date; none here.
    expect(full.list[0]).toEqual({ ...t, owner: null, due: null });
    expect((full.staffing as Record<string, any>).dinner.task).toEqual(t);

    // The floor manager: the schedule name stays, every pay field goes, on every path.
    const f = await handed(floor(), t.id);
    expect(f.list).toHaveLength(1);
    expect(f.list[0]!.title).toBe('Start Diana at 5 pm, not 4:30 pm');
    expect((f.list[0]!.evidence as Record<string, any>).change.shift).toEqual({ key: 'server-diana-1630', role: 'Server', name: 'Diana', start: 990, end: 1320 });
    expect((f.list[0]!.evidence as Record<string, any>).estimate).toBeNull();
    expect((f.staffing as Record<string, any>).dinner).toMatchObject({ state: 'decided', title: 'Start Diana at 5 pm, not 4:30 pm' });
    expect(text(f)).not.toMatch(PAY);
    // Asking for the change that is already approved does not hand it back: the role is refused first.
    await expect(approve(floor())).rejects.toMatchObject({ status: 403, message: expect.stringMatching(/floor manager/) });
    // Ticking it off answers with the same reduced row.
    const ticked = await updateTask(db, floor(), t.id, 'done');
    expect(ticked.status).toBe('done');
    expect(text(ticked)).not.toMatch(PAY);

    // The accountant: said by the job, with no name in the title, steps, evidence or id, and no pay.
    const a = await handed(accountant(), t.id);
    expect(a.list).toHaveLength(1);
    expect(a.list[0]).toMatchObject({ id: t.id, title: 'Start the server at 5 pm, not 4:30 pm', approvalId: 'shift:2026-11-24:dinner:start:server-1630:1700' });
    expect(a.list[0]!.steps).toContain('The server start, Tue, Nov 24: change “4:30 pm” to “5 pm”');
    expect((a.list[0]!.evidence as Record<string, any>).change.shift).toEqual({ key: 'server-1630', role: 'Server', name: null, start: 990, end: 1320 });
    expect((a.staffing as Record<string, any>).dinner).toMatchObject({ state: 'decided', title: 'Start the server at 5 pm, not 4:30 pm' });
    expect(text(a)).not.toMatch(NAMES);
    expect(text(a)).not.toMatch(PAY);
    const reopened = await updateTask(db, accountant(), t.id, 'reopen');
    expect(text(reopened)).not.toMatch(NAMES);
    expect(text(reopened)).not.toMatch(PAY);

    // Clock-ins come in: the stored outcome holds the person's rate, the dollars at it and who else was on.
    await updateTask(db, owner(), t.id, 'done');
    await commit('shifts', SHIFTS.map((x) => ({ ...x, clock_in: x.name === 'Diana' ? '17:00' : x.name === 'Ben' ? '15:45' : x.start, clock_out: x.end })));
    await verifyTasks(db, orgId);
    const [row] = await db.select().from(tasks).where(eq(tasks.id, t.id));
    expect((row!.outcome as Record<string, any>).observed).toMatchObject({ rateCents: 2400, cents: 1200, shift: { name: 'Diana', rate: 24 }, offsetsBy: [{ who: 'Ben', early: 15 }] });
    const f2 = await handed(floor(), t.id);
    expect((f2.list[0]!.outcome as Record<string, any>).observed).toMatchObject({ minutes: 30, rateCents: null, cents: null, netCents: null, shift: { name: 'Diana' } });
    expect((f2.staffing as Record<string, any>).dinner.outcome.observed).toMatchObject({ minutes: 30, rateCents: null, cents: null });
    expect(text(f2)).not.toMatch(PAY);
    const a2 = await handed(accountant(), t.id);
    expect(a2.list).toHaveLength(1);
    expect((a2.list[0]!.outcome as Record<string, any>).observed.offsetsBy).toEqual([{ who: 'Another server', early: 15, late: 0 }]);
    expect(text(a2)).not.toMatch(NAMES);
    expect(text(a2)).not.toMatch(PAY);
    expect(text(await handed(owner(), t.id))).toMatch(PAY);

    // A change with no evidence kept cannot be said without the name: the accountant is not handed it, and cannot act on it.
    await db.update(tasks).set({ evidence: null }).where(eq(tasks.id, t.id));
    expect((await listTasks(db, orgId, null, 'accountant')).some((x) => x.id === t.id)).toBe(false);
    await expect(updateTask(db, accountant(), t.id, 'reopen')).rejects.toThrow(/no such task/);
    expect(text(await loadToday(db, accountant(), 'oakland', NOW))).not.toMatch(NAMES);
    expect((await listTasks(db, orgId, ['oakland'], 'floor')).some((x) => x.id === t.id)).toBe(true);
  }, 120_000);

  // Review finding 3 (2026-12-04): the call writes the name with a capital where it opens a line ("Diana start, …")
  // whatever the schedule typed, and the name was matched only as stored, so "diana" reached the accountant.
  it.each([['lower case', (n: string) => n.toLowerCase()], ['mixed case', (n: string) => n.charAt(0).toLowerCase() + n.charAt(1).toUpperCase() + n.slice(2)]] as const)('a schedule name typed in %s is said by the job for the accountant, in every spelling', async (_label, spell) => {
    const typed = SHIFTS.map((x) => ({ ...x, name: spell(x.name) }));
    const who = spell('Diana');
    await commit('shifts', typed);
    const t = await approve();
    expect(t.title).toBe(`Start ${who} at 5 pm, not 4:30 pm`);
    // The stored steps say the name with its first letter raised: a second spelling of the same person.
    expect(text(t.steps)).toContain(`${who.charAt(0).toUpperCase()}${who.slice(1)} start, Tue, Nov 24`);
    await updateTask(db, owner(), t.id, 'done');
    await commit('shifts', typed.map((x) => ({ ...x, clock_in: x.name === who ? '17:00' : x.start, clock_out: x.end })));
    await verifyTasks(db, orgId);
    const [row] = await db.select().from(tasks).where(eq(tasks.id, t.id));
    expect(row!.note).toBe(`${who} clocked in at 5 pm: 30 minutes later than the original 4:30 pm, as planned.`);

    const a = await handed(accountant(), t.id);
    expect(a.list).toHaveLength(1);
    expect(a.list[0]).toMatchObject({ title: 'Start the server at 5 pm, not 4:30 pm', approvalId: 'shift:2026-11-24:dinner:start:server-1630:1700', note: 'The server clocked in at 5 pm: 30 minutes later than the original 4:30 pm, as planned.' });
    expect(a.list[0]!.steps).toContain('The server start, Tue, Nov 24: change “4:30 pm” to “5 pm”');
    expect(text(a)).not.toMatch(NAMES);
    expect(text(a)).not.toMatch(PAY);
    // The floor manager keeps the schedule name as it was typed.
    expect((await listTasks(db, orgId, ['oakland'], 'floor')).find((x) => x.id === t.id)!.title).toBe(t.title);

    // A spelling nothing rewords (someone wrote it in capitals in the note) is not handed over at all.
    const { shapeTask, peopleOf } = await import('../lib/data/people.js');
    const { loadDataset } = await import('../server/dataset');
    const people = peopleOf((await loadDataset(db, orgId))!.ds.rooms.oakland) as string[];
    expect(people).toContain(who);
    const shape = shapeTask as (task: unknown, o: { pay: boolean; schedule: boolean; people: string[] }) => { note?: string } | null;
    expect(shape(row, { pay: false, schedule: false, people })).toMatchObject({ note: a.list[0]!.note });
    expect(shape({ ...row!, note: 'DIANA asked to keep her 4:30 pm start.' }, { pay: false, schedule: false, people })).toBeNull();
    expect(shape({ ...row!, note: 'Covered by BEN.' }, { pay: false, schedule: false, people })).toBeNull();
    expect(shape({ ...row!, note: 'DIANA asked to keep her 4:30 pm start.' }, { pay: false, schedule: true, people })).toMatchObject({ note: 'DIANA asked to keep her 4:30 pm start.' });
  }, 120_000);

  // Review finding 1 (2026-12-04): verifyTasks raises "Clock-ins match: Start Diana at 5 pm…" / "Diana clocked in at…"
  // from the stored task, once for the room, and the bell and the mail handed it to the accountant as stored.
  it('the clock-in note is said by role in the bell, the unread count, the read marks and the mail', async () => {
    const { memberships, notificationReads, notifications, outbox } = await import('../server/db/schema');
    const { listNotifications, markRead, notify } = await import('../server/notify');
    const { saveAction } = await import('../server/actions');
    await db.insert(users).values({ id: 'u4', name: 'Books', email: 'books@example.com' });
    await db.insert(memberships).values([{ orgId, userId: 'u2', role: 'gm', rooms: ['oakland'] }, { orgId, userId: 'u3', role: 'floor', rooms: ['oakland'] }, { orgId, userId: 'u4', role: 'accountant', rooms: null }]);
    const reader = (userId: string, role: 'owner' | 'gm' | 'floor' | 'accountant') => ({ orgId, userId, role, rooms: role === 'owner' || role === 'accountant' ? null : ['oakland'] });
    const books = reader('u4', 'accountant'), fay = reader('u3', 'floor');
    const taskNotes = async (v: ReturnType<typeof reader>) => (await listNotifications(db, v)).items.filter((n) => n.kind.startsWith('task.'));
    const mailTo = async (userId: string) => (await db.select().from(outbox).where(eq(outbox.toUserId, userId))).filter((m) => m.kind.startsWith('task.'));

    // A 15-minute-late start, then the full 30: one note that it does not match yet, one that it does.
    const t = await approve();
    // Email on for the room, one per note, at any hour (saved after the approval: the call is sized by the room's limits).
    await saveAction(db, owner(), { roomId: 'oakland', key: 'fences', value: { version: 1, f: { minDinner: 3, minAny: 2, cutBy: '9:00 pm', lockHours: 24, maxPrice: 8, priceGap: 6, maxPar: 20 }, al: { push: true, sms: false, email: true, onePerService: false, quiet: false } } });
    await updateTask(db, owner(), t.id, 'done');
    await commit('shifts', SHIFTS.map((x) => ({ ...x, clock_in: x.name === 'Diana' ? '16:45' : x.start, clock_out: x.end })));
    await verifyTasks(db, orgId);
    await commit('shifts', SHIFTS.map((x) => ({ ...x, clock_in: x.name === 'Diana' ? '17:00' : x.start, clock_out: x.end })));
    await verifyTasks(db, orgId);
    const stored = await db.select().from(notifications).where(and(eq(notifications.orgId, orgId), eq(notifications.roomId, 'oakland')));
    const about = stored.filter((n) => n.kind.startsWith('task.'));
    expect(about.map((n) => [n.kind, n.title, n.body]).sort()).toEqual([
      ['task.mismatch', 'Clock-ins don’t match yet: Start Diana at 5 pm, not 4:30 pm', 'Diana clocked in at 4:45 pm: 15 minutes later than the original 4:30 pm, against 30 planned.'],
      ['task.verified', 'Clock-ins match: Start Diana at 5 pm, not 4:30 pm', 'Diana clocked in at 5 pm: 30 minutes later than the original 4:30 pm, as planned.'],
    ]);

    // Owner and GM: as stored. The floor manager keeps the schedule name; there is no pay in it for anyone.
    const words = (list: { kind: string; title: string; body: string }[]) => list.map((n) => [n.kind, n.title, n.body]).sort();
    for (const v of [reader('u1', 'owner'), reader('u2', 'gm'), fay]) expect(words(await taskNotes(v)), v.role).toEqual(words(about));
    expect(text(await listNotifications(db, fay))).not.toMatch(PAY);

    // The accountant: the same two notes, said by the job, with their ids, kinds, links and times as stored.
    const mine = await taskNotes(books);
    expect(words(mine)).toEqual([
      ['task.mismatch', 'Clock-ins don’t match yet: Start the server at 5 pm, not 4:30 pm', 'The server clocked in at 4:45 pm: 15 minutes later than the original 4:30 pm, against 30 planned.'],
      ['task.verified', 'Clock-ins match: Start the server at 5 pm, not 4:30 pm', 'The server clocked in at 5 pm: 30 minutes later than the original 4:30 pm, as planned.'],
    ]);
    expect(mine.map((n) => n.id).sort()).toEqual(about.map((n) => n.id).sort());
    const bell = await listNotifications(db, books);
    expect(text(bell)).not.toMatch(NAMES);
    expect(text(bell)).not.toMatch(PAY);
    expect(bell.unread).toBe(bell.items.length);
    // The stored rows are untouched: this is a read.
    expect(await db.select().from(notifications).where(and(eq(notifications.orgId, orgId), eq(notifications.roomId, 'oakland')))).toEqual(stored);

    // The mail: one per note per person, in the words that person's role is given.
    for (const id of ['u1', 'u2', 'u3']) expect((await mailTo(id)).map((m) => m.subject).sort(), id).toEqual(['Coversight: Clock-ins don’t match yet: Start Diana at 5 pm, not 4:30 pm', 'Coversight: Clock-ins match: Start Diana at 5 pm, not 4:30 pm']);
    const sent = await mailTo('u4');
    expect(sent.map((m) => m.subject).sort()).toEqual(['Coversight: Clock-ins don’t match yet: Start the server at 5 pm, not 4:30 pm', 'Coversight: Clock-ins match: Start the server at 5 pm, not 4:30 pm']);
    expect(sent.every((m) => m.toAddress === 'books@example.com' && /^The server clocked in at /.test(m.body))).toBe(true);
    expect(text(sent)).not.toMatch(NAMES);
    expect(text(await db.select().from(outbox).where(eq(outbox.orgId, orgId)))).not.toMatch(PAY);

    // A note that cannot be said without the name (no evidence kept to say whose shift it was) is not in the
    // accountant's bell, not in its unread count and not markable by it; nobody else loses it.
    await db.update(tasks).set({ evidence: null }).where(eq(tasks.id, t.id));
    const without = await listNotifications(db, books);
    expect(without.items.some((n) => n.kind.startsWith('task.'))).toBe(false);
    expect(without.items).toHaveLength(bell.items.length - 2);
    expect(without.unread).toBe(bell.unread - 2);
    expect(text(without)).not.toMatch(NAMES);
    expect(await markRead(db, books, about.map((n) => n.id))).toBe(0);
    expect(await markRead(db, books, 'all')).toBe(without.unread);
    expect((await listNotifications(db, books)).unread).toBe(0);
    const marks = (await db.select().from(notificationReads).where(eq(notificationReads.userId, 'u4'))).map((r) => r.notificationId);
    expect(marks.some((id) => about.some((n) => n.id === id))).toBe(false);
    expect(words(await taskNotes(fay))).toEqual(words(about));
    expect(await markRead(db, fay, about.map((n) => n.id))).toBe(2);
    // Said again once it can be: the marks and the count follow what is shown.
    await db.update(tasks).set({ evidence: t.evidence }).where(eq(tasks.id, t.id));
    const back = await listNotifications(db, books);
    expect(back.unread).toBe(2);
    expect(back.items.filter((n) => !n.read).map((n) => n.id).sort()).toEqual(about.map((n) => n.id).sort());
    expect(await markRead(db, books, [about[0]!.id])).toBe(1);
    expect((await listNotifications(db, books)).unread).toBe(1);

    // Mailed while it cannot be said: nothing goes to the accountant, and the others get it as stored.
    await db.update(tasks).set({ evidence: null }).where(eq(tasks.id, t.id));
    await db.delete(notifications).where(eq(notifications.id, about[0]!.id));
    const again = await notify(db, { orgId, roomId: 'oakland', kind: about[0]!.kind, severity: 'warn', link: '/today/', dedupe: about[0]!.dedupe!, title: about[0]!.title, body: about[0]!.body });
    expect(again).toBeTruthy();
    expect((await db.select().from(outbox).where(eq(outbox.notificationId, again!.id))).map((m) => m.toUserId).sort()).toEqual(['u1', 'u2', 'u3']);

    // A staffing note that shows a money figure is pay: not for a role below GM, in the bell or by mail.
    await db.update(tasks).set({ evidence: t.evidence }).where(eq(tasks.id, t.id));
    await db.delete(notifications).where(eq(notifications.id, again!.id));
    const paid = await notify(db, { orgId, roomId: 'oakland', kind: about[0]!.kind, severity: 'warn', link: '/today/', dedupe: about[0]!.dedupe!, title: about[0]!.title, body: 'Diana clocked in at 4:45 pm: $6.00 of her $24.00/hr not worked.' });
    expect((await db.select().from(outbox).where(eq(outbox.notificationId, paid!.id))).map((m) => m.toUserId).sort()).toEqual(['u1', 'u2']);
    for (const v of [fay, books]) {
      const got = await listNotifications(db, v);
      expect(got.items.some((n) => n.id === paid!.id), v.role).toBe(false);
      expect(text(got), v.role).not.toMatch(PAY);
    }
    expect((await listNotifications(db, reader('u2', 'gm'))).items.find((n) => n.id === paid!.id)!.body).toBe('Diana clocked in at 4:45 pm: $6.00 of her $24.00/hr not worked.');
  }, 120_000);

  it('a send-home task names nobody and carries no pay, for any role', async () => {
    const { stepsFor } = await import('../lib/data/writebacks.js');
    await db.insert(tasks).values({ orgId, roomId: 'oakland', approvalId: 'cut:2026-11-24:20:00', title: 'Tue 2026-11-24: one fewer server from 8 pm to close', system: '7shifts', steps: stepsFor('7shifts', [['Tue 8 pm to close', '4 servers', '3 servers']]), expect: { type: 'manual' }, createdBy: 'u1' });
    const stored = await listTasks(db, orgId);
    for (const role of ['floor', 'accountant'] as const) expect(await listTasks(db, orgId, null, role), role).toEqual(stored.map((x) => ({ ...x, owner: null, due: null }))); // owner and due: B4.1f, as above
  });
});
