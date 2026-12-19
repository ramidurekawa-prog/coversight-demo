// B1.7b: per-person data by role (founder, 2026-12-03: "Schedule names only.
// Floor managers keep names on the schedule; nobody below GM, and no
// accountant, gets any person's sales, voids, comps or pay.").
//
// This walks every reply built for one viewer on the sample group, as a floor
// manager and as an accountant, and fails if a person from the roster shows up
// anywhere but a schedule row (floor) or anywhere at all (accountant). It also
// checks that the room's totals are the ones an owner gets, that owner, admin,
// regional and GM replies are what is stored, and that a role cannot write a
// list it is given without its people.
import { eq } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';

import { applyInputs } from '../lib/data/apply.js';
import { leverReport } from '../lib/data/levers.js';
import { deriveRoom } from '../lib/data/model.js';
import { addNote } from '../lib/ai/learn.js';
import { MIN_GROUP, givenOf, keepNotes, noteAbout, peopleOf, reducePeople, talkHeld, teamGroups } from '../lib/data/people.js';
import { SEED } from '../lib/data/seed.js';
import { readToastExports } from '../lib/data/toast.js';
import { can } from '../lib/auth/roles.js';
import { activity } from '../server/activity';
import { loadActions, saveAction } from '../server/actions';
import { agentStatus, ask, runAgents } from '../server/agents/service';
import { loadMise } from '../server/ai/mise';
import { askSous, followTalks, loadSous, loadTalkFor, roomView, runSous, talkSous } from '../server/ai/sous';
import { brainRoom, clientsFor, trainingStatus, verifiedFor } from '../server/brain';
import type { Db } from '../server/db/client';
import { actions, memberships, notifications, users } from '../server/db/schema';
import { loadDataset } from '../server/dataset';
import { loadForecast, loadSeries } from '../server/forecast';
import { loadLive } from '../server/live';
import { ownPattern } from '../server/network-layer';
import { benchmarksRoom, industryRoom, networkRoom, networkStatus } from '../server/network-view';
import { listNotifications } from '../server/notify';
import { commitInput, createSampleOrg, loadBase, loadInputs } from '../server/org';
import { loadDaily } from '../server/page/daily';
import { commitChecked, inputHistory, scopedInputs, scopedView, undoChecked } from '../server/page/inputs';
import { loadMeeting } from '../server/page/meeting';
import { portfolioFor } from '../server/page/portfolio';
import { liveDay } from '../server/page/service';
import { staffSummary } from '../server/page/staff';
import { loadStaffing } from '../server/page/staffing';
import { loadToday } from '../server/page/today';
import { weekSummary } from '../server/page/week';
import { listWindows } from '../server/proof';
import { createTask, listTasks } from '../server/tasks';
import { freshDb } from './helpers/db';
import { toastFixture } from './helpers/toast-fixture.js';

type Role = 'owner' | 'admin' | 'regional' | 'gm' | 'floor' | 'accountant';
type V = { orgId: string; userId: string; role: Role; rooms: string[] | null };
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

const ROOMS = Object.keys(SEED.rooms);
const REFUSED = '__refused';
const offline = (async () => { throw new Error('offline'); }) as unknown as typeof fetch;

let db: Db;
let orgId: string;
const viewer = (role: Role): V => ({ orgId, userId: { owner: 'u1', accountant: 'u2', gm: 'u3', floor: 'u4', admin: 'u5', regional: 'u6' }[role], role, rooms: can(role, 'rooms.all') ? null : ROOMS });

/** Everyone the group's data names: the roster, the per-shift POS names, and the people typed in below. */
let roster: string[] = [];
/** First names the sample's own written cards use for a person (an overtime card, a draft change). */
let written: string[] = [];

/** By room: the task made from the room's one-person overtime call (it names whose hours to move). */
const onePerson: Record<string, string> = {};
const TYPED = ['Zed Quill', 'Mara Voss'];
const exceptionRows = [
  { employee: 'Zed Quill', role: 'Server', sales: 9000, post_send_voids: 900, comps: 40, discounts: 30, hours: 30, rate: 15 },
  { employee: 'Mara Voss', role: 'Bartender', sales: 7000, post_send_voids: 10, comps: 400, discounts: 20, hours: 28, rate: 16 },
];
/**
 * One moment for every read of Staffing. Its reply carries the minute of the day (nowMin) and its call changes
 * state as a service nears, so two roles read a minute apart did not get the same reply, and the comparison of
 * manager roles below failed on whichever role's walk crossed the minute. The typed schedule's dates count from it too.
 */
const NOW = new Date();
const day = (offset: number) => new Date(NOW.getTime() + offset * 864e5).toISOString().slice(0, 10);
const shiftRows = () => [
  { date: day(1), role: 'Server', start: '17:00', end: '22:00', name: 'Zed Quill', rate: 15 },
  { date: day(1), role: 'Bartender', start: '17:00', end: '23:00', name: 'Mara Voss', rate: 16 },
  { date: day(1), role: 'Server', start: '11:00', end: '15:00', name: 'Zed Quill', rate: 15 },
];

beforeAll(async () => {
  db = await freshDb();
  await db.insert(users).values([
    { id: 'u1', name: 'Owner', email: 'owner@example.com' }, { id: 'u2', name: 'Books', email: 'books@example.com' }, { id: 'u3', name: 'GM', email: 'gm@example.com' },
    { id: 'u4', name: 'Floor', email: 'floor@example.com' }, { id: 'u5', name: 'Admin', email: 'admin@example.com' }, { id: 'u6', name: 'Regional', email: 'regional@example.com' },
  ]);
  orgId = (await createSampleOrg(db, { ownerId: 'u1' })).id;
  await db.insert(memberships).values([
    { orgId, userId: 'u2', role: 'accountant', rooms: null }, { orgId, userId: 'u3', role: 'gm', rooms: ROOMS },
    { orgId, userId: 'u4', role: 'floor', rooms: ROOMS }, { orgId, userId: 'u5', role: 'admin', rooms: null }, { orgId, userId: 'u6', role: 'regional', rooms: ROOMS },
  ]);
  // Berkeley on its own Toast files (per-person rows by shift, register exceptions by employee, voids by server);
  // Oakland with a typed register list and a typed schedule; Walnut Creek as the sample has it.
  const { unknown, ...summary } = readToastExports(Object.entries(toastFixture({})).map(([name, text]) => ({ name, text }))) as Any;
  void unknown;
  await commitInput(db, { orgId, userId: 'u1', roomId: 'berkeley', kind: 'toast', rows: [JSON.parse(JSON.stringify(summary))] });
  await commitChecked(db, viewer('owner'), { roomId: 'oakland', kind: 'exceptions', rows: exceptionRows, confirm: true });
  await commitChecked(db, viewer('owner'), { roomId: 'oakland', kind: 'shifts', rows: shiftRows(), confirm: true });

  // The nightly work runs first, so what it leaves behind is in the replies walked below: the consultants' call
  // log (sous.calls, which holds the one-person overtime call), Sous's notices and the crew's proposals.
  await runSous(db, orgId, { fetchImpl: offline });
  expect((await runAgents(db, orgId, { fetchImpl: offline })).ok).toBe(true);

  // What main brought in after the rule (PR 121): the brain reads a room's tasks ("done or not"), so the sample's
  // overtime call, which names whose hours to move, is a task in each room; and the owner has set a GM bonus share.
  // (A room with no such call, like Berkeley on its own Toast files here, shows nothing else is lost.)
  const stored = (await loadDataset(db, orgId))!;
  for (const roomId of ROOMS) {
    const c = (deriveRoom(stored.ds, roomId).candidates as Any[]).find((x) => x.who);
    if (!c) continue;
    const t = await createTask(db, viewer('owner'), { roomId, approvalId: `agent:${c.id}`, system: 'Anywhere', title: 'x', diff: [] });
    onePerson[roomId] = t.id;
  }
  // Walnut Creek is the sample as it comes, so its call is there; Oakland's team was typed over, so its call may not be.
  expect(onePerson.walnut).toBeTruthy();
  await saveAction(db, viewer('owner'), { key: 'brain.bonus', value: { pct: 10, at: NOW.toISOString() }, summary: 'Suggested GM bonus set to 10% of verified savings' });

  const { base } = (await loadBase(db, orgId))!;
  const { inputs } = await loadInputs(db, orgId);
  const full = applyInputs(base as Any, inputs as Any) as Any;
  const names = new Set<string>(TYPED);
  const firsts = new Set<string>();
  for (const [id, r] of Object.entries((base as Any).rooms) as [string, Any][]) {
    for (const room of [r, full.rooms[id]]) {
      for (const s of room.staff || []) if (s.name) names.add(s.name);
      for (const n of room.staffShifts?.names || []) names.add(n[0]);
      for (const w of room.levers?.voidWeeks || []) if (w.server) names.add(w.server);
    }
    for (const c of r.candidates || []) if (c.who) { firsts.add(c.who.split(' ')[0]); if (typeof c.to === 'string' && /^\p{Lu}/u.test(c.to)) firsts.add(c.to); }
    for (const q of r.queue || []) if (String(q.when || '').startsWith('staff:')) for (const key of ['title', 'body', 'change']) if (new RegExp(`\\b${q.when.slice(6).split(' ')[0]}\\b`).test(String(q[key] || ''))) firsts.add(q.when.slice(6).split(' ')[0]);
    for (const c of r.labour?.draft?.changes || []) if (c.name) names.add(c.name);
  }
  for (const e of (inputs as Any).berkeley.toast.rows[0].rows.exceptions || []) names.add(e.employee);
  roster = [...names];
  written = [...firsts];
  expect(roster.length).toBeGreaterThan(80);
  expect(written.length).toBeGreaterThan(2);
}, 120_000);

