// Writes across rooms, route by route (B1.3b2). docs/release/routes.json lists every route method;
// tests/route-matrix.test.ts holds the reads to it. This file holds the writes:
//   1. every method that is not a GET is either in CASES below (it writes to a room: sent for a room the person
//      is not given, by the real route handler) or in NOT_ROOM with the reason it cannot reach a room's data.
//      A new writing route in routes.json that is in neither fails the first test;
//   2. a GM, a floor manager and a regional manager given only room A are refused when they write to room B of
//      their own group, for the stated reason, and not one row of the group changes;
//   3. a person of another group is refused when their request names this group (the tab's group header, or an id
//      of this group's), and whatever they send without naming it changes nothing here;
//   4. the same request from the group's owner goes through, so each refusal was about the room and not the body.
import { readFileSync } from 'node:fs';

import { and, eq, sql } from 'drizzle-orm';
import { beforeAll, describe, expect, it, vi } from 'vitest';

import { ACTION_KEYS } from '../server/actions';
import { getAuth, resetAuth } from '../server/auth';
import { setDb, type Db } from '../server/db/client';
import { agentProposals, inputs, linkedSources, meetingActions, meetingSessions, memberships, notifications, rooms, tasks, testWindows } from '../server/db/schema';
import { commitChecked } from '../server/page/inputs';
import { viewerFor } from '../server/session';
import { can, ROLES } from '../lib/auth/roles.js';
import { GROUP_HEADER } from '../lib/client/backend.js';
import { LEVER_METRIC } from '../lib/data/readers.js';
import { freshDb } from './helpers/db';

// Two routes hand work to Next's `after()` (run once the reply has gone: the save's outbox event). There is no
// request scope in a test, and that work must not land in the middle of a row count, so it is kept and not run.
vi.mock('next/server', () => ({ after: () => undefined }));

type Entry = { route: string; method: string; auth: string; roles: 'any' | string[] | null; scope: string; roomParam?: string };
const MATRIX = (JSON.parse(readFileSync('docs/release/routes.json', 'utf8')) as { routes: Entry[] }).routes;
const keyOf = (e: Entry) => `${e.method} ${e.route}`;
const WRITES = MATRIX.filter((e) => e.method !== 'GET');

/** What the seeds hold: room A (theirs), room B (not theirs) and one row of each kind in room B. */
type Seeds = { A: string; B: string; task: string; window: string; link: string; proposal: string; meeting: string; action: string; input: string; note: string };
/** The roles that are given a list of rooms (every role that does not see all of them), read from the one role table: a new one is sent through every case. */
type Who = string;
const LIMITED: Who[] = (ROLES as string[]).filter((r) => !can(r, 'rooms.all'));
type Send = { body?: unknown; query?: string; id?: string };
type Case = {
  /** `METHOD route`, as routes.json lists it. */
  key: string;
  /** What is tried, in a few words: several per route when it has several operations. */
  name: string;
  send: (s: Seeds) => Send;
  /** The refusal's status. 403 unless the service says it as a bad request. */
  status?: number;
  /** The sentence the refusal carries: the room rule's, unless said otherwise. Null when the write is dropped without a refusal. */
  says?: RegExp | null;
  /** Where a role is refused sooner by its role rule (still 403, still nothing stored). */
  saysFor?: Partial<Record<Who, RegExp>>;
  /** The owner's same request: 'ok' (goes through and stores), 'ok-nothing' (goes through; the route stores nothing), or why it is not sent. */
  owner: 'ok' | 'ok-nothing' | { skip: string };
  /** Sent by id: another group's person gets "no such …" for it. Otherwise the request names a room, which their own group also has. */
  byId?: boolean;
};

const ROOM = /not one of yours/;
const ACTION_ROOM_KEYS = Object.entries(ACTION_KEYS).filter(([, s]) => (s as { scope: string }).scope === 'room').map(([k]) => k);
const LEVER = Object.keys(LEVER_METRIC)[0]!;
const SHEET = 'https://docs.google.com/spreadsheets/d/1AbCdEfGhIjKlMnOpQrStUvWxYz0123456789/edit';

