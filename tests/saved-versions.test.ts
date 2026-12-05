// Founder, 2026-12-04: when two people save the same saved list at once, the later save is refused and the
// person is asked to reload, the way the Data page's inputs work. Never merged, never last save wins.
//
// A whole value sent to /api/actions carries the version its sender read: the id of the key's newest row
// (handed out by /api/state and by every save's reply), or null when they read nothing stored. Under the key's
// lock a save whose version is not the newest row is refused with 409 and nothing is stored. Held here:
//   - refuse and accept for a room's, the group's and a person's key;
//   - a sender with no version (a tab opened before this shipped) is taken as before, and the record says so;
//   - a role that is not given people is never told, by a refusal, that a line held back from it was written;
//   - the server's own line-by-line writers (addToAction, the Today page) are not whole-value saves and go on as before;
//   - the route's 409 and what /api/state hands out;
//   - a key the person's own request wrote on the server (a conversation's taps, lines and calls; a meeting's
//     set-aside findings; Today's queue) comes back with its new version in that request's reply, so the same
//     tab's next whole save of it is stored. From the version before, the save is still refused: that is the rule;
//   - a tap, a "what works here" line and a note are sent as lines to add (`add`), not as the whole list: added to
//     the list as it is stored, under the key's lock, with every rule of a save and no version to be stale.
import { and, desc, eq } from 'drizzle-orm';
import { beforeAll, describe, expect, it, vi } from 'vitest';

import { SEED } from '../lib/data/seed.js';
import { peopleOf } from '../lib/data/people.js';
import { addToAction, HANDED_HEADER, handing, loadActions, loadSaved, saveAction, STALE_SAYS } from '../server/actions';
import { deriveRoom } from '../lib/data/model.js';
import { buildAgenda, setOutcome } from '../lib/data/page/meeting.js';
import { getAuth, resetAuth } from '../server/auth';
import { loadDataset } from '../server/dataset';
import { setDb, type Db } from '../server/db/client';
import { actions, auditLog, memberships, users } from '../server/db/schema';
import { createSampleOrg } from '../server/org';
import { viewerFor } from '../server/session';
import { freshDb } from './helpers/db';

vi.mock('next/server', () => ({ after: () => undefined }));

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;
type Role = 'owner' | 'gm' | 'floor';
const ROOMS = Object.keys(SEED.rooms);
const ROOM = ROOMS[0]!;
const BROWSER = { browser: true };

let db: Db;
let orgId: string;
let who: string;
const viewer = (role: Role, userId = { owner: 'u1', gm: 'u2', floor: 'u3' }[role]) => ({ orgId, userId, role, rooms: role === 'owner' ? null : ROOMS });
const rowsOf = (roomId: string, key: string) => db.select().from(actions).where(and(eq(actions.orgId, orgId), eq(actions.roomId, roomId), eq(actions.key, key))).orderBy(desc(actions.at), desc(actions.id));
const newest = async (roomId: string, key: string) => (await rowsOf(roomId, key))[0];
const read = (role: Role) => loadSaved(db, orgId, viewer(role).rooms, viewer(role).userId, role);
const send = (role: Role, body: Record<string, unknown>) => saveAction(db, viewer(role), body, undefined, BROWSER);
const refused = async (p: Promise<unknown>) => p.then(() => { throw new Error('the save went through'); }, (e: Any) => e);
const iso = () => new Date().toISOString();

beforeAll(async () => {
  db = await freshDb();
  await db.insert(users).values([{ id: 'u1', name: 'Owner', email: 'o@example.com' }, { id: 'u2', name: 'GM', email: 'g@example.com' }, { id: 'u3', name: 'Floor', email: 'f@example.com' }]);
  orgId = (await createSampleOrg(db, { ownerId: 'u1' })).id;
  await db.insert(memberships).values([{ orgId, userId: 'u2', role: 'gm', rooms: ROOMS }, { orgId, userId: 'u3', role: 'floor', rooms: ROOMS }]);
  who = (peopleOf((await loadDataset(db, orgId))!.ds.rooms[ROOM]) as string[])[0]!;
}, 120_000);

