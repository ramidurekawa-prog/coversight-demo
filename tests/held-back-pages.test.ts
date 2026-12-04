// Sixth review of B1.7 (2026-12-04). Founder's rule: floor managers keep names on the schedule only; nobody below
// GM, and no accountant, gets any person's sales, voids, comps or pay; an accountant gets no names.
//
// The earlier rounds held back the dataset, tasks, the notebook, the call log and the feed. This round is what was
// still handed over as stored, each reproduced here on the sample group before it was fixed (one describe each).
import { and, desc, eq } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';

import { SEED } from '../lib/data/seed.js';
import { activity } from '../server/activity';
import { loadActions, saveAction } from '../server/actions';
import { runSous, talkSous } from '../server/ai/sous';
import { loadDataset } from '../server/dataset';
import type { Db } from '../server/db/client';
import { actions, auditLog, memberships, users } from '../server/db/schema';
import { peopleOf } from '../lib/data/people.js';
import { createSampleOrg } from '../server/org';
import { loadDaily, NOTE_HELD, saveNote } from '../server/page/daily';
import { freshDb } from './helpers/db';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;
type Role = 'owner' | 'admin' | 'regional' | 'gm' | 'floor' | 'accountant';
const ROOMS = Object.keys(SEED.rooms);
const MANAGERS: Role[] = ['owner', 'admin', 'regional', 'gm'];
const REDUCED: Role[] = ['floor', 'accountant'];
const offline = (async () => { throw new Error('offline'); }) as unknown as typeof fetch;

let db: Db;
let orgId: string;
/** Someone on Walnut Creek's team, and their first name. */
let who: string;
let first: string;
const viewer = (role: Role) => ({ orgId, userId: { owner: 'u1', gm: 'u2', floor: 'u3', accountant: 'u4', admin: 'u5', regional: 'u6' }[role], role, rooms: role === 'owner' || role === 'admin' || role === 'accountant' ? null : ROOMS });
const stored = async (roomId: string, key: string) => {
  const [row] = await db.select({ value: actions.value }).from(actions).where(and(eq(actions.orgId, orgId), eq(actions.roomId, roomId), eq(actions.key, key))).orderBy(desc(actions.at), desc(actions.id)).limit(1);
  return (row?.value ?? []) as Any;
};
const put = (roomId: string, key: string, value: Any) => db.insert(actions).values({ orgId, roomId, key, value, summary: '', userId: null });
const given = async (role: Role, roomId: string, key: string) => ((await loadActions(db, orgId, viewer(role).rooms, viewer(role).userId, role))[roomId]?.[key]) as Any;
const feed = async (role: Role) => (await activity(db, viewer(role), 400)).map((a) => a.what);

beforeAll(async () => {
  db = await freshDb();
  await db.insert(users).values([
    { id: 'u1', name: 'Owner', email: 'o@example.com' }, { id: 'u2', name: 'GM', email: 'g@example.com' }, { id: 'u3', name: 'Floor', email: 'f@example.com' },
    { id: 'u4', name: 'Books', email: 'b@example.com' }, { id: 'u5', name: 'Admin', email: 'a@example.com' }, { id: 'u6', name: 'Regional', email: 'r@example.com' },
  ]);
  orgId = (await createSampleOrg(db, { ownerId: 'u1' })).id;
  await db.insert(memberships).values([
    { orgId, userId: 'u2', role: 'gm', rooms: ROOMS }, { orgId, userId: 'u3', role: 'floor', rooms: ROOMS }, { orgId, userId: 'u4', role: 'accountant', rooms: null },
    { orgId, userId: 'u5', role: 'admin', rooms: null }, { orgId, userId: 'u6', role: 'regional', rooms: ROOMS },
  ]);
  await runSous(db, orgId, { fetchImpl: offline });
  who = (peopleOf((await loadDataset(db, orgId))!.ds.rooms.walnut) as string[])[0]!;
  first = who.split(' ')[0]!;
}, 120_000);