const CASES: Case[] = [
  // Every saved key that belongs to a room: the room rule is one line for all of them, so each is sent.
  ...ACTION_ROOM_KEYS.map((k): Case => ({
    key: 'POST /api/actions', name: `saved key ${k}`, send: (s) => ({ body: { roomId: s.B, key: k, value: null } }),
    // A key with a role rule refuses a role it is not for before the room is looked at.
    says: /not one of yours|Only an owner|can’t change this/,
    owner: { skip: 'one key is sent by the owner below; each key has its own value' },
  })),
  { key: 'POST /api/actions', name: 'a whole save, value and all', send: (s) => ({ body: { roomId: s.B, key: 'service', value: 'yes' } }), owner: 'ok' },
  { key: 'POST /api/agents/proposals/[id]', name: 'reject a proposal', send: (s) => ({ id: s.proposal, body: { decision: 'reject', note: 'no' } }), owner: 'ok', byId: true },
  { key: 'POST /api/agents/proposals/[id]', name: 'accept a proposal', send: (s) => ({ id: s.proposal, body: { decision: 'accept' } }), owner: { skip: 'the proposal is rejected by the owner above' }, byId: true },
  { key: 'POST /api/bills', name: 'add an invoice photo', send: (s) => ({ body: { op: 'add', roomId: s.B, pages: [{ name: 'a.jpg', type: 'image/jpeg', data: 'YSBwaG90byBvZiBhbiBpbnZvaWNl' }] } }), owner: 'ok' },
  { key: 'POST /api/bills', name: 'save an invoice', send: (s) => ({ body: { op: 'save', roomId: s.B, attempt: 'route-writes-1', draft: { vendor: 'Bay Fish', invoice: '1', date: '2026-10-21', lines: [{ item: 'Dover sole', unit: 'lb', qty: 2, price: 9 }], total: 18 } } }), owner: 'ok' },
  { key: 'POST /api/bills', name: 'remove an invoice', send: (s) => ({ body: { op: 'remove', roomId: s.B, key: 'bayfish|1' } }), owner: 'ok' },
  { key: 'POST /api/bills', name: 'make its email address', send: (s) => ({ body: { op: 'address', roomId: s.B } }), owner: { skip: 'needs the inbound mail settings; tests/bill-mail.test.ts' } },
  { key: 'POST /api/inputs', name: 'save rows', send: (s) => ({ body: { roomId: s.B, kind: 'days', rows: [{ date: '2026-10-21', sales: 6000 }] } }), owner: 'ok' },
  { key: 'POST /api/inputs/pos-days', name: 'keep uploaded Toast days', send: (s) => ({ body: { roomId: s.B, days: [{ day: '2026-10-21', items: [], orders: [{ 'Order Id': 'o1', Opened: '10/21/26 6:00 PM', Amount: '40.00', '# of Guests': '2' }], time: [], payments: [] }], final: true } }), owner: 'ok' },
  { key: 'POST /api/inputs/[id]/undo', name: 'undo an entry', send: (s) => ({ id: s.input }), owner: { skip: 'the owner’s save above replaced this entry; undo is covered by tests/page-inputs.test.ts' }, byId: true },
  { key: 'POST /api/inputs/links', name: 'link a sheet', send: (s) => ({ body: { url: SHEET, roomId: s.B, picks: [{ source: 'Sheet1', kind: 'days' }] } }), owner: { skip: 'would fetch the sheet over the network' } },
  { key: 'POST /api/inputs/links/[id]', name: 'read a linked sheet again', send: (s) => ({ id: s.link }), says: /not one of yours/, owner: { skip: 'would fetch the sheet over the network' }, byId: true },
  { key: 'DELETE /api/inputs/links/[id]', name: 'unlink a sheet', send: (s) => ({ id: s.link }), owner: 'ok', byId: true },
  // A note of another room is not in this person's list, so marking it read marks nothing: no refusal, nothing stored.
  { key: 'POST /api/notifications', name: 'mark another room’s note read', send: (s) => ({ body: { ids: [s.note] } }), status: 200, says: null, owner: 'ok', byId: true },
  { key: 'POST /api/page/daily', name: 'upload days', send: (s) => ({ body: { roomId: s.B, days: [] } }), owner: { skip: 'a whole Toast day is built in tests/page-daily.test.ts' } },
  { key: 'DELETE /api/page/daily', name: 'remove uploaded days', send: (s) => ({ query: `?room=${s.B}` }), owner: 'ok' },
  { key: 'POST /api/page/daily/notes', name: 'write a day’s note', send: (s) => ({ body: { roomId: s.B, day: '2026-11-20', text: 'Busy night' } }), owner: 'ok' },
  { key: 'POST /api/page/meeting', name: 'start a meeting', send: (s) => ({ body: { op: 'start', roomId: s.B, agenda: {} } }), owner: { skip: 'needs the room’s agenda; tests/page-meeting.test.ts' } },
  { key: 'POST /api/page/meeting', name: 'save a meeting', send: (s) => ({ body: { op: 'save', id: s.meeting, version: 1 } }), owner: 'ok', byId: true },
  { key: 'POST /api/page/meeting', name: 'finalize a meeting', send: (s) => ({ body: { op: 'finalize', id: s.meeting, version: 1 } }), owner: { skip: 'needs the room’s agenda; tests/page-meeting.test.ts' }, byId: true },
  { key: 'POST /api/page/meeting', name: 'change a meeting action', send: (s) => ({ body: { op: 'action', id: s.action, patch: { status: 'done' } } }), owner: 'ok', byId: true },
  { key: 'POST /api/page/meeting', name: 'discard a meeting', send: (s) => ({ body: { op: 'discard', id: s.meeting } }), owner: 'ok', byId: true },
  { key: 'POST /api/page/service/cut', name: 'approve tonight’s cut', send: (s) => ({ body: { roomId: s.B, date: '2026-12-04', at: '20:00' } }), saysFor: { floor: /GM or the owner approves/ }, owner: { skip: 'needs a cut the plan offers tonight; tests/page-service.test.ts' } },
  { key: 'POST /api/page/staff/coach', name: 'ask the coach', send: (s) => ({ body: { room: s.B } }), saysFor: { floor: /Only an owner, admin, regional manager or GM/ }, owner: 'ok-nothing' },
  { key: 'POST /api/page/today', name: 'reset today’s cards', send: (s) => ({ body: { roomId: s.B, op: 'reset' } }), owner: 'ok' },
  { key: 'POST /api/page/today/live', name: 'enter tonight’s count', send: (s) => ({ body: { roomId: s.B, covers: 40 } }), owner: 'ok' },
  { key: 'POST /api/page/week/plan', name: 'commit the week’s plan', send: (s) => ({ body: { op: 'commit', roomId: s.B, week: '2026-11-30', items: [] } }), owner: { skip: 'needs this week’s candidates; tests/page-week.test.ts' } },
  { key: 'POST /api/page/week/plan', name: 'move a plan item', send: (s) => ({ body: { op: 'status', roomId: s.B, week: '2026-11-30', id: 'x', status: 'done' } }), owner: { skip: 'needs a committed plan; tests/page-week.test.ts' } },
  { key: 'POST /api/sous', name: 'ask Sous', send: (s) => ({ body: { roomId: s.B, question: 'How are we doing?' } }), status: 400, owner: 'ok' },
  { key: 'POST /api/sous/converse', name: 'a conversation turn', send: (s) => ({ body: { roomId: s.B, text: 'Food cost is up' } }), status: 400, owner: 'ok' },
  { key: 'POST /api/tasks', name: 'make a task', send: (s) => ({ body: { roomId: s.B, approvalId: 'route-writes:1', title: 'A change', system: 'Toast', diff: [['Price', '$10', '$11']] } }), owner: { skip: 'needs an approval the server would build; tests/tasks.test.ts' } },
  { key: 'POST /api/tasks/[id]', name: 'tick a task off', send: (s) => ({ id: s.task, body: { action: 'done' } }), owner: 'ok', byId: true },
  { key: 'POST /api/windows', name: 'start a test', send: (s) => ({ body: { roomId: s.B, lever: LEVER } }), status: 400, owner: { skip: 'needs a lever with a baseline; tests/proof-verdict.test.ts' } },
  { key: 'POST /api/windows/[id]/stop', name: 'stop a test', send: (s) => ({ id: s.window }), status: 400, owner: 'ok', byId: true },
];