describe('a whole value saved from a version', () => {
  const SCOPES: { scope: string; key: string; bucket: string; a: unknown; b: unknown; c: unknown; body: Record<string, unknown> }[] = [
    { scope: 'a room’s key', key: 'plan', bucket: ROOM, a: { hours: 1 }, b: { hours: 2 }, c: { hours: 3 }, body: { roomId: ROOM } },
    { scope: 'the group’s key', key: 'accountant.calendar', bucket: '', a: { calendar: '445' }, b: { calendar: '454' }, c: { calendar: '544' }, body: {} },
    { scope: 'a person’s key', key: 'labour.view', bucket: '@me', a: 'gm', b: 'owner', c: 'ops', body: {} },
  ];

  for (const s of SCOPES) {
    it(`${s.scope}: the first save from a version goes through, the second from the same version is refused and stores nothing`, async () => {
      const stored = s.bucket === '@me' ? 'user:u1' : s.bucket;
      // Two tabs read the group before anything is saved under the key: neither is given a version for it.
      const before = await read('owner');
      expect(before.versions[s.bucket]?.[s.key]).toBeUndefined();

      const first = await send('owner', { ...s.body, key: s.key, value: s.a, expected: null });
      expect(first.value).toEqual(s.a);
      const lost = await refused(send('owner', { ...s.body, key: s.key, value: s.b, expected: null }));
      expect(lost).toMatchObject({ name: 'ConflictError', message: STALE_SAYS, detail: { reason: 'stale_version', key: s.key, current: { id: first.id, value: s.a } } });
      expect(await rowsOf(stored, s.key)).toHaveLength(1);

      // A reload hands out the value with the version it was read at, and a save from that version goes through.
      const now = await read('owner');
      expect(now.actions[s.bucket]?.[s.key]).toEqual(s.a);
      expect(now.versions[s.bucket]?.[s.key]).toBe(first.id);
      const second = await send('owner', { ...s.body, key: s.key, value: s.b, expected: first.id });
      expect((await newest(stored, s.key))!.id).toBe(second.id);

      // The tab that still holds the first version is refused: the later save does not write over the one before it.
      const stale = await refused(send('owner', { ...s.body, key: s.key, value: s.c, expected: first.id }));
      expect(stale).toMatchObject({ name: 'ConflictError', detail: { reason: 'stale_version', current: { id: second.id, value: s.b } } });
      expect((await newest(stored, s.key))!.value).toEqual(s.b);
      expect(await rowsOf(stored, s.key)).toHaveLength(2);
      // The save's own reply is the next version: saving again from it needs no reload.
      await send('owner', { ...s.body, key: s.key, value: s.c, expected: second.id });
      expect((await newest(stored, s.key))!.value).toEqual(s.c);
    });
  }

  it('a version that is not one of this key’s rows (another key’s, or not an id at all) is refused the same way', async () => {
    const other = (await newest(ROOM, 'plan'))!;
    await send('owner', { roomId: ROOM, key: 'service', value: 'ask', expected: null });
    for (const expected of [other.id, 'not-an-id', '']) {
      const e = await refused(send('owner', { roomId: ROOM, key: 'service', value: 'yes', expected }));
      expect(e).toMatchObject({ name: 'ConflictError', detail: { reason: 'stale_version' } });
    }
    await expect(send('owner', { roomId: ROOM, key: 'service', value: 'yes', expected: 7 })).rejects.toMatchObject({ name: 'InputError' });
    expect((await newest(ROOM, 'service'))!.value).toBe('ask');
  });

  it('a sender with no version (a tab opened before versions) is taken as before, and the record says it carried none', async () => {
    const was = (await newest(ROOM, 'plan'))!;
    const out = await send('owner', { roomId: ROOM, key: 'plan', value: { hours: 4 }, summary: 'Plan: 4 hours' });
    expect(out.id).not.toBe(was.id);
    expect((await newest(ROOM, 'plan'))!.value).toEqual({ hours: 4 });
    const lines = await db.select().from(auditLog).where(and(eq(auditLog.orgId, orgId), eq(auditLog.action, 'action.plan'))).orderBy(desc(auditLog.at));
    expect(lines.filter((l) => (l.detail as Any).unversioned === true)).toHaveLength(1);
    expect(lines.find((l) => (l.detail as Any).unversioned === true)!.detail).toMatchObject({ roomId: ROOM, summary: 'Plan: 4 hours' });
  });

  it('the server’s own writers carry no version and are neither checked nor marked: a line added under the lock, a save by the server', async () => {
    await send('owner', { roomId: ROOM, key: 'sous.learn', value: [{ topic: 'labour', id: 'a', at: iso() }], expected: null });
    const added = await addToAction(db, viewer('gm'), { roomId: ROOM, key: 'sous.learn', summary: 'Sous: chose a plan' }, (cur) => [{ topic: 'labour', id: 'b', at: iso() }, ...(cur as Any[])]);
    expect(((await newest(ROOM, 'sous.learn'))!.value as Any[]).map((x) => x.id)).toEqual(['b', 'a']);
    await saveAction(db, viewer('owner'), { roomId: ROOM, key: 'sous.learn', value: [], summary: 'by the server' });
    const lines = await db.select().from(auditLog).where(and(eq(auditLog.orgId, orgId), eq(auditLog.action, 'action.sous.learn')));
    expect(lines.some((l) => (l.detail as Any).unversioned)).toBe(false);
    // The browser that read the list before the line was added is refused: its copy does not hold that line.
    const e = await refused(send('owner', { roomId: ROOM, key: 'sous.learn', value: [{ topic: 'labour', id: 'c', at: iso() }], expected: added!.id }));
    expect(e).toMatchObject({ name: 'ConflictError', detail: { reason: 'stale_version' } });
  });

  it('loadActions is the values alone, as before, and loadSaved’s versions name each value’s own row', async () => {
    const both = await read('owner');
    expect(await loadActions(db, orgId, null, 'u1', 'owner')).toEqual(both.actions);
    for (const [bucket, kv] of Object.entries(both.actions)) {
      expect(Object.keys(both.versions[bucket] ?? {}).sort()).toEqual(Object.keys(kv).sort());
      for (const key of Object.keys(kv)) expect(both.versions[bucket]![key]).toBe((await newest(bucket === '@me' ? 'user:u1' : bucket, key))!.id);
    }
  });
});