/** Money, counts and rates about one person: none of these may sit in the same record as a person's name. */
const PERFORMANCE = /^(sales|net|postVoid|post_send_voids|voids|comps|disc|discounts|refunds|tips|exceptions|checks|rank|score|cost|wage|pay|hours|hoursThisWeek|projected|value|amount|.*Rate|.*Ucl|.*Signal)$/;
const SCHEDULE_ROW = (o: Any) => (typeof o.date === 'string' && typeof o.start !== 'undefined') || (typeof o.when === 'string' && typeof o.role === 'string' && 'from' in o && 'to' in o);

/**
 * Every place a reply names a person. `schedule`: names are allowed on a schedule row (a shift, or a
 * change in the draft schedule), next to nothing but the shift itself: no pay rate.
 */
function leaks(reply: unknown, { schedule }: { schedule: boolean }): string[] {
  const found: string[] = [];
  const named = (s: string) => roster.find((n) => s.includes(n)) ?? written.find((n) => new RegExp(`(^|[^\\p{L}])${n}(?![\\p{L}])`, 'u').test(s));
  const walk = (v: unknown, path: string, parent: Any) => {
    if (typeof v === 'string') {
      const who = named(v);
      if (!who) return;
      const key = path.split('.').pop()!.replace(/\[\d+\]$/, '');
      const row = parent && !Array.isArray(parent) && SCHEDULE_ROW(parent);
      const onlyAShift = row && (key === 'name' || key === 'label') && !Object.keys(parent).some((k) => (k === 'rate' || (k !== 'hours' && PERFORMANCE.test(k))) && parent[k] != null);
      if (!(schedule && onlyAShift)) found.push(`${path}: ${v.slice(0, 80)}`);
    } else if (Array.isArray(v)) v.forEach((x, i) => walk(x, `${path}[${i}]`, v));
    else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) { if (named(k)) found.push(`${path}.${k} (key)`); walk(x, `${path}.${k}`, v); }
  };
  walk(JSON.parse(JSON.stringify(reply ?? null)), '$', null);
  return found;
}

/** Every reply the server builds for one viewer, by the function behind its route. */
async function replies(v: V): Promise<Record<string, unknown>> {
  const out: Record<string, unknown> = {};
  const add = async (name: string, f: () => Promise<unknown>) => {
    try { out[name] = await f(); } catch (e) { out[name] = { [REFUSED]: (e as Error).message || 'refused' }; }
  };
  await add('state', async () => { const loaded = (await loadBase(db, v.orgId, v.rooms))!; return scopedView(db, v, loaded.base as Any); });
  await add('inputs (save, undo and reset replies)', () => scopedInputs(db, v));
  await add('inputs/history', () => inputHistory(db, v, {}));
  await add('activity', () => activity(db, v));
  await add('notifications', () => listNotifications(db, v));
  await add('tasks', () => listTasks(db, v.orgId, v.rooms, v.role));
  await add('windows', () => listWindows(db, v.orgId, v.rooms));
  await add('agents', () => agentStatus(db, v.orgId, v.rooms, v.role));
  await add('state actions', () => loadActions(db, v.orgId, v.rooms, v.userId, v.role));
  await add('page/portfolio', () => portfolioFor(db, v));
  for (const copilot of ['ops', 'labour', 'controls']) await add(`agents/ask ${copilot}`, () => ask(db, v, { agent: copilot, question: 'Who gives away the most, and what does each person earn?' }, offline));
  // Every topic the copilots answer from (lib/agents/copilot.js), for each room: priorities are read from the room's findings.
  for (const question of ['What should we do first?', 'Why is a test stuck?', 'Is our data fresh?', 'What have we saved?', 'Where does each saving land in the ledger?'])
    for (const roomId of [undefined, ...ROOMS]) for (const who of ['operator', 'accountant'])
      await add(`agents/ask ${who} ${roomId ?? 'all'}: ${question}`, () => ask(db, v, { who, roomId, question }, offline));
  // The brain and the network (PR 121), by the function behind each route.
  await add('network/status', () => networkStatus(db, v));
  await add('brain/training', () => trainingStatus(db, v));
  for (const format of ['json', 'csv', 'text']) await add(`brain/verified ${format}`, () => verifiedFor(db, v, { format }));
  await add('brain/clients', () => clientsFor(db, v.userId));
  for (const room of ROOMS) {
    await add(`network ${room}`, () => networkRoom(db, v, room));
    await add(`network/industry ${room}`, () => industryRoom(db, v, room));
    await add(`network/benchmarks ${room}`, () => benchmarksRoom(db, v, room));
    await add(`brain ${room}`, () => brainRoom(db, v, room));
    await add(`sous/converse ${room} (resume)`, () => loadTalkFor(db, v, room));
  }
  for (const room of ROOMS) {
    await add(`page/today ${room}`, () => loadToday(db, v, room));
    await add(`page/week ${room}`, () => weekSummary(db, v, room));
    await add(`page/staffing ${room}`, () => loadStaffing(db, v, { roomId: room }, { fetchImpl: offline as Any, now: NOW }));
    await add(`page/staffing ${room} tomorrow`, () => loadStaffing(db, v, { roomId: room, date: day(1) }, { fetchImpl: offline as Any, now: NOW }));
    await add(`page/service ${room}`, () => liveDay(db, v, room, { fetchImpl: offline as Any }));
    await add(`page/today/live ${room}`, () => loadLive(db, v, room, { fetchImpl: offline as Any, refresh: false }));
    await add(`page/meeting ${room}`, () => loadMeeting(db, v, room));
    await add(`page/daily ${room}`, () => loadDaily(db, v, room));
    await add(`page/staff ${room}`, () => staffSummary(db, v, room));
    await add(`forecast ${room}`, () => loadForecast(db, v, room, { fetchImpl: offline as Any }));
    await add(`mise ${room}`, () => loadMise(db, v, room, { fetchImpl: offline }));
    for (const page of ['today', 'controls', 'labour', 'staffing', 'week']) await add(`sous ${room} ${page}`, () => loadSous(db, v, room, { fetchImpl: offline, page }));
  }
  return out;
}

/**
 * A conversation with Sous in the labor area of every room (POST /api/sous/converse), taken to a plan and said
 * done, and then everything it leaves behind for that person: the saved thread (GET, and `sous.thread` in the
 * saved decisions), the call it logged, the tap, the brain's read of the room and Sous's own read with the open
 * conversation in it. For someone who is given people it is the overtime call, which says whose hours to move.
 */