/**
 * Covered by a test of its own below, named here: the route takes a room but writes nothing to one.
 */
const OWN_TEST: Record<string, string> = {
  'POST /api/agents/ask': 'a copilot asked about a room the person is not given answers as if no room was named',
};

/**
 * Every other writing method, with why a room-level person cannot reach another room's data through it.
 * `group-only`: the list gives it only to roles that run the group, which tests/route-matrix.test.ts holds (403 for anyone else).
 */
const NOT_ROOM: Record<string, string> = {
  'POST /api/account/confirm': 'own: confirms the person’s own session with their password',
  'POST /api/account/security': 'own: signs out one of the person’s own devices',
  'POST /api/account/setup': 'own: before the person has a group',
  'POST /api/agents/run': 'group-only',
  '* /api/auth/[...all]': 'sign-in library: no group data',
  'POST /api/attest/[token]': 'no session: the one-time link decides the group and the month, and writes only the outside accountant’s answer (tests/outside-check.test.ts)',
  'POST /api/bills/mail': 'no session: Resend’s signature, and the room’s own secret address decides the room; it only adds an invoice to check (tests/bill-mail.test.ts)',
  'POST /api/billing/attest': 'group: an approved month of the whole group, for who reads the books (owner, admin, accountant); names no room (tests/outside-check.test.ts)',
  'POST /api/billing/draft': 'group-only',
  'POST /api/billing/finalize': 'group-only',
  'POST /api/billing/retry': 'group-only',
  'POST /api/inputs/extract': 'saves nothing: rows read from a photo go back for review, and are saved through POST /api/inputs',
  'POST /api/inputs/hear': 'saves nothing: a recording becomes words for Say it to read, and the recording is not stored',
  'POST /api/inputs/speak': 'saves nothing: rows read from what was said go back for review, and are saved through POST /api/inputs',
  'POST /api/inputs/link': 'saves nothing: reads a link once, and its rows are saved through POST /api/inputs',
  'POST /api/inputs/reset': 'group-only',
  'POST /api/invites/accept': 'no group yet: the token decides the group',
  'POST /api/jobs': 'group-only',
  'POST /api/org/delete': 'group-only',
  'PUT /api/org/security': 'group-only',
  'POST /api/org/security': 'group-only',
  'POST /api/org/scim': 'group-only',
  'POST /api/org/sso': 'group-only',
  'POST /api/orgs': 'own: makes a new group of the person’s own',
  'POST /api/orgs/switch': 'own: only to a group the person belongs to (tests/team.test.ts)',
  'POST /api/outbox': 'group: a draft is the person’s own and names no room; who may send is tests/mail-guard.test.ts',
  'POST /api/support': 'own: a help report kept on the person’s own account; a room they are not given is never named (tests/support.test.ts)',
  'DELETE /api/scim/v2/[...path]': 'the group’s identity provider, with the group’s secret: people, never a room’s data (tests/provisioning.test.ts)',
  'PATCH /api/scim/v2/[...path]': 'the group’s identity provider, with the group’s secret: people, never a room’s data (tests/provisioning.test.ts)',
  'POST /api/scim/v2/[...path]': 'the group’s identity provider, with the group’s secret: people, never a room’s data (tests/provisioning.test.ts)',
  'PUT /api/scim/v2/[...path]': 'the group’s identity provider, with the group’s secret: people, never a room’s data (tests/provisioning.test.ts)',
  'POST /api/pos/connect': 'group-only',
  'POST /api/pos/disconnect': 'group-only',
  'POST /api/staff': 'group-only',
  'POST /api/team/invites': 'group-only',
  'POST /api/team/invites/[id]/revoke': 'group-only',
  'POST /api/team/members/[userId]': 'group-only',
  'POST /api/team/members/[userId]/remove': 'group: a room-level person can only remove themselves (tests/team.test.ts)',
  'POST /api/toast/check': 'group-only',
  'POST /api/toast/connect': 'group-only',
  'POST /api/toast/disconnect': 'group-only',
  'POST /api/toast/recheck': 'group-only',
};