describe('a role that is not given people', () => {
  const held = () => ({ id: 'held-1', title: `Ask ${who} about covering the patio`, at: iso() });
  const plain = (id: string, title: string) => ({ id, title, at: iso() });

  it('is not refused, and so not told, when all that changed since it read the list is a line held back from it', async () => {
    const start = await send('gm', { roomId: ROOM, key: 'ideas', value: [plain('p1', 'Try a second printer at the pass')], expected: null });
    const floorRead = await read('floor');
    expect(floorRead.versions[ROOM]!.ideas).toBe(start.id);
    // A manager adds an idea that names someone: the list has a new row, and the floor manager's page reads the same as before.
    const withHeld = await send('gm', { roomId: ROOM, key: 'ideas', value: [...(floorRead.actions[ROOM]!.ideas as Any[]), held()], expected: start.id });
    expect((await read('floor')).actions[ROOM]!.ideas).toEqual(floorRead.actions[ROOM]!.ideas);

    const mine = plain('p2', 'Move the bread station');
    const out = await send('floor', { roomId: ROOM, key: 'ideas', value: [...(floorRead.actions[ROOM]!.ideas as Any[]), mine], expected: start.id });
    expect((out.value as Any[]).map((x) => x.id)).toEqual(['p1', 'p2']);
    // Nothing is lost: the held idea is kept, as it is on any save by this role.
    expect(((await newest(ROOM, 'ideas'))!.value as Any[]).map((x) => x.id).sort()).toEqual(['held-1', 'p1', 'p2']);
    expect(withHeld.id).not.toBe(out.id);
  });

  it('is refused when something it is shown changed, and the refusal carries the list as it reads it, never the held line', async () => {
    const floorRead = await read('floor');
    const at = floorRead.versions[ROOM]!.ideas!;
    const full = (await newest(ROOM, 'ideas'))!.value as Any[];
    await send('gm', { roomId: ROOM, key: 'ideas', value: [...full, plain('p3', 'Print the specials larger')], expected: at });
    const e = await refused(send('floor', { roomId: ROOM, key: 'ideas', value: [...(floorRead.actions[ROOM]!.ideas as Any[]), plain('p4', 'A later one')], expected: at }));
    expect(e).toMatchObject({ name: 'ConflictError', message: STALE_SAYS, detail: { reason: 'stale_version' } });
    expect((e.detail.current.value as Any[]).map((x) => x.id)).toEqual(['p1', 'p2', 'p3']);
    expect(JSON.stringify(e.detail)).not.toContain(who);
    expect(((await newest(ROOM, 'ideas'))!.value as Any[]).map((x) => x.id).sort()).toEqual(['held-1', 'p1', 'p2', 'p3']);
  });

  it('that read a room before anything was saved is not told when the first thing saved is held back from it', async () => {
    const room = ROOMS[1]!;
    const name = (peopleOf((await loadDataset(db, orgId))!.ds.rooms[room]) as string[])[0]!;
    expect((await read('floor')).versions[room]?.ideas).toBeUndefined();
    await send('gm', { roomId: room, key: 'ideas', value: [{ id: 'h', title: `Ask ${name} about the patio`, at: iso() }], expected: null });
    const out = await send('floor', { roomId: room, key: 'ideas', value: [plain('f1', 'A quieter printer')], expected: null });
    expect((out.value as Any[]).map((x) => x.id)).toEqual(['f1']);
    expect(((await newest(room, 'ideas'))!.value as Any[]).map((x) => x.id).sort()).toEqual(['f1', 'h']);
  });

  it('is handed no version for a key it is not sent, and a manager’s notebook note held from it does not refuse its own', async () => {
    await send('gm', { roomId: ROOM, key: 'staff.notes', value: { 'p-1': [{ at: iso(), kind: 'note', text: 'Good week' }] }, expected: null });
    const floor = await read('floor');
    expect(floor.actions[ROOM]!['staff.notes']).toBeUndefined();
    expect(floor.versions[ROOM]!['staff.notes']).toBeUndefined();

    const n1 = await send('gm', { roomId: ROOM, key: 'sous.notes', value: [{ id: 'n1', text: 'The patio closes at nine on weeknights', at: iso() }], expected: null });
    const page = await read('floor');
    await send('gm', { roomId: ROOM, key: 'sous.notes', value: [{ id: 'n2', text: `${who} never works Sundays`, at: iso() }, ...(page.actions[ROOM]!['sous.notes'] as Any[])], expected: n1.id });
    const out = await send('floor', { roomId: ROOM, key: 'sous.notes', value: [{ id: 'n3', text: 'Deliveries come to the side door', at: iso() }, ...(page.actions[ROOM]!['sous.notes'] as Any[])], expected: n1.id });
    expect((out.value as Any[]).map((x) => x.id).sort()).toEqual(['n1', 'n3']);
    expect(((await newest(ROOM, 'sous.notes'))!.value as Any[]).map((x) => x.id).sort()).toEqual(['n1', 'n2', 'n3']);
  });
});