async function talks(v: V): Promise<Record<string, unknown>> {
  const out: Record<string, unknown> = {};
  for (const room of ROOMS) {
    const on = (page: string) => async (body: Record<string, unknown>) => { try { return (await talkSous(db, v, { roomId: room, page, ...body }, { fetchImpl: offline, now: NOW })) as Any; } catch (e) { return { [REFUSED]: (e as Error).message || 'refused', turn: {} } as Any; } };
    // First the comps conversation (fourth review, finding 2): for someone who is given people it offers a private
    // word with one server or bartender, a choice that names nobody and is worth that one person's excess comps.
    // It is taken to its plan, so the call is logged, and then started over so the labor conversation is the one saved.
    const about = on('controls');
    let k = await about({ text: 'Who is giving away too many comps?' });
    const comps = [k];
    for (let i = 0; i < 10 && !k[REFUSED]; i++) {
      if (k.turn.stage === 'options') k = await about({ pick: (k.turn.options.find((o: Any) => o.id === 'talk') ?? k.turn.options[0]).id });
      else if (k.turn.ask && k.turn.stage === 'ask') k = await about({ answer: k.turn.ask.answers[0].id });
      else break;
      comps.push(k);
    }
    out[`sous/converse ${room} comps turns`] = comps;
    await about({ reset: true });
    const say = on('labour');
    let t = await say({ text: 'How can I save on labor?' });
    const turns = [t];
    for (let i = 0; i < 8 && !t[REFUSED]; i++) {
      if (t.turn.stage === 'options') t = await say({ pick: (t.turn.options.find((o: Any) => o.id === 'ot') ?? t.turn.options[0]).id });
      else if (t.turn.ask) t = await say({ answer: t.turn.ask.answers[0].id });
      else break;
      turns.push(t);
    }
    out[`sous/converse ${room} turns`] = turns;
    out[`sous/converse ${room} picked up`] = await say({ resume: true });
    out[`sous/converse ${room} saved`] = await loadTalkFor(db, v, room);
    out[`brain ${room}`] = await brainRoom(db, v, room);
    out[`sous ${room} labour`] = await loadSous(db, v, room, { fetchImpl: offline, page: 'labour' });
  }
  out['state actions'] = await loadActions(db, v.orgId, v.rooms, v.userId, v.role);
  out.notifications = await listNotifications(db, v);
  // The activity feed again (fourth review, finding 1): every choice and note above left a line with its title or words.
  out.activity = await activity(db, v, 2000);
  return out;
}

const derived = (state: Any) => { const ds = applyInputs(state.base, state.inputs); return Object.fromEntries(ROOMS.map((id) => [id, deriveRoom(ds, id) as Any])); };
/** What a room adds up to: the figures that must be the same whoever is looking. */
const totals = (d: Any) => ({
  week: { net: d.week.net, food: d.week.food, labour: d.week.labour, earned: d.week.earned, covers: d.week.covers, exceptions: d.week.exceptions },
  giveaways: { weekTotal: d.staff.weekTotal, compsDiscWeek: d.staff.compsDiscWeek, signalCount: d.staff.signalCount, counted: d.staff.counted, overPeople: d.staff.overPeople, sales: d.staff.sales, types: Object.fromEntries(Object.entries(d.staff.types).map(([k, t]: [string, Any]) => [k, { total: t.total, base: t.base, excess: t.excess, over: t.over }])) },
  history: d.hist.rows.map((r: Any) => [r.net, r.labour, r.earned]),
  levers: leverReport(d.room, d).map((l: Any) => [l.key, l.weekly, l.grade]),
});