describe('a conversation’s choice on a full call log keeps the calls held back from the person choosing', () => {
  it('a floor manager’s pick drops the oldest call they can see, never the one held back from them', async () => {
    const before = await stored('oakland', 'sous.calls');
    // A full log: 99 calls about nobody, and the oldest of all is about one person.
    const held = { id: 'do:made-up:held', topic: 'labor', title: 'Look at one person’s register pattern before talking to them', at: '2026-01-01T00:00:00.000Z', person: true };
    const fill = Array.from({ length: 99 }, (_, i) => ({ id: `do:made-up:${i}`, topic: 'stock', title: `Count shelf ${i}`, at: new Date(Date.UTC(2026, 9, 1) - i * 60_000).toISOString(), person: false }));
    await put('oakland', 'sous.calls', [...fill, held]);
    const say = (body: Record<string, unknown>) => talkSous(db, viewer('floor'), { roomId: 'oakland', page: 'purchasing', ...body }, { fetchImpl: offline }) as Promise<Any>;
    await say({ reset: true });
    let t = await say({ text: 'How can I save money on purchasing?' });
    for (let i = 0; i < 10 && t.turn.stage !== 'plan'; i++) t = await say(t.turn.stage === 'options' ? { pick: t.turn.options[0].id } : { answer: t.turn.ask.answers[0].id });
    expect(t.turn.stage).toBe('plan');
    const after = await stored('oakland', 'sous.calls');
    expect(after).toHaveLength(100);
    expect(after.filter((c: Any) => c.id.startsWith('talk:purchasing:'))).toHaveLength(1);
    expect(after).toContainEqual(held);
    // What made room is the oldest call the floor manager was given.
    expect(after.some((c: Any) => c.id === 'do:made-up:98')).toBe(false);
    await put('oakland', 'sous.calls', before);
  }, 120_000);
});

describe('a feed line is tied only to the call that was answered', () => {
  const tap = (id: string, act: string, n = 0) => ({ id, topic: 'labor', kind: 'other', act, at: new Date(Date.UTC(2026, 11, 4, 12, 0, n)).toISOString(), day: '2026-12-04' });
  const detail = async (summary: string) => (await db.select({ detail: auditLog.detail }).from(auditLog).where(and(eq(auditLog.orgId, orgId), eq(auditLog.action, 'action.brain.signals')))).map((r) => r.detail as Any).filter((d) => d.summary === summary);

  it('an answer to a one-person call the log does not hold yet, saved with taps of logged calls about nobody, is said in plain words', async () => {
    const log = (await stored('walnut', 'sous.calls')) as Any[];
    const one = log.find((c) => c.person && c.title.includes('’s week'));
    const nobody = log.filter((c) => c.person === false).slice(0, 2);
    expect(one && nobody.length).toBe(2);
    // The browser has not logged the one-person call yet; its answer rides with two 'shown' taps of logged calls.
    await put('walnut', 'sous.calls', log.filter((c) => c.id !== one.id));
    const summary = `Sous: approved: ${one.title}`;
    await saveAction(db, viewer('gm'), { roomId: 'walnut', key: 'brain.signals', value: [tap(one.id, 'approved', 2), tap(nobody[0].id, 'shown', 1), tap(nobody[1].id, 'shown')], summary });
    const [d] = await detail(summary);
    expect(d.person).not.toBe(false);
    for (const role of MANAGERS) expect(await feed(role), role).toContain(`decided: ${summary}`);
    for (const role of REDUCED) expect((await feed(role)).filter((w) => w.includes(one.title)), role).toEqual([]);
    await put('walnut', 'sous.calls', log);
  });

  it('an answer to a logged call about nobody keeps its words, whatever was only shown beside it', async () => {
    const log = (await stored('walnut', 'sous.calls')) as Any[];
    const one = log.find((c) => c.person && c.title.includes('’s week'));
    const nobody = log.find((c) => c.person === false);
    const summary = `Sous: set aside: ${nobody.title}`;
    await put('walnut', 'brain.signals', []);
    // The one-person call is only shown here: the line is about the call that was answered.
    await saveAction(db, viewer('gm'), { roomId: 'walnut', key: 'brain.signals', value: [tap(nobody.id, 'aside', 2), tap(one.id, 'shown', 1)], summary });
    expect((await detail(summary))[0]).toMatchObject({ call: nobody.id, person: false });
    for (const role of [...MANAGERS, ...REDUCED]) expect(await feed(role), role).toContain(`decided: ${summary}`);
    // An answer to a logged one-person call is tied as one.
    const about = `Sous: approved: ${one.title}`;
    await put('walnut', 'brain.signals', []);
    await saveAction(db, viewer('gm'), { roomId: 'walnut', key: 'brain.signals', value: [tap(one.id, 'approved', 2), tap(nobody.id, 'shown', 1)], summary: about });
    expect((await detail(about)).at(-1)).toMatchObject({ call: one.id, person: true });
  });
});