describe('through the routes', () => {
  let owner: Headers;
  let me: { orgId: string; userId: string };
  let room: string;
  const post = async (body: unknown) => {
    const { POST } = await import('../app/api/actions/route');
    return POST(new Request('http://localhost/api/actions', { method: 'POST', headers: new Headers([...owner, ['content-type', 'application/json']]), body: JSON.stringify(body) }));
  };
  const state = async () => {
    const { GET } = await import('../app/api/state/route');
    return (await GET(new Request('http://localhost/api/state', { headers: owner }))).json() as Promise<Any>;
  };

  beforeAll(async () => {
    setDb(db);
    resetAuth();
    const res = await getAuth().api.signUpEmail({ body: { email: 'route-owner@example.com', password: 'correct horse battery', name: 'Person' }, asResponse: true });
    owner = new Headers({ cookie: res.headers.get('set-cookie')!.split(';')[0]! });
    const v = await viewerFor(owner, db);
    me = { orgId: v.orgId, userId: v.userId };
    room = Object.keys((await state()).base.rooms)[0]!;
  }, 120_000);

  it('/api/state hands out each saved value’s version, a save answers with the next one, and a stale save is a 409 in plain words', async () => {
    expect((await state()).versions).toEqual({});
    const first = await post({ roomId: room, key: 'plan', value: { hours: 1 }, expected: null });
    expect(first.status).toBe(200);
    const saved = await first.json() as Any;
    const s = await state();
    expect(s.actions[room].plan).toEqual({ hours: 1 });
    expect(s.versions[room].plan).toBe(saved.id);

    const second = await post({ roomId: room, key: 'plan', value: { hours: 2 }, expected: saved.id });
    const next = await second.json() as Any;
    const stale = await post({ roomId: room, key: 'plan', value: { hours: 3 }, expected: saved.id });
    expect(stale.status).toBe(409);
    expect(await stale.json()).toEqual({ error: STALE_SAYS, code: 'conflict', reason: 'stale_version', key: 'plan', current: { id: next.id, value: { hours: 2 } } });
    expect(STALE_SAYS).toMatch(/Someone else changed this/);
    expect(STALE_SAYS).toMatch(/[Rr]eload/);
    const rows = await db.select().from(actions).where(and(eq(actions.orgId, me.orgId), eq(actions.key, 'plan'))).orderBy(desc(actions.at));
    expect(rows.map((r) => r.value)).toEqual([{ hours: 2 }, { hours: 1 }]);
  });

  it('a request with no version is stored and marked on the record', async () => {
    const res = await post({ roomId: room, key: 'plan', value: { hours: 5 } });
    expect(res.status).toBe(200);
    const lines = await db.select().from(auditLog).where(and(eq(auditLog.orgId, me.orgId), eq(auditLog.action, 'action.plan')));
    expect(lines.filter((l) => (l.detail as Any).unversioned === true)).toHaveLength(1);
  });
  describe('a line added from the screen (a tap, a learn line, a note)', () => {
    const asOther = async (email: string, role: string) => {
      const res = await getAuth().api.signUpEmail({ body: { email, password: 'correct horse battery', name: role }, asResponse: true });
      const h = new Headers({ cookie: res.headers.get('set-cookie')!.split(';')[0]! });
      const them = await viewerFor(h, db);
      // Their own sample group is left; they are put in the owner's group with this role.
      await db.insert(memberships).values({ orgId: me.orgId, userId: them.userId, role: role as never, rooms: role === 'accountant' ? null : [room] });
      return new Headers({ cookie: `${h.get('cookie')}; cv-org=${me.orgId}` });
    };
    const postAs = async (h: Headers, body: unknown) => {
      const { POST } = await import('../app/api/actions/route');
      return POST(new Request('http://localhost/api/actions', { method: 'POST', headers: new Headers([...h, ['content-type', 'application/json']]), body: JSON.stringify(body) }));
    };
    const storedRows = (key: string) => db.select().from(actions).where(and(eq(actions.orgId, me.orgId), eq(actions.roomId, room), eq(actions.key, key))).orderBy(desc(actions.at), desc(actions.id));

    it('two taps from tabs that read the same list are both stored: neither carries a version, neither is refused', async () => {
      const before = (await storedRows('brain.signals'))[0]?.value as Any[] | undefined ?? [];
      const tap = (id: string, act: string) => ({ tap: { id, topic: 'labour', title: 'Trim Tuesday', act, day: '2026-12-05' }, now: Date.now() });
      const a = await post({ roomId: room, key: 'brain.signals', add: [tap('line:a', 'shown'), tap('line:a', 'opened')], summary: '' });
      expect(a.status).toBe(200);
      const b = await post({ roomId: room, key: 'brain.signals', add: [tap('line:b', 'aside')], summary: 'Sous: set aside: Trim Tuesday' });
      expect(b.status).toBe(200);
      const out = await b.json() as Any;
      const row = (await storedRows('brain.signals'))[0]!;
      expect(out.id).toBe(row.id);
      expect(out.value).toEqual(row.value);
      expect((row.value as Any[]).slice(0, 3).map((t) => `${t.id}:${t.act}`)).toEqual(['line:b:aside', 'line:a:opened', 'line:a:shown']);
      expect((row.value as Any[]).length).toBe(before.length + 3);
      // The tap the log already counts today adds nothing: no row, and the reply says what is stored.
      const rows = (await storedRows('brain.signals')).length;
      const again = await (await post({ roomId: room, key: 'brain.signals', add: [tap('line:a', 'opened')] })).json() as Any;
      expect(again).toMatchObject({ id: row.id, unchanged: true });
      expect(again.value).toEqual(row.value);
      expect(await storedRows('brain.signals')).toHaveLength(rows);
      // The reply's version is the newest: a whole save from it goes through.
      expect((await post({ roomId: room, key: 'brain.signals', value: row.value, expected: again.id })).status).toBe(200);
    }, 60_000);

    it('a learn line and a note are added the same way, and the reply is the list as stored', async () => {
      const learn = await (await post({ roomId: room, key: 'sous.learn', add: [{ topic: 'menu', id: 'm:1', at: iso() }], summary: 'Sous: acted on: Reprice the ribeye' })).json() as Any;
      expect(learn.value[0]).toMatchObject({ topic: 'menu', id: 'm:1' });
      const note = await (await post({ roomId: room, key: 'sous.notes', add: [{ text: 'the fish truck comes on Tuesdays', by: 'Person' }], summary: 'Sous: remembered' })).json() as Any;
      expect(note.value[0]).toMatchObject({ text: 'the fish truck comes on Tuesdays', by: 'Person' });
      expect((await storedRows('sous.notes'))[0]!.id).toBe(note.id);
      // The same note again is not written twice.
      expect(await (await post({ roomId: room, key: 'sous.notes', add: [{ text: 'The fish truck comes on Tuesdays' }] })).json()).toMatchObject({ id: note.id, unchanged: true });
    }, 60_000);

    // B9.3j: main's second-choice log ('brain.explore') is written from the Pass on a tap and when a lead is first shown.
    // Saved whole it had the false conflict B9.3h fixed for the taps, so it is a line list too.
    it('a second choice offered or answered is a line: two screens that read the same log both land, the same offer lands once', async () => {
      const line = (act: string, alt = 'do:b') => ({ id: 'do:a', alt, day: '2026-12-05', act, now: Date.now() });
      const a = await post({ roomId: room, key: 'brain.explore', add: [line('offered')], summary: '' });
      expect(a.status).toBe(200);
      // A second tab that still shows the empty log: no version sent, not refused, added to what is stored.
      const b = await (await post({ roomId: room, key: 'brain.explore', add: [line('taken'), line('offered')], summary: '' })).json() as Any;
      expect((b.value as Any[]).map((e) => e.act)).toEqual(['taken', 'offered']);
      const rows = (await storedRows('brain.explore')).length;
      const again = await (await post({ roomId: room, key: 'brain.explore', add: [line('offered')] })).json() as Any;
      expect(again).toMatchObject({ unchanged: true, id: b.id });
      expect(await storedRows('brain.explore')).toHaveLength(rows);
      // A line the log does not take (an act it does not know) adds nothing; ids and a day only are stored.
      expect((await (await post({ roomId: room, key: 'brain.explore', add: [{ ...line('offered'), act: 'approved' }] })).json() as Any).unchanged).toBe(true);
      expect(Object.keys(((await storedRows('brain.explore'))[0]!.value as Any[])[0]).sort()).toEqual(['act', 'alt', 'at', 'day', 'id']);
      // Shown or answered with no summary: kept in the log, no line on the record.
      expect(await db.select().from(auditLog).where(and(eq(auditLog.orgId, me.orgId), eq(auditLog.action, 'action.brain.explore')))).toHaveLength(0);
      // Forgetting or replacing the log is still a whole save with its version: a stale one is refused.
      expect((await post({ roomId: room, key: 'brain.explore', value: [], expected: a.status === 200 ? ((await a.json()) as Any).id : null })).status).toBe(409);
    }, 60_000);

    it('every rule of a save still holds: the key, the lines, the schema and who may write', async () => {
      // Only the lists a screen adds a line to (lib/ai/lines.js LINE_KEYS); anything else is sent whole, with its version.
      expect((await post({ roomId: room, key: 'findings', add: [{ x: 1 }] })).status).toBe(400);
      expect((await post({ roomId: room, key: 'sous.calls', add: [{ id: 'c', topic: 'menu', title: 'x', at: iso() }] })).status).toBe(400);
      expect((await post({ roomId: room, key: 'sous.learn', add: [] })).status).toBe(400);
      expect((await post({ roomId: room, key: 'sous.learn', add: 'x' })).status).toBe(400);
      expect((await post({ roomId: room, key: 'sous.learn', add: Array.from({ length: 200 }, () => ({ topic: 'menu', id: 'm', at: iso() })) })).status).toBe(400);
      // A line the key's schema does not take is refused whole: nothing is stored.
      const rows = (await storedRows('sous.learn')).length;
      expect((await post({ roomId: room, key: 'sous.learn', add: [{ topic: 'not a topic!', id: 'm', at: iso() }] })).status).toBe(400);
      expect(await storedRows('sous.learn')).toHaveLength(rows);
      // The accountant may not write the room's tap log by a whole save, and not line by line either.
      const books = await asOther('line-books@example.com', 'accountant');
      const no = await postAs(books, { roomId: room, key: 'brain.signals', add: [{ tap: { id: 'z', topic: 'labour', act: 'aside' } }] });
      expect(no.status).toBe(403);
      expect(((await storedRows('brain.signals'))[0]!.value as Any[]).some((t) => t.id === 'z')).toBe(false);
    }, 60_000);
  });

  // Review of B9.3g: a write the person's own request made on the server left their tab on the old version, so
  // their next whole save of the key was refused as "someone else changed this" and dropped.
  describe('a key this person’s own request wrote on the server', () => {
    const route = async (path: string, mod: string, body: unknown) => {
      const { POST } = await import(mod);
      return POST(new Request(`http://localhost${path}`, { method: 'POST', headers: new Headers([...owner, ['content-type', 'application/json']]), body: JSON.stringify(body) })) as Promise<Response>;
    };
    const stored = async (key: string) => (await db.select().from(actions).where(and(eq(actions.orgId, me.orgId), eq(actions.roomId, room), eq(actions.key, key))).orderBy(desc(actions.at), desc(actions.id)))[0];

    it('a conversation that records a call hands back the versions of the taps, lines and calls it wrote, and a save from them is stored', async () => {
      const before = await state();
      const say = (body: Record<string, unknown>) => route('/api/sous/converse', '../app/api/sous/converse/route', { roomId: room, page: 'purchasing', ...body });
      await say({ text: 'How can I save money on purchasing?' });
      await say({ answer: 'free' });
      await say({ text: 'they are good, I want to keep them' });
      await say({ text: 'yes, Pacific Seafood' });
      const res = await say({ text: 'yes, do that' });
      expect(res.status).toBe(200);
      const picked = await res.json() as Any;
      expect(picked.turn.stage).toBe('plan');
      // The reply names every room key the turn wrote, as this person reads it, with the newest row's id.
      expect(res.headers.get(HANDED_HEADER)).toBe('1');
      for (const key of ['brain.signals', 'sous.learn', 'sous.calls']) {
        const row = (await stored(key))!;
        expect(picked.handed.versions[room][key], key).toBe(row.id);
        expect(picked.handed.actions[room][key], key).toEqual(row.value);
        expect(picked.handed.at[room][key], key).toBe(row.at.toISOString());
      }
      // The tab as it was before the conversation holds an older version: refused, as for anyone's stale save.
      const taps = picked.handed.actions[room]['brain.signals'] as Any[];
      const tap = { id: 'pass:one', topic: 'purchasing', kind: 'other', act: 'aside', at: iso() };
      const old = await post({ roomId: room, key: 'brain.signals', value: [tap, ...taps], expected: before.versions[room]?.['brain.signals'] ?? null });
      expect(old.status).toBe(409);
      // With the version the conversation's reply handed back, the tap on the Pass is stored.
      const ok = await post({ roomId: room, key: 'brain.signals', value: [tap, ...taps], expected: picked.handed.versions[room]['brain.signals'] });
      expect(ok.status).toBe(200);
      expect(((await stored('brain.signals'))!.value as Any[]).map((t) => t.id)).toContain('pass:one');
      const line = { topic: 'purchasing', id: 'pass:acted', at: iso() };
      const learn = await post({ roomId: room, key: 'sous.learn', value: [line, ...(picked.handed.actions[room]['sous.learn'] as Any[])], expected: picked.handed.versions[room]['sous.learn'] });
      expect(learn.status).toBe(200);
      // A turn that writes nothing hands nothing back.
      const idle = await say({ resume: true });
      expect((await idle.json() as Any).handed).toBeUndefined();
      expect(idle.headers.get(HANDED_HEADER)).toBeNull();
    }, 120_000);

    it('a finalized meeting that sets a finding aside hands back the findings’ version, and declining on Today after it is stored', async () => {
      const meet = (body: Record<string, unknown>) => route('/api/page/meeting', '../app/api/page/meeting/route', body);
      const first = await post({ roomId: room, key: 'findings', value: { old: '2027-06-01T00:00:00.000Z' }, expected: (await state()).versions[room]?.findings ?? null });
      const tab = (await first.json() as Any).id as string;
      const now = new Date();
      const agenda = buildAgenda(deriveRoom(SEED, room), { sample: true, now }) as unknown as { items: { id: string; findingId?: string; action?: unknown }[] };
      const item = agenda.items.find((x) => x.id.startsWith('dec:') && x.findingId)!;
      const live = (await (await meet({ op: 'start', roomId: room, agenda, attendees: ['Person'] })).json() as Any).live;
      const st = setOutcome(live.state, item as never, { status: 'rejected' }, now);
      const saved = await (await meet({ op: 'save', id: live.id, version: live.version, state: st })).json() as Any;
      const done = await meet({ op: 'finalize', id: live.id, version: saved.version, state: st });
      expect(done.status).toBe(200);
      const body = await done.json() as Any;
      const row = (await stored('findings'))!;
      expect(Object.keys(row.value as object).sort()).toEqual([item.findingId, 'old'].sort());
      expect(row.id).not.toBe(tab);
      expect(body.handed.versions[room].findings).toBe(row.id);
      expect(body.handed.actions[room].findings).toEqual(row.value);
      // Today's decline saves the whole list from what the tab holds: with the handed version it is stored.
      const next = { ...(body.handed.actions[room].findings as object), declined: '2027-03-01T00:00:00.000Z' };
      const save = await post({ roomId: room, key: 'findings', value: next, expected: body.handed.versions[room].findings });
      expect(save.status).toBe(200);
      expect((await stored('findings'))!.value).toEqual(next);
    }, 120_000);

    it('what the role is not sent is not handed back, and a write by someone else’s request reaches no reply of mine', async () => {
      // The owner's bonus suggestion is not sent to a GM (BONUS_READERS): a GM's request that wrote it would be handed nothing for it.
      const asGm = await handing(db, viewer('gm'), async () => { await saveAction(db, viewer('owner'), { key: 'brain.bonus', value: { pct: 1, at: iso() } }); await addToAction(db, viewer('gm'), { roomId: ROOM, key: 'sous.learn' }, (cur) => [{ topic: 'labour', id: 'x1', at: iso() }, ...((cur as Any[]) ?? [])]); return { ok: true }; }) as Any;
      expect(asGm.handed.versions).toEqual({ [ROOM]: { 'sous.learn': (await newest(ROOM, 'sous.learn'))!.id } });
      expect((await newest('', 'brain.bonus'))!.value).toMatchObject({ pct: 1 });
      // Another person's write, outside this request, is in nobody's reply: the reply of a request that wrote nothing has no `handed`.
      await addToAction(db, viewer('owner'), { roomId: ROOM, key: 'sous.learn' }, (cur) => [{ topic: 'labour', id: 'x2', at: iso() }, ...((cur as Any[]) ?? [])]);
      expect(await handing(db, viewer('gm'), async () => ({ ok: true }))).toEqual({ ok: true });
      // The floor manager is handed the notebook as they read it: without the note that names someone, with the newest row's id.
      const asFloor = await handing(db, viewer('floor'), async () => { await addToAction(db, viewer('gm'), { roomId: ROOM, key: 'sous.notes' }, (cur) => [{ id: 'h1', text: `${who} is off on Mondays`, at: iso() }, ...((cur as Any[]) ?? [])]); await addToAction(db, viewer('floor'), { roomId: ROOM, key: 'sous.notes' }, (cur) => [{ id: 'h2', text: 'The walk-in door sticks', at: iso() }, ...((cur as Any[]) ?? [])]); return {}; }) as Any;
      const seen = asFloor.handed.actions[ROOM]['sous.notes'] as Any[];
      expect(seen.some((n) => n.id === 'h2')).toBe(true);
      expect(seen.some((n) => n.id === 'h1')).toBe(false);
      expect(asFloor.handed.versions[ROOM]['sous.notes']).toBe((await newest(ROOM, 'sous.notes'))!.id);
    }, 60_000);
  });
});