describe('the list of writing routes', () => {
  it('has every writing route either sent across rooms here or named with why it cannot reach a room', () => {
    const cased = new Set(CASES.map((c) => c.key));
    const sorted = (xs: Iterable<string>) => [...xs].sort();
    // The people sent through the cases: the GM, the floor manager and the regional manager, at least.
    expect(LIMITED).toEqual(expect.arrayContaining(['gm', 'floor', 'regional']));
    // Each one in exactly one place, and nothing kept for a route that is gone.
    expect(sorted([...cased, ...Object.keys(OWN_TEST), ...Object.keys(NOT_ROOM)])).toEqual(sorted(WRITES.map(keyOf)));
    for (const e of WRITES) {
      const k = keyOf(e);
      // A route the list scopes to rooms, or that takes a room in its address, is never waved through with a sentence.
      if (e.scope === 'rooms' || e.roomParam) expect(cased.has(k) || k in OWN_TEST, `${k} writes to a room: add a case`).toBe(true);
      // "Only the people who run the group" is read from the list and the one role table, not typed here.
      if (NOT_ROOM[k] === 'group-only') {
        expect(Array.isArray(e.roles) && e.roles.length > 0, k).toBe(true);
        for (const r of e.roles as string[]) expect(can(r, 'group.manage'), `${k} is given to ${r}, who can be limited to rooms`).toBe(true);
      }
    }
  });
});