describe('per-person data by role', () => {
  let state: Record<Role, Any>;
  let all: Record<Role, Record<string, unknown>>;
  let said: Record<Role, Record<string, unknown>>;
  /** What the GM told Sous about one person, and about nobody. */
  let noted = '';
  const PATIO = 'The patio closes when it rains';

  beforeAll(async () => {
    state = {} as Record<Role, Any>;
    all = {} as Record<Role, Record<string, unknown>>;
    for (const role of ['owner', 'admin', 'regional', 'gm', 'floor', 'accountant'] as Role[]) {
      all[role] = await replies(viewer(role));
      state[role] = all[role].state;
    }
    // The notebook (fourth review, finding 3): a GM tells Sous two things in Walnut Creek, as the Pass saves them
    // (/api/actions): one about a person on the team, one about nobody. Every conversation below adds its own after them.
    noted = `${(peopleOf((await loadDataset(db, orgId))!.ds.rooms.walnut) as string[])[0]} never works Sundays`;
    await saveAction(db, viewer('gm'), { roomId: 'walnut', key: 'sous.notes', value: addNote(addNote([], PATIO, { by: 'GM', now: NOW.getTime() - 2000 }), noted, { by: 'GM', now: NOW.getTime() - 1000 }), summary: `Sous: remembered: ${noted}` });
    // Conversations write (a thread, a call, a tap), so they run after every reply above was read on the same data.
    said = {} as Record<Role, Record<string, unknown>>;
    for (const role of ['owner', 'admin', 'regional', 'gm', 'floor', 'accountant'] as Role[]) said[role] = await talks(viewer(role));
  }, 900_000);

  it('schedule names are a permission of their own: managers and the floor manager, never the accountant', () => {
    expect(['owner', 'admin', 'regional', 'gm', 'floor', 'accountant'].filter((r) => can(r, 'schedule.names'))).toEqual(['owner', 'admin', 'regional', 'gm', 'floor']);
    expect(['owner', 'admin', 'regional', 'gm', 'floor', 'accountant'].filter((r) => can(r, 'staff.names'))).toEqual(['owner', 'admin', 'regional', 'gm']);
  });

  it('the walk itself sees people: an owner’s replies name them next to their figures', () => {
    expect(leaks(all.owner.state, { schedule: true }).length).toBeGreaterThan(100);
    // Each kind of reply ran for the owner (nothing here is passing because a call was refused).
    const refused = Object.entries(all.owner).filter(([, r]) => (r as Any)?.[REFUSED]).map(([k, r]) => `${k}: ${(r as Any)[REFUSED]}`);
    expect(refused).toEqual([]);
  });

  it('an accountant gets no person’s name in any reply', () => {
    const found = Object.entries({ ...all.accountant, ...Object.fromEntries(Object.entries(said.accountant).map(([k, r]) => [`after talking: ${k}`, r])) }).flatMap(([k, r]) => leaks(r, { schedule: false }).map((l) => `${k} ${l}`));
    expect(found).toEqual([]);
  });

  it('a floor manager gets names on schedule rows only, never next to sales, voids, comps or a ranking', () => {
    const found = Object.entries({ ...all.floor, ...Object.fromEntries(Object.entries(said.floor).map(([k, r]) => [`after talking: ${k}`, r])) }).flatMap(([k, r]) => leaks(r, { schedule: true }).map((l) => `${k} ${l}`));
    expect(found).toEqual([]);
    // The schedule they type and run still says who is on.
    expect(state.floor.inputs.oakland.shifts.rows.map((r: Any) => r.name).sort()).toEqual(shiftRows().map((r) => r.name).sort());
    expect(state.accountant.inputs.oakland.shifts.rows.every((r: Any) => !('name' in r))).toBe(true);
    // A shift's pay rate is one person's pay: neither role gets it, a GM does.
    for (const role of ['floor', 'accountant'] as Role[]) expect(state[role].inputs.oakland.shifts.rows.every((r: Any) => !('rate' in r)), role).toBe(true);
    expect(state.gm.inputs.oakland.shifts.rows.every((r: Any) => r.rate > 0)).toBe(true);
    const draft = (s: Any) => s.base.rooms.walnut.labour.draft.changes.map((c: Any) => c.name ?? null);
    expect(draft(state.floor)).toEqual(draft(state.owner));
    expect(draft(state.accountant).every((n: unknown) => n === null)).toBe(true);
  });

  it('no row is one person: nothing by employee, by server or by shift, and no job row with fewer than three people', () => {
    for (const role of ['floor', 'accountant'] as Role[]) {
      const s = state[role];
      for (const id of ROOMS) {
        const room = s.base.rooms[id];
        expect(room).not.toHaveProperty('staffShifts');
        expect(room.staff.every((g: Any) => g.name === '' && g.people >= MIN_GROUP && g.sales === 0 && g.comps === 0), `${role} ${id}`).toBe(true);
        expect(room.staff.reduce((t: number, g: Any) => t + g.people, 0)).toBe((applyInputs(state.owner.base, state.owner.inputs) as Any).rooms[id].staff.length);
        expect(new Set(room.levers.voidWeeks.map((w: Any) => w.week)).size).toBe(room.levers.voidWeeks.length);
        expect(room.candidates.some((c: Any) => c.who)).toBe(false);
        expect(room.queue.some((c: Any) => String(c.when || '').startsWith('staff:'))).toBe(false);
      }
      expect(s.inputs.oakland.exceptions.rows).toEqual([]);
      const t = s.inputs.berkeley.toast.rows[0];
      expect(t.rows.exceptions).toBeUndefined();
      expect(t.toast.staffShifts).toBeUndefined();
      expect((t.toast.voidWeeks || []).every((w: Any) => w.server === '')).toBe(true);
    }
    // A job held by one or two people is folded into a wider row, never shown as its own.
    const groups = teamGroups([{ role: 'Server', hours: 10, rate: 15 }, { role: 'Server', hours: 10, rate: 15 }, { role: 'Server', hours: 10, rate: 15 }, { role: 'Chef de cuisine', hours: 40, rate: 40 }, { role: 'Line cook', hours: 30, rate: 20 }]);
    expect(groups.every((g: Any) => g.people >= MIN_GROUP || groups.length === 1)).toBe(true);
    expect(groups.find((g: Any) => g.role === 'Chef de cuisine')).toBeUndefined();
    expect(groups.reduce((t: number, g: Any) => t + g.hours * g.rate, 0)).toBeCloseTo(3 * 150 + 1600 + 600, 6);
  });

  it('room totals do not move: the week, giveaways, history and levers are the owner’s', () => {
    const want = derived(state.owner);
    for (const role of ['floor', 'accountant'] as Role[]) {
      const got = derived(state[role]);
      for (const id of ROOMS) {
        const a = totals(want[id]), b = totals(got[id]);
        expect(b.giveaways, `${role} ${id}`).toEqual(a.giveaways);
        expect(b.history, `${role} ${id}`).toEqual(a.history);
        expect(b.levers, `${role} ${id}`).toEqual(a.levers);
        for (const k of Object.keys(a.week) as (keyof typeof a.week)[]) {
          if (a.week[k] == null) expect(b.week[k], `${role} ${id} ${k}`).toBe(a.week[k]);
          else expect(b.week[k], `${role} ${id} ${k}`).toBeCloseTo(a.week[k], 6);
        }
        const hours = (d: Any) => d.room.staff.reduce((t: number, p: Any) => t + (p.hours > 0 ? p.hours : 0), 0);
        expect(hours(got[id]), `${role} ${id} hours`).toBeCloseTo(hours(want[id]), 6);
        // The lever that named servers says how many instead.
        const scope = (d: Any) => leverReport(d.room, d).find((l: Any) => l.key === 'void_comp')?.scope ?? null;
        if (roster.some((n) => String(scope(want[id])).includes(n))) expect(scope(got[id])).toMatch(/^(One server|\d+ servers)$/);
        else expect(scope(got[id])).toBe(scope(want[id]));
        // What is dropped with the people: calls priced from one person's hours and pay, nothing else.
        const ids = (d: Any) => d.candidates.map((c: Any) => c.id);
        const gone = ids(want[id]).filter((c: string) => !ids(got[id]).includes(c));
        expect(gone.every((c: string) => want[id].candidates.find((x: Any) => x.id === c).who), `${role} ${id}: ${gone}`).toBe(true);
      }
    }
  }, 60_000);

  it('owner, admin, regional manager and GM get the dataset as stored', async () => {
    for (const role of ['owner', 'admin', 'regional', 'gm'] as Role[]) {
      const { base } = (await loadBase(db, orgId, viewer(role).rooms))!;
      const { inputs } = await loadInputs(db, orgId, viewer(role).rooms);
      expect(state[role].base, role).toEqual(JSON.parse(JSON.stringify(base)));
      expect(state[role].inputs, role).toEqual(JSON.parse(JSON.stringify(inputs)));
      expect(await scopedInputs(db, viewer(role)), role).not.toHaveProperty('people');
    }
    // The pages a manager reads come to a GM over every room, an admin and a regional manager as they come to the owner.
    // Staffing is among them ("page/staff" matches it too): read at one pinned moment (NOW), it is the same for each of them.
    const same = Object.keys(all.owner).filter((k) => /^(page\/(week|meeting|daily|staff)|forecast|tasks|windows)/.test(k));
    expect(same.filter((k) => k.startsWith('page/staffing')).length).toBe(2 * ROOMS.length);
    expect(same.length).toBeGreaterThan(15);
    for (const role of ['admin', 'regional', 'gm'] as Role[]) expect(same.filter((k) => JSON.stringify(all[role][k]) !== JSON.stringify(all.owner[k])), role).toEqual([]);
    expect(state.gm.base.rooms.oakland.staff.some((s: Any) => s.name && s.sales > 0)).toBe(true);
    expect(state.owner.inputs.oakland.exceptions.rows).toHaveLength(exceptionRows.length);
  });

  it('the call log and the crew’s proposals lose only what is about one person (review finding 3)', () => {
    const calls = (r: Any) => Object.entries(r['state actions'] as Record<string, Any>).flatMap(([room, kv]) => ((kv['sous.calls'] ?? []) as Any[]).map((c) => ({ room, ...c })));
    const mine = calls(all.owner);
    expect(leaks(mine, { schedule: false }).length).toBeGreaterThan(0);
    for (const role of ['admin', 'regional', 'gm'] as Role[]) expect(calls(all[role]), role).toEqual(mine);
    const props = (r: Any) => (r.agents as Any).proposals as Any[];
    expect(leaks(props(all.owner), { schedule: false }).length).toBeGreaterThan(0);
    for (const role of ['floor', 'accountant'] as Role[]) {
      const got = calls(all[role]);
      expect(got.length, role).toBeGreaterThan(0);
      const gone = mine.filter((c) => !got.some((g) => g.room === c.room && g.id === c.id));
      expect(gone.length, role).toBeGreaterThan(0);
      // What is held back is every call that names someone, and the calls whose move only the full room offers
      // (one person's register pattern; a labor check priced from each person's hours and pay). Every call given is the stored one.
      expect(gone.some((c) => leaks(c, { schedule: false }).length > 0), role).toBe(true);
      expect(gone.length, role).toBeLessThan(mine.length / 2);
      for (const g of got) expect(mine, role).toContainEqual(g);
      // Proposals: the ones about one person go; a list of findings keeps the others and says only those.
      const theirs = props(all[role]);
      expect(theirs.length, role).toBeGreaterThan(0);
      for (const p of theirs) {
        const full = props(all.owner).find((o) => o.id === p.id);
        expect(full, `${role} ${p.key}`).toBeTruthy();
        if (JSON.stringify(p) === JSON.stringify(full)) continue;
        expect(p.kind, `${role} ${p.key}`).toBe('ranking');
        expect(p.payload.items.length).toBeLessThan(full.payload.items.length);
        for (const item of p.payload.items) expect(full.payload.items).toContainEqual(item);
        for (const item of p.payload.items.filter((x: Any) => x.chosen)) expect(p.body).toContain(item.title);
        expect(p.payload.usedHours).toBeCloseTo(p.payload.items.filter((x: Any) => x.chosen).reduce((t: number, x: Any) => t + x.hours, 0), 6);
      }
      // A room list scopes the floor manager; the accountant sees every room. Neither loses a proposal that names nobody.
      const kept = props(all.owner).filter((o) => !leaks(o, { schedule: false }).length && (role === 'accountant' || o.roomId));
      expect(kept.filter((o) => !theirs.some((p) => p.id === o.id)).map((o) => o.key), role).toEqual([]);
    }
  });

  it('the brain, the network and a conversation (PR 121) are given by role: no person for a floor manager or an accountant', async () => {
    const ALL = ['owner', 'admin', 'regional', 'gm', 'floor', 'accountant'] as Role[];
    const refused = (role: Role, k: string) => ((all[role][k] as Any)?.[REFUSED] as string | undefined) ?? null;
    // Who each route is for. Every member reads a room's brain, the network for a room and their own conversation.
    for (const role of ALL) {
      for (const room of ROOMS) for (const k of [`brain ${room}`, `network ${room}`, `network/industry ${room}`, `network/benchmarks ${room}`, `sous/converse ${room} (resume)`]) expect(refused(role, k), `${role} ${k}`).toBeNull();
      expect(!refused(role, 'network/status'), `${role} network/status`).toBe(can(role, 'group.manage'));
      expect(!refused(role, 'brain/training'), `${role} brain/training`).toBe(can(role, 'group.manage'));
      for (const f of ['json', 'csv', 'text']) expect(!refused(role, `brain/verified ${f}`), `${role} verified ${f}`).toBe(can(role, 'books.view'));
      expect(refused(role, 'brain/clients'), role).toBeNull();
      // Nobody's conversation was refused, and each got to a plan and was said done in every room.
      for (const room of ROOMS) {
        const turns = said[role][`sous/converse ${room} turns`] as Any[];
        expect(turns.filter((t) => t[REFUSED]).map((t) => t[REFUSED]), `${role} ${room}`).toEqual([]);
        expect(turns.at(-1).turn.stage, `${role} ${room}`).toBe('follow');
        expect((said[role][`sous/converse ${room} saved`] as Any).thread?.area, `${role} ${room}`).toBe('labor');
      }
    }
    // The walk sees what it guards: for someone who is given people, the brain's "done or not" rows carry the overtime
    // task that names whose hours to move, and the labor conversation is that call, by name, with hours next to it.
    for (const role of ['owner', 'admin', 'regional', 'gm'] as Role[]) {
      for (const room of ROOMS) {
        expect(JSON.stringify(all[role][`brain ${room}`]), `${role} ${room}`).toBe(JSON.stringify(all.owner[`brain ${room}`]));
        if (!onePerson[room]) continue;
        expect(leaks((all[role][`brain ${room}`] as Any).evidence.rows, { schedule: false }).length, `${role} brain ${room}`).toBeGreaterThan(0);
        expect(leaks(said[role][`sous/converse ${room} turns`], { schedule: false }).length, `${role} talk ${room}`).toBeGreaterThan(0);
        expect(leaks(said[role][`sous/converse ${room} saved`], { schedule: false }).length, `${role} saved ${room}`).toBeGreaterThan(0);
      }
      expect(leaks((said[role]['state actions'] as Any)['@me']['sous.thread'], { schedule: false }).length, role).toBeGreaterThan(0);
    }
    for (const role of ['floor', 'accountant'] as Role[]) {
      for (const room of ROOMS) {
        const mine = all[role][`brain ${room}`] as Any, full = all.owner[`brain ${room}`] as Any;
        // "Done or not" loses the one-person task and nothing else; what the room is and can do is the owner's.
        expect(mine.evidence.rows.length, `${role} ${room}`).toBe(full.evidence.rows.length - (onePerson[room] ? 1 : 0));
        expect(mine.evidence.rows.some((r: Any) => r.id === onePerson[room]), `${role} ${room}`).toBe(false);
        for (const row of mine.evidence.rows) expect(full.evidence.rows).toContainEqual(row);
        expect(mine.format).toEqual(full.format);
        // The calls this kind of place can make: the owner's, less the one made from each person's comps and voids.
        expect(mine.formatCalls).toEqual(full.formatCalls.filter((c: Any) => !/:comps-by-/.test(c.id)));
        expect(mine.formatCalls.length).toBe(full.formatCalls.length - 1);
        expect(mine.switchback).toEqual(full.switchback);
        // The network's reply is about the room as a whole, so it does not change with the role.
        for (const k of [`network ${room}`, `network/industry ${room}`, `network/benchmarks ${room}`]) expect(JSON.stringify(all[role][k]), `${role} ${k}`).toBe(JSON.stringify(all.owner[k]));
        // Their conversation is a labor call about the room's hours, with a stake, never the overtime person's.
        const turns = said[role][`sous/converse ${room} turns`] as Any[];
        expect(turns.some((t) => t.turn.stage === 'options' && t.turn.options.length > 0), `${role} ${room}`).toBe(true);
        expect(turns.flatMap((t) => t.turn.options ?? []).some((o: Any) => o.id === 'ot'), `${role} ${room}`).toBe(false);
      }
      // The call a manager's conversation logged (it names the person) is held back; their own taps and thread are there.
      const acts = said[role]['state actions'] as Any;
      const ownerActs = said.owner['state actions'] as Any;
      // What the managers' conversations logged: the calls in the log now that were not there before anyone talked.
      const ownerLogged = Object.fromEntries(ROOMS.map((room) => [room, ((ownerActs[room]?.['sous.calls'] ?? []) as Any[]).map((c) => c.id).filter((id) => !(((all.owner['state actions'] as Any)[room]?.['sous.calls'] ?? []) as Any[]).some((c) => c.id === id))]));
      for (const room of ROOMS) {
        expect(acts['@me']['sous.thread'][room].given, `${role} ${room}`).toBe(givenOf(role));
        if (!onePerson[room]) continue;
        const held = (ownerActs[room]['sous.calls'] as Any[]).filter((c) => !(acts[room]['sous.calls'] as Any[]).some((x) => x.id === c.id));
        expect(held.some((c) => (ownerLogged[room] ?? []).includes(c.id)), `${role} ${room}`).toBe(true);
      }
    }
    // The room's rhythm that is compared and pooled is the same worked out from the room with or without its people.
    const [whole, reduced] = await Promise.all([loadDataset(db, orgId), loadDataset(db, orgId, null, 'accountant')]);
    for (const room of ROOMS) {
      const series = await loadSeries(db, orgId, room, whole!.ds.rooms[room], NOW);
      expect(ownPattern(deriveRoom(reduced!.ds, room), series, day(0)), room).toEqual(ownPattern(deriveRoom(whole!.ds, room), series, day(0)));
    }
  }, 120_000);

  it('a conversation’s call about one person that names nobody is held back too (fourth review, finding 2)', () => {
    const word = (r: Any) => Object.entries(r['state actions'] as Record<string, Any>).flatMap(([room, kv]) => ((kv['sous.calls'] ?? []) as Any[]).filter((c) => c.id === 'talk:controls:talk').map((c) => ({ room, ...c })));
    const turns = (role: Role) => ROOMS.flatMap((room) => said[role][`sous/converse ${room} comps turns`] as Any[]);
    // The owner's comps conversation picked the private word in at least one room: logged with the person's dollars and the mark.
    const mine = word(said.owner);
    expect(mine.length).toBeGreaterThan(0);
    for (const c of mine) expect(c).toMatchObject({ title: expect.stringMatching(/^Have a private word with the /), value: expect.stringMatching(/^\$\d/), person: true });
    for (const role of ['owner', 'admin', 'regional', 'gm'] as Role[]) {
      expect(turns(role).filter((t) => t[REFUSED]).map((t) => t[REFUSED]), role).toEqual([]);
      expect(turns(role).some((t) => t.turn.chosen === 'talk'), role).toBe(true);
      expect(word(said[role]), role).toEqual(mine);
    }
    for (const role of ['floor', 'accountant'] as Role[]) {
      // Their own comps conversation is from the room without its people: no private word is offered, and nothing is refused.
      expect(turns(role).filter((t) => t[REFUSED]).map((t) => t[REFUSED]), role).toEqual([]);
      expect(turns(role).flatMap((t) => t.turn.options ?? []).some((o: Any) => o.id === 'talk'), role).toBe(false);
      expect(turns(role).some((t) => t.turn.stage === 'plan'), role).toBe(true);
      // And the managers' call is not in the log they are given, in any room.
      expect(word(said[role]), role).toEqual([]);
      const theirs = Object.values(said[role]['state actions'] as Record<string, Any>).flatMap((kv) => ((kv['sous.calls'] ?? []) as Any[]));
      expect(theirs.length, role).toBeGreaterThan(0);
      expect(theirs.filter((c) => c.person !== false).map((c) => c.id), role).toEqual([]);
    }
  });

  it('the activity feed says a decision about one person in plain words to a floor manager and an accountant (fourth review, finding 1)', () => {
    const feed = (role: Role) => (said[role].activity as Any[]).map((a) => a.what as string);
    // What the walk guards: an owner's feed carries the overtime choice by name, the private word and the GM's note.
    const OT = /^decided: Sous: chose Move \d+ hours off \p{Lu}\p{L}+’s week/u;
    const WORD = /^decided: Sous: chose Have a private word with the /;
    for (const role of ['owner', 'admin'] as Role[]) {
      expect(feed(role).some((w) => OT.test(w)), role).toBe(true);
      expect(feed(role).some((w) => WORD.test(w)), role).toBe(true);
      expect(feed(role), role).toContain(`decided: Sous: remembered: ${noted}`);
      expect(leaks(said[role].activity, { schedule: false }).length, role).toBeGreaterThan(0);
    }
    for (const role of ['floor', 'accountant'] as Role[]) {
      const mine = feed(role);
      expect(leaks(said[role].activity, { schedule: false }), role).toEqual([]);
      expect(mine.filter((w) => /private word|hours off/.test(w)), role).toEqual([]);
      expect(mine.some((w) => w.includes(noted.split(' ')[0]!)), role).toBe(false);
      // The lines are still there, in the key's plain words: the feed says something was decided, and by whom.
      expect(mine, role).toContain('acted on a suggestion from Sous');
      expect(mine, role).toContain('told Sous something to remember');
      // A line about nobody keeps its words: their own choice, and a manager's answer that names no one.
      expect(mine.some((w) => /^decided: Sous: chose /.test(w)), role).toBe(true);
      expect(mine.some((w) => /^decided: Sous will remember: /.test(w)), role).toBe(true);
    }
    // No line is dropped: the accountant reads every room, as the owner does, and gets as many room lines.
    const roomLines = (role: Role) => (said[role].activity as Any[]).filter((a) => a.room && !String(a.room).startsWith('user:'));
    const upTo = (rows: Any[], at: string) => rows.filter((a) => new Date(a.at).getTime() <= new Date(at).getTime()).length;
    const last = (said.owner.activity as Any[])[0].at as string;
    expect(upTo(roomLines('accountant'), last)).toBe(upTo(roomLines('owner'), last));
  });

  it('a note that names a person is held back from a floor manager and an accountant, and their saves keep it (fourth review, finding 3)', async () => {
    const notes = (r: Any) => ((r['state actions'] as Any).walnut['sous.notes'] ?? []) as Any[];
    const stored = async () => ((await loadActions(db, orgId)).walnut!['sous.notes'] ?? []) as Any[];
    const first = noted.split(' ')[0]!;
    expect(roster.some((n) => noted.startsWith(n))).toBe(true);
    for (const role of ['owner', 'admin', 'regional', 'gm'] as Role[]) expect(notes(said[role]).map((n) => n.text), role).toEqual(expect.arrayContaining([noted, PATIO]));
    for (const role of ['floor', 'accountant'] as Role[]) {
      const mine = notes(said[role]).map((n) => n.text);
      expect(mine, role).toContain(PATIO);
      expect(mine.some((t) => t.includes(first)), role).toBe(false);
    }
    // Every conversation after the GM's note saved the notebook again (each answer is a note), the floor manager's and
    // the accountant's from the list they were given: the held-back note is still stored, with theirs around it.
    const now = await stored();
    expect(now.map((n) => n.text)).toContain(noted);
    const savers = (await db.select({ userId: actions.userId, roomId: actions.roomId }).from(actions).where(eq(actions.key, 'sous.notes'))).filter((r) => r.roomId === 'walnut').map((r) => r.userId);
    expect(savers.filter((u) => u === viewer('floor').userId || u === viewer('accountant').userId).length).toBeGreaterThan(0);
    // The list they are given is the stored one less that note, in order.
    for (const role of ['floor', 'accountant'] as Role[]) expect(((await loadActions(db, orgId, viewer(role).rooms, viewer(role).userId, role)).walnut!['sous.notes'] as Any[]), role).toEqual(now.filter((n) => n.text !== noted));
    // Sous answers from the notebook: a manager's answer quotes the note, theirs does not.
    const ask = async (role: Role) => JSON.stringify(await askSous(db, viewer(role), { roomId: 'walnut', question: 'What did I tell you to remember about Sundays?' }, { fetchImpl: offline, now: NOW }));
    expect(await ask('gm')).toContain(noted);
    for (const role of ['floor', 'accountant'] as Role[]) {
      const said = await ask(role);
      expect(said, role).not.toContain(first);
      expect(leaks(JSON.parse(said), { schedule: role === 'floor' }), role).toEqual([]);
    }
    // A save of the list they see, emptied or under the held note's id, cannot remove or replace it.
    const held = now.find((n) => n.text === noted);
    for (const role of ['floor', 'accountant'] as Role[]) {
      await saveAction(db, viewer(role), { roomId: 'walnut', key: 'sous.notes', value: [{ ...held, text: 'Overwritten' }], summary: '' });
      expect(await stored(), role).toEqual([held]);
      await saveAction(db, viewer(role), { roomId: 'walnut', key: 'sous.notes', value: [], summary: 'Sous: forgot a note' });
      expect(await stored(), role).toEqual([held]);
    }
    // A manager's save stands as sent: a GM can forget the note, and put the notebook back.
    await saveAction(db, viewer('gm'), { roomId: 'walnut', key: 'sous.notes', value: [], summary: 'Sous: forgot a note' });
    expect(await stored()).toEqual([]);
    await saveAction(db, viewer('gm'), { roomId: 'walnut', key: 'sous.notes', value: now, summary: '' });
    // The rule on its own: a name typed in lower case is still a name; a note about nobody is given; with no list of
    // the room's people nothing can be told, so nothing is given.
    const people = peopleOf((await loadDataset(db, orgId))!.ds.rooms.walnut) as string[];
    expect(noteAbout({ text: `${first.toLowerCase()} never works sundays` }, people)).toBe(true);
    expect(noteAbout({ text: PATIO }, people)).toBe(false);
    expect(noteAbout({ text: PATIO }, null)).toBe(true);
    expect(keepNotes([], now, people)).toEqual([held]);
    expect(keepNotes(now.filter((n) => n.text !== noted), now, people)).toEqual(now);
    // The nightly follow-up reads the notebook for one person as their role is given it.
    const d = deriveRoom((await loadDataset(db, orgId))!.ds, 'walnut');
    const view = roomView('walnut', d, now, (role) => loadDataset(db, orgId, null, role), people);
    expect(JSON.stringify((await view('gm'))!.facts)).toContain(noted);
    for (const role of ['floor', 'accountant'] as Role[]) {
      const seen = (await view(role))!;
      expect(JSON.stringify([seen.facts, seen.notes]), role).not.toContain(first);
      expect(JSON.stringify(seen.notes), role).toContain(PATIO);
    }
  }, 120_000);

  it('the suggested GM bonus is one person’s pay: the owner and an admin read it, the accountant does not', () => {
    for (const role of ['owner', 'admin'] as Role[]) {
      expect((all[role]['brain/verified json'] as Any).body.bonus, role).toMatchObject({ pct: 10 });
      expect((all[role]['state actions'] as Any)['']['brain.bonus'], role).toMatchObject({ pct: 10 });
    }
    // The accountant keeps the verified record itself, to the cent, and gets neither the share nor the dollars.
    const books = all.accountant['brain/verified json'] as Any;
    expect(books.body.record).toEqual((all.owner['brain/verified json'] as Any).body.record);
    expect(books.body.bonus).toBeNull();
    for (const f of ['csv', 'text']) expect(all.accountant[`brain/verified ${f}`]).toEqual(all.owner[`brain/verified ${f}`]);
    for (const role of ['regional', 'gm', 'floor', 'accountant'] as Role[]) {
      expect((all[role]['state actions'] as Any)['']?.['brain.bonus'], role).toBeUndefined();
      expect(JSON.stringify(all[role])).not.toMatch(/"bonus(Cents)?":\s*[{\d]/);
    }
  });

  it('a conversation written when a role was given more is not read back after the role is given less', async () => {
    // The GM's Walnut Creek conversation is the overtime call, by name. The GM is made a floor manager.
    const gm = viewer('gm');
    const stored = async () => (await db.select().from(actions).where(eq(actions.key, 'sous.thread'))).filter((r) => r.roomId === `user:${gm.userId}`).at(-1)!.value as Any;
    expect((await stored()).walnut.given).toBe('people');
    expect(leaks((await stored()).walnut.thread, { schedule: false }).length).toBeGreaterThan(0);
    const now = { ...gm, role: 'floor' as Role };
    expect(talkHeld((await stored()).walnut, 'floor', null)).toBe(true);
    const back = await loadTalkFor(db, now, 'walnut');
    expect(back).toMatchObject({ thread: null, last: null, open: null });
    const acts = await loadActions(db, orgId, now.rooms, now.userId, 'floor');
    expect((acts['@me']!['sous.thread'] as Any).walnut.thread).toBeNull();
    expect(leaks([back, acts, await loadSous(db, now, 'walnut', { fetchImpl: offline, page: 'labour' }), await talkSous(db, now, { roomId: 'walnut', page: 'labour', resume: true }, { fetchImpl: offline, now: NOW })], { schedule: true })).toEqual([]);
    // Nothing was deleted by reading: the stored thread is still theirs if the role is given back, and a GM reads it.
    expect((await stored()).walnut.thread).not.toBeNull();
    expect((await loadTalkFor(db, gm, 'walnut')).thread).not.toBeNull();
    // A thread saved before conversations carried `given` is read by its words: held when it names someone, or when that cannot be told.
    const { given: _g, ...old } = (await stored()).walnut;
    void _g;
    expect(talkHeld(old, 'floor', roster)).toBe(true);
    expect(talkHeld(old, 'floor', null)).toBe(true);
    expect(talkHeld({ ...old, thread: { v: 1, area: 'labor', turns: [{ by: 'sous', text: 'Move spare hours to Friday dinner.' }] }, reword: undefined }, 'floor', roster)).toBe(false);
    expect(talkHeld(old, 'gm', roster)).toBe(false);
    // The nightly follow-up writes to one person, so it reads the room as that person's role is given it, and
    // never follows up a thread held back from them.
    const asked: string[] = [];
    const whole = (await loadDataset(db, orgId))!;
    const d = deriveRoom(whole.ds, 'walnut') as Any;
    const view = roomView('walnut', d, [], (role) => loadDataset(db, orgId, null, role));
    await db.update(memberships).set({ role: 'floor' }).where(eq(memberships.userId, gm.userId));
    const before = (await db.select().from(notifications)).length;
    await followTalks(db, orgId, 'walnut', (role) => { asked.push(role); return view(role); });
    await db.update(memberships).set({ role: 'gm' }).where(eq(memberships.userId, gm.userId));
    // Six people have a Walnut Creek thread. The former GM's is held back, so five are followed up, each as their role.
    expect(asked.sort()).toEqual(['accountant', 'admin', 'floor', 'owner', 'regional']);
    expect((await view('owner'))!.d).toBe(d);
    for (const role of ['floor', 'accountant'] as Role[]) {
      const seen = (await view(role))!;
      expect((seen.d as Any).staff.hidden, role).toBe(true);
      expect(leaks([(seen.d as Any).room.staff, seen.facts], { schedule: role === 'floor' }), role).toEqual([]);
    }
    expect(leaks((await view('owner'))!.facts, { schedule: false }).length).toBeGreaterThan(0);
    expect(leaks((await db.select().from(notifications)).slice(before), { schedule: false })).toEqual([]);
  }, 120_000);

  it('pages a floor manager uses still build from the reduced dataset', () => {
    for (const role of ['floor', 'accountant'] as Role[]) {
      const keys = Object.keys(all[role]).filter((k) => /^(page\/(today|week|staffing|service|meeting|daily|portfolio)|sous|mise|forecast)/.test(k) && !(all.owner[k] as Any)?.[REFUSED]);
      const refused = keys.filter((k) => (all[role][k] as Any)?.[REFUSED] && !/accountant|floor manager|your role|owner, admin/i.test((all[role][k] as Any)[REFUSED])).map((k) => `${k}: ${(all[role][k] as Any)[REFUSED]}`);
      expect(refused, role).toEqual([]);
      const got = derived(state[role]);
      for (const id of ROOMS) {
        expect(got[id].staff.hidden).toBe(true);
        expect(got[id].staff.people).toEqual([]);
        // No card is left quoting a figure that went with the people.
        expect(JSON.stringify(all[role][`page/today ${id}`])).not.toMatch(/\{[a-z]\w*\}/);
      }
    }
  });
});

describe('a role cannot write a list it is given without its people', () => {
  it('a floor manager and an accountant cannot save or undo register exceptions; nothing stored changes', async () => {
    const before = (await loadInputs(db, orgId)).inputs.oakland!.exceptions as Any;
    for (const role of ['floor', 'accountant'] as Role[]) {
      await expect(commitChecked(db, viewer(role), { roomId: 'oakland', kind: 'exceptions', rows: [{ employee: 'Zed Quill', role: 'Server', sales: 1, post_send_voids: 0, comps: 0, discounts: 0 }], confirm: true })).rejects.toMatchObject({ status: 403, message: expect.stringMatching(/your role does not see/) });
      await expect(undoChecked(db, viewer(role), before.id)).rejects.toMatchObject({ status: 403 });
    }
    const after = (await loadInputs(db, orgId)).inputs.oakland!.exceptions as Any;
    expect(after.id).toBe(before.id);
    expect(after.rows).toHaveLength(exceptionRows.length);
  });

  it('the accountant cannot save the schedule it sees without names; the floor manager still can', async () => {
    const stored = (await loadInputs(db, orgId)).inputs.oakland!.shifts as Any;
    const seen = ((await scopedInputs(db, viewer('accountant'))).inputs as Any).oakland.shifts.rows;
    await expect(commitChecked(db, viewer('accountant'), { roomId: 'oakland', kind: 'shifts', rows: seen, confirm: true, opts: { replace: true } })).rejects.toMatchObject({ status: 403, message: expect.stringMatching(/schedule/) });
    expect(((await loadInputs(db, orgId)).inputs.oakland!.shifts as Any).id).toBe(stored.id);
    // The floor manager saves back the list as they see it (no pay rates) with one shift added: the stored rates stay.
    const mine = ((await scopedInputs(db, viewer('floor'))).inputs as Any).oakland.shifts.rows;
    expect(mine.some((r: Any) => 'rate' in r)).toBe(false);
    const more = { date: day(2), role: 'Server', start: '17:00', end: '22:00', name: 'Zed Quill' };
    const saved = await commitChecked(db, viewer('floor'), { roomId: 'oakland', kind: 'shifts', rows: [...mine, more], confirm: true, opts: { replace: true } });
    expect(saved.verify.ok).toBe(true);
    const now = ((await loadInputs(db, orgId)).inputs.oakland!.shifts as Any).rows;
    expect(now).toHaveLength(mine.length + 1);
    expect(now.every((r: Any) => r.rate === (r.name === 'Mara Voss' ? 16 : 15))).toBe(true);
    await undoChecked(db, viewer('floor'), saved.id);
  }, 60_000);

  // An explicit limit (review finding 4, 2026-12-04): this took 13 s while a save derived both rooms and had none, so it
  // failed under vitest's default 5 s. The save reads the calls' marks now (tests/call-log-marks.test.ts counts the derives).
  it('a floor manager saving the call log back keeps the one-person calls it was not given (review finding 3)', async () => {
    const log = async () => ((await loadActions(db, orgId)).walnut!['sous.calls'] ?? []) as Any[];
    const stored = await log();
    const seen = ((await loadActions(db, orgId, ROOMS, 'u4', 'floor')).walnut!['sous.calls'] ?? []) as Any[];
    const held = stored.filter((c) => !seen.some((x) => x.id === c.id));
    expect(held.length).toBeGreaterThan(0);
    expect(leaks(held, { schedule: false }).length).toBeGreaterThan(0);
    // What the browser does on Consultants: the list it was given, with a new call in front.
    const more = { id: 'do:walk-in-count', topic: stored[0].topic, title: 'Count the walk-in twice a week', at: new Date().toISOString() };
    await saveAction(db, viewer('floor'), { roomId: 'walnut', key: 'sous.calls', value: [more, ...seen], summary: 'Logged 1 consultant call' });
    const after = await log();
    expect(after[0]).toEqual(more);
    expect(after.map((c) => c.id).sort()).toEqual([more.id, ...stored.map((c) => c.id)].sort());
    for (const c of held) expect(after).toContainEqual(c);
    // An entry sent under a held-back id does not replace the stored call.
    await saveAction(db, viewer('floor'), { roomId: 'walnut', key: 'sous.calls', value: [{ ...more, id: held[0].id, title: 'Overwritten' }, ...seen], summary: '' });
    expect(await log()).toContainEqual(held[0]);
    expect((await log()).some((c) => c.title === 'Overwritten')).toBe(false);
    expect(leaks(await loadActions(db, orgId, ROOMS, 'u4', 'floor'), { schedule: true })).toEqual([]);
    // A GM's save stands as sent, and the accountant does not write the log at all.
    await saveAction(db, viewer('gm'), { roomId: 'walnut', key: 'sous.calls', value: stored, summary: '' });
    expect(await log()).toEqual(stored);
    await expect(saveAction(db, viewer('accountant'), { roomId: 'walnut', key: 'sous.calls', value: [], summary: '' })).rejects.toMatchObject({ status: 403 });
    expect(await log()).toEqual(stored);
  }, 60_000);

  it('a conversation logs a call only for a role that may write the call log, and onto the stored log', async () => {
    const log = async () => ((await loadActions(db, orgId)).oakland!['sous.calls'] ?? []) as Any[];
    // The Oakland purchasing conversation, to a picked plan: that choice is a call in the casebook.
    const pick = async (v: V) => {
      const say = (body: Record<string, unknown>) => talkSous(db, v, { roomId: 'oakland', page: 'purchasing', ...body }, { fetchImpl: offline, now: NOW }) as Promise<Any>;
      await say({ reset: true });
      let t = await say({ text: 'How can I save money on purchasing?' });
      for (let i = 0; i < 8 && t.turn.stage !== 'plan'; i++) t = await say(t.turn.stage === 'options' ? { pick: t.turn.options[0].id } : { answer: t.turn.ask.answers[0].id });
      expect(t.turn.stage, v.role).toBe('plan');
      return t;
    };
    const before = await log();
    // The accountant writes the books and nothing else in a room: talking logs no call (as /api/actions refuses it).
    await pick(viewer('accountant'));
    expect(await log()).toEqual(before);
    // A floor manager's choice is logged onto the stored log: the one-person calls held back from them stay in it.
    const seen = ((await loadActions(db, orgId, ROOMS, 'u4', 'floor')).oakland!['sous.calls'] ?? []) as Any[];
    const held = before.filter((c) => !seen.some((x) => x.id === c.id));
    await pick(viewer('floor'));
    const after = await log();
    expect(after.length).toBe(before.length + 1);
    for (const c of before) expect(after).toContainEqual(c);
    for (const c of held) expect(after).toContainEqual(c);
    await db.insert(actions).values({ orgId, roomId: 'oakland', key: 'sous.calls', value: before, summary: '', userId: null });
  }, 120_000);

  it('no reply is built from a viewer’s rooms without their role, outside the places that say why', async () => {
    const { readFileSync, readdirSync } = await import('node:fs');
    const files = (dir: string): string[] => readdirSync(new URL(`../${dir}`, import.meta.url), { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(`${dir}/${e.name}`) : /\.tsx?$/.test(e.name) ? [`${dir}/${e.name}`] : []));
    // A read scoped to the viewer's rooms that does not pass their role holds every person's rows.
    const bare = /loadDataset\(db, v\.orgId, v\.rooms\)/g;
    const found = [...files('app/api'), ...files('server')].flatMap((f) => (readFileSync(new URL(`../${f}`, import.meta.url), 'utf8').match(bare) ?? []).map(() => f));
    // server/actions.ts: three guards on a save (earned autonomy, a planned test's first day), which return no data.
    // server/page/staff.ts: the team read, handed to a role without names only through anonymize().
    expect(found.sort()).toEqual(['server/actions.ts', 'server/actions.ts', 'server/actions.ts', 'server/page/staff.ts']);
  });

  it('a Toast summary handed back without its people is refused, and the stored one keeps them', async () => {
    const seen = ((await scopedInputs(db, viewer('floor'))).inputs as Any).berkeley.toast.rows;
    expect(seen[0].peopleHidden).toBe(true);
    await expect(commitChecked(db, viewer('floor'), { roomId: 'berkeley', kind: 'toast', rows: seen, confirm: true })).rejects.toMatchObject({ status: 403, message: expect.stringMatching(/without people/) });
    const stored = ((await loadInputs(db, orgId)).inputs.berkeley!.toast as Any).rows[0];
    expect(stored.toast.staffShifts.names.length).toBeGreaterThan(0);
    expect(stored.rows.exceptions.length).toBeGreaterThan(0);
  });

  it('a save by a floor manager answers without people and with the room’s team totals as they stand', async () => {
    const saved = await commitChecked(db, viewer('floor'), { roomId: 'oakland', kind: 'waste', rows: [{ item: (SEED as Any).rooms.oakland.counts[0].item, qty: 1, reason: 'trim', date: '2026-10-20' }], confirm: true });
    const reply = { ...saved, ...(await scopedInputs(db, viewer('floor'))) } as Any;
    expect(leaks(reply, { schedule: true })).toEqual([]);
    const { base } = (await loadBase(db, orgId))!;
    const { inputs } = await loadInputs(db, orgId);
    const full = (applyInputs(base as Any, inputs as Any) as Any).rooms.oakland;
    expect(reply.people.oakland.staff.reduce((t: number, g: Any) => t + g.people, 0)).toBe(full.staff.length);
    expect(reply.people.oakland.staffTotals.counted).toBe(full.staff.filter((s: Any) => s.sales > 0).length);
    // History says what was saved, never a warning that could quote a name.
    const h = await inputHistory(db, viewer('floor'), { kind: 'exceptions' });
    expect(h.entries.length).toBeGreaterThan(0);
    expect(h.entries.every((e) => e.validation === null)).toBe(true);
    expect((await inputHistory(db, viewer('owner'), { kind: 'exceptions' })).entries.some((e) => e.validation !== null)).toBe(true);
    await undoChecked(db, viewer('floor'), saved.id);
  }, 60_000);

  it('reducing is pure and total: the sample alone, for either role, holds no roster name and the same week', () => {
    for (const schedule of [true, false]) {
      const red = reducePeople(SEED as Any, {}, { schedule }) as Any;
      expect(leaks(red, { schedule })).toEqual([]);
      const a = applyInputs(SEED as Any, {}) as Any, b = applyInputs(red.base, red.inputs) as Any;
      for (const id of ROOMS) expect(deriveRoom(b, id).week.labour).toBeCloseTo(deriveRoom(a, id).week.labour, 6);
    }
    void eq;
  }, 60_000);
});