describe('a day’s note that names someone is held back on Day by day', () => {
  const DAY = '2026-10-24';
  const QUIET = '2026-10-25';
  it('a floor manager and an accountant are not handed it, on a read or in a save’s reply, and cannot write over it', async () => {
    const about = `${first} called out, comps ran high`;
    await saveNote(db, viewer('gm'), { roomId: 'walnut', day: DAY, text: about });
    await saveNote(db, viewer('gm'), { roomId: 'walnut', day: QUIET, text: 'Rain, patio closed at 6' });
    for (const role of MANAGERS) expect((await loadDaily(db, viewer(role), 'walnut')).notes[DAY]?.text, role).toBe(about);
    for (const role of REDUCED) {
      const seen = (await loadDaily(db, viewer(role), 'walnut')).notes;
      expect(Object.keys(seen), role).toEqual([QUIET]);
      // A note of their own on another day: the reply is the notes as they read them.
      const reply = await saveNote(db, viewer(role), { roomId: 'walnut', day: '2026-10-26', text: `Linen came late (${role})` });
      expect(JSON.stringify(reply), role).not.toContain(first);
      expect(reply.notes, role).toEqual((await loadDaily(db, viewer(role), 'walnut')).notes);
      await saveNote(db, viewer(role), { roomId: 'walnut', day: '2026-10-26', text: '' });
      // The day that holds the manager's note: refused in plain words, written over or removed.
      await expect(saveNote(db, viewer(role), { roomId: 'walnut', day: DAY, text: 'Busy night' }), role).rejects.toThrow(NOTE_HELD);
      await expect(saveNote(db, viewer(role), { roomId: 'walnut', day: DAY, text: '' }), role).rejects.toThrow(NOTE_HELD);
      // A note about nobody is theirs to change, as before.
      expect((await saveNote(db, viewer(role), { roomId: 'walnut', day: QUIET, text: 'Rain, patio closed at 7' })).notes[QUIET].text, role).toBe('Rain, patio closed at 7');
    }
    expect((await loadDaily(db, viewer('gm'), 'walnut')).notes[DAY].text).toBe(about);
    // In any capitals, and a name from another room of the group.
    const other = (peopleOf((await loadDataset(db, orgId))!.ds.rooms.oakland) as string[]).map((n) => n.split(' ')[0]!).find((n) => !(peopleOf((SEED.rooms as Any).walnut) as string[]).some((w) => w.split(' ')[0] === n))!;
    await saveNote(db, viewer('gm'), { roomId: 'walnut', day: QUIET, text: `${other.toLowerCase()} covered from oakland` });
    for (const role of REDUCED) expect(Object.keys((await loadDaily(db, viewer(role), 'walnut')).notes), role).toEqual([]);
  });
});
