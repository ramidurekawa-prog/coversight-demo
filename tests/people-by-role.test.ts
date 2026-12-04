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
import { MIN_GROUP, reducePeople, teamGroups } from '../lib/data/people.js';
import { SEED } from '../lib/data/seed.js';
import { readToastExports } from '../lib/data/toast.js';
import { can } from '../lib/auth/roles.js';
import { activity } from '../server/activity';
import { loadActions, saveAction } from '../server/actions';
import { agentStatus, ask, runAgents } from '../server/agents/service';
import { loadMise } from '../server/ai/mise';
import { loadSous, runSous } from '../server/ai/sous';
import type { Db } from '../server/db/client';
import { memberships, users } from '../server/db/schema';
import { loadForecast } from '../server/forecast';
import { loadLive } from '../server/live';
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
import { listTasks } from '../server/tasks';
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

  beforeAll(async () => {
    state = {} as Record<Role, Any>;
    all = {} as Record<Role, Record<string, unknown>>;
    for (const role of ['owner', 'admin', 'regional', 'gm', 'floor', 'accountant'] as Role[]) {
      all[role] = await replies(viewer(role));
      state[role] = all[role].state;
    }
  }, 600_000);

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
    const found = Object.entries(all.accountant).flatMap(([k, r]) => leaks(r, { schedule: false }).map((l) => `${k} ${l}`));
    expect(found).toEqual([]);
  });

  it('a floor manager gets names on schedule rows only, never next to sales, voids, comps or a ranking', () => {
    const found = Object.entries(all.floor).flatMap(([k, r]) => leaks(r, { schedule: true }).map((l) => `${k} ${l}`));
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