type Handler = (req: Request, ctx: { params: Promise<Record<string, string>> }) => Promise<Response>;
const NOBODY = '00000000-0000-4000-8000-000000000000';

describe('writes across rooms, through the routes', () => {
  let db: Db;
  let G: string;
  let s: Seeds;
  const people = {} as Record<string, Headers>;

  async function signUp(name: string) {
    const res = await getAuth().api.signUpEmail({ body: { email: `${name}@example.com`, password: 'correct horse battery', name }, asResponse: true });
    const cookie = res.headers.get('set-cookie')!.split(';')[0]!;
    const user = ((await res.json()) as { user: { id: string } }).user.id;
    return { cookie, user };
  }

  async function call(c: Case, headers: Headers) {
    const [method, route] = c.key.split(' ') as [string, string];
    const mod = (await import(`../app${route}/route`)) as Record<string, Handler>;
    const { body, query = '', id = NOBODY } = c.send(s);
    const req = new Request(`http://localhost${route}${query}`, { method, headers: new Headers([...headers, ['content-type', 'application/json']]), body: JSON.stringify(body ?? {}) });
    return mod[method]!(req, { params: Promise.resolve({ id }) });
  }

  /**
   * Every row the group holds, table by table, as one hash each: any table with an org_id column, by the group;
   * any other table whole. Two tables are left out: `sessions` (a request may refresh the person's own session)
   * and `verifications` (where the per-person rate limits of the AI and link routes are counted).
   */
  const LEFT_OUT = ['sessions', 'verifications', '__drizzle_migrations'];
  let tables: { name: string; byOrg: boolean }[] = [];
  async function snapshot(): Promise<Record<string, string>> {
    const out: Record<string, string> = {};
    for (const t of tables) {
      const q = `select count(*)::text || ':' || coalesce(md5(string_agg(md5(t::text), '' order by md5(t::text))), '') as h from "${t.name}" t${t.byOrg ? ` where org_id = '${G}'` : ''}`;
      const res = (await db.execute(sql.raw(q))) as unknown as { rows?: { h: string }[] } | { h: string }[];
      out[t.name] = (Array.isArray(res) ? res : res.rows!)[0]!.h;
    }
    return out;
  }

  beforeAll(async () => {
    db = await freshDb();
    setDb(db);
    resetAuth();
    const owner = await signUp('owner');
    people.owner = new Headers({ cookie: owner.cookie });
    G = (await viewerFor(people.owner, db)).orgId;
    const ids = (await db.select({ id: rooms.id }).from(rooms).where(eq(rooms.orgId, G)).orderBy(rooms.position)).map((r) => r.id);
    const [B, A] = [ids[0]!, ids[1]!];
    // Three people of the same group, each given room A only. A membership made first means no sample group of their own.
    for (const role of LIMITED) {
      const p = await signUp(role);
      await db.insert(memberships).values({ orgId: G, userId: p.user, role: role as 'gm', rooms: [A] });
      people[role] = new Headers({ cookie: p.cookie });
      expect(await viewerFor(people[role], db)).toMatchObject({ orgId: G, role, rooms: [A] });
    }
    // Someone who owns another group (their own copy of the sample, with rooms of the same names).
    const out = await signUp('outsider');
    people.outsider = new Headers({ cookie: out.cookie });
    expect((await viewerFor(people.outsider, db)).orgId).not.toBe(G);

    // One row of each kind in room B, made as the owner would have.
    const base = { orgId: G, roomId: B };
    const [task] = await db.insert(tasks).values({ ...base, approvalId: 'route-writes:seed', title: 'Seeded change', system: 'Toast', steps: ['Do it'], expect: {}, createdBy: owner.user }).returning();
    const [win] = await db.insert(testWindows).values({ ...base, lever: LEVER, metric: 'x', title: 'Seeded test', direction: 'down', baseline: 1, centsPerUnitWeek: 1, startedAt: '2026-11-01', guard: {}, userId: owner.user }).returning();
    const [link] = await db.insert(linkedSources).values({ ...base, url: SHEET, picks: [{ source: 'Sheet1', kind: 'waste' }], createdBy: owner.user }).returning();
    const [prop] = await db.insert(agentProposals).values({ ...base, key: 'route-writes:seed', agent: 'analyst', kind: 'todo', title: 'Seeded proposal', payload: {} }).returning();
    const [meet] = await db.insert(meetingSessions).values({ ...base, week: '2026-11-30', agendaVersion: 'v1', agenda: { roomId: B, items: [] }, state: {}, editorId: owner.user, startedBy: owner.user }).returning();
    const [act] = await db.insert(meetingActions).values({ ...base, sourceKey: 'manual:route-writes', title: 'Seeded action', owner: 'Owner', due: '2026-12-10', createdBy: owner.user }).returning();
    const [note] = await db.insert(notifications).values({ ...base, kind: 'x', title: 'Seeded note' }).returning();
    await commitChecked(db, await viewerFor(people.owner, db), { roomId: B, kind: 'days', rows: [{ date: '2026-10-20', sales: 5000 }] });
    const [input] = await db.select({ id: inputs.id }).from(inputs).where(and(eq(inputs.orgId, G), eq(inputs.roomId, B)));
    s = { A, B, task: task!.id, window: win!.id, link: link!.id, proposal: prop!.id, meeting: meet!.id, action: act!.id, input: input!.id, note: note!.id };

    const cols = (await db.execute(sql.raw(`select t.table_name as name, exists (select 1 from information_schema.columns c where c.table_schema = t.table_schema and c.table_name = t.table_name and c.column_name = 'org_id') as by_org from information_schema.tables t where t.table_schema = 'public' and t.table_type = 'BASE TABLE' order by 1`))) as unknown as { rows?: { name: string; by_org: boolean }[] } | { name: string; by_org: boolean }[];
    tables = (Array.isArray(cols) ? cols : cols.rows!).filter((t) => !LEFT_OUT.includes(t.name)).map((t) => ({ name: t.name, byOrg: !!t.by_org }));
    // The check can see a write: the seeded tables are all in it.
    for (const n of ['tasks', 'test_windows', 'linked_sources', 'agent_proposals', 'meeting_sessions', 'meeting_actions', 'notifications', 'notification_reads', 'inputs', 'actions', 'audit_log', 'daily_notes', 'daily_days', 'service_live']) expect(tables.map((t) => t.name), n).toContain(n);
  }, 240_000);

  for (const who of LIMITED) {
    it(`a ${who} given one room is refused on every write to another room of the group, and nothing is stored`, async () => {
      let before = await snapshot();
      for (const c of CASES) {
        const label = `${who}: ${c.key} (${c.name})`;
        const res = await call(c, people[who]);
        const json = (await res.json().catch(() => ({}))) as { error?: string; code?: string };
        const says = c.saysFor?.[who] ?? (c.says === undefined ? ROOM : c.says);
        // A role refused by its role rule before the room is looked at answers 403 whatever the room rule's status is.
        expect(c.saysFor?.[who] ? [403, c.status ?? 403] : [c.status ?? 403], `${label}: ${json.error ?? ''}`).toContain(res.status);
        if (says) expect(json.error ?? '', label).toMatch(says);
        const after = await snapshot();
        expect(after, `${label} changed the group's rows`).toEqual(before);
        before = after;
      }
    }, 600_000);
  }

  it('a copilot asked about a room the person is not given answers as if no room was named', async () => {
    const { POST } = (await import('../app/api/agents/ask/route')) as unknown as { POST: (req: Request) => Promise<Response> };
    const ask = async (h: Headers, body: object) => {
      const res = await POST(new Request('http://localhost/api/agents/ask', { method: 'POST', headers: new Headers([...h, ['content-type', 'application/json']]), body: JSON.stringify(body) }));
      expect(res.status).toBe(200);
      return (await res.json()) as { text: string; facts: string };
    };
    for (const who of LIMITED) {
      const before = await snapshot();
      const plain = await ask(people[who], { question: 'What needs me today?' });
      const other = await ask(people[who], { question: 'What needs me today?', roomId: s.B });
      expect(other, who).toEqual(plain);
      // It keeps one line in the group's log that a question was asked (no room on it), and writes nothing else.
      const after = await snapshot();
      expect({ ...after, audit_log: '' }, who).toEqual({ ...before, audit_log: '' });
    }
  }, 120_000);

  it('a person of another group is refused when the request names this group, and changes nothing here either way', async () => {
    const naming = new Headers([...people.outsider, [GROUP_HEADER, G]]);
    naming.set('cookie', `${people.outsider.get('cookie')}; cv-org=${G}`);
    const cookieOnly = new Headers({ cookie: naming.get('cookie')! });
    let before = await snapshot();
    for (const c of CASES) {
      const label = `outsider: ${c.key} (${c.name})`;
      // The tab says it is showing this group: nothing is read or saved for a group the person is not in.
      const named = await call(c, naming);
      expect(named.status, label).toBe(409);
      expect(await named.json(), label).toMatchObject({ code: 'conflict' });
      // The group cookie alone is not honoured for a group they do not belong to: the request is served for their own.
      const own = await call(c, cookieOnly);
      if (c.byId && c.says !== null) expect([400, 403, 404], label).toContain(own.status);
      const after = await snapshot();
      expect(after, `${label} changed the other group's rows`).toEqual(before);
      before = after;
    }
  }, 600_000);

  it('the owner’s same request goes through, so each refusal above was about the room', async () => {
    let before = await snapshot();
    for (const c of CASES) {
      if (typeof c.owner === 'object') { expect(c.owner.skip.length, c.name).toBeGreaterThan(10); continue; }
      const label = `owner: ${c.key} (${c.name})`;
      const res = await call(c, people.owner);
      expect(res.status, `${label}: ${JSON.stringify(await res.clone().json().catch(() => null)).slice(0, 300)}`).toBe(200);
      const after = await snapshot();
      if (c.owner === 'ok') expect(after, `${label} stored nothing`).not.toEqual(before);
      else expect(after, label).toEqual(before);
      before = after;
    }
  }, 600_000);
});
