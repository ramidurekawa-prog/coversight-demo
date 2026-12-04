// Fifth review of B1.7 (2026-12-04). Founder's rule: floor managers keep names on the schedule only; nobody below
// GM, and no accountant, gets any person's sales, voids, comps or pay; an accountant gets no names.
//
// The fourth round held back notes and calls about one person on a read. A verifier then got them back four ways,
// each reproduced here on the sample group before it was fixed:
//  A  the reply to a save handed back what the save had kept for the role (notes, calls);
//  B  the activity feed named a choice picked a second time under a new title (matched by title, not by id);
//  C  a name from another room of the same group passed (only the room's own names were tested);
//  D  a reduced role's save could push the held-back entries out of the list by its size or its dates.
// And: a manager's view is unchanged by all of it, and the nightly job leaves the marks as they are.
import { and, desc, eq } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';

import { SEED } from '../lib/data/seed.js';
import { activity } from '../server/activity';
import { loadActions, saveAction } from '../server/actions';
import { askSous, runSous, talkSous } from '../server/ai/sous';
import { loadDataset } from '../server/dataset';
import type { Db } from '../server/db/client';
import { actions, memberships, users } from '../server/db/schema';
import { callAbout, groupPeople, keepHeld, namesAnyone, noteAbout, peopleOf } from '../lib/data/people.js';
import { createSampleOrg } from '../server/org';
import { freshDb } from './helpers/db';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;
type Role = 'owner' | 'admin' | 'regional' | 'gm' | 'floor' | 'accountant';
const ROOMS = Object.keys(SEED.rooms);
const MANAGERS: Role[] = ['owner', 'admin', 'regional', 'gm'];
const REDUCED: Role[] = ['floor', 'accountant'];
const offline = (async () => { throw new Error('offline'); }) as unknown as typeof fetch;
const PATIO = 'The patio closes at nine on weeknights';

let db: Db;
let orgId: string;
/** Someone on Walnut Creek's team, and what a GM told Sous about them there. */
let who: string;
let NOTED: string;
const viewer = (role: Role) => ({ orgId, userId: { owner: 'u1', gm: 'u2', floor: 'u3', accountant: 'u4', admin: 'u5', regional: 'u6' }[role], role, rooms: role === 'owner' || role === 'admin' || role === 'accountant' ? null : ROOMS });
const stored = async (roomId: string, key: string) => {
  const [row] = await db.select({ value: actions.value }).from(actions).where(and(eq(actions.orgId, orgId), eq(actions.roomId, roomId), eq(actions.key, key))).orderBy(desc(actions.at), desc(actions.id)).limit(1);
  return (row?.value ?? []) as Any[];
};
const put = (roomId: string, key: string, value: Any[]) => db.insert(actions).values({ orgId, roomId, key, value, summary: '', userId: null });
const given = async (role: Role, roomId: string, key: string) => ((await loadActions(db, orgId, viewer(role).rooms, viewer(role).userId, role))[roomId]?.[key] ?? []) as Any[];
const note = (id: string, text: string, at = new Date().toISOString()) => ({ id, text, at });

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
  NOTED = `${who} never works Sundays`;
  await saveAction(db, viewer('gm'), { roomId: 'walnut', key: 'sous.notes', value: [note('n-held', NOTED), note('n-patio', PATIO)], summary: `Sous: remembered: ${NOTED}` });
}, 120_000);

describe('A: the reply to a save is the value as the saver’s role is given it', () => {
  it('a floor manager or an accountant who saves the notebook is not handed the held-back note', async () => {
    for (const role of REDUCED) {
      const seen = await given(role, 'walnut', 'sous.notes');
      expect(seen.map((n) => n.text), role).toContain(PATIO);
      expect(seen.map((n) => n.text), role).not.toContain(NOTED);
      const mine = note(`n-${role}`, `Linen comes on Tuesdays (${role})`);
      const reply = await saveAction(db, viewer(role), { roomId: 'walnut', key: 'sous.notes', value: [mine, ...seen], summary: 'Sous: remembered: linen' });
      // Stored: the held-back note is kept. Replied: the list as this role reads it, which is what a reload gives.
      expect((await stored('walnut', 'sous.notes')).map((n) => n.text), role).toContain(NOTED);
      expect(JSON.stringify(reply), role).not.toContain(who.split(' ')[0]);
      expect(reply.value, role).toEqual(await given(role, 'walnut', 'sous.notes'));
      expect((reply.value as Any[]).map((n) => n.id), role).toContain(mine.id);
    }
  });

  it('a floor manager who saves the call log is not handed the one-person calls, with their dollars', async () => {
    const log = await stored('walnut', 'sous.calls');
    const held = log.filter((c) => c.person);
    expect(held.length).toBeGreaterThan(0);
    const seen = await given('floor', 'walnut', 'sous.calls');
    const more = { id: 'do:walk-in-count', topic: 'stock', title: 'Count the walk-in twice a week', at: new Date().toISOString() };
    const reply = await saveAction(db, viewer('floor'), { roomId: 'walnut', key: 'sous.calls', value: [more, ...seen], summary: 'Logged 1 consultant call' });
    for (const c of held) expect(await stored('walnut', 'sous.calls')).toContainEqual(c);
    const got = reply.value as Any[];
    expect(got.filter((c) => held.some((h) => h.id === c.id))).toEqual([]);
    expect(got).toEqual(await given('floor', 'walnut', 'sous.calls'));
    expect(got[0]).toEqual(more);
    await put('walnut', 'sous.calls', log);
  });

  it('a manager’s reply is the value as stored, marks and all', async () => {
    const log = await stored('walnut', 'sous.calls');
    const notes = await stored('walnut', 'sous.notes');
    for (const role of MANAGERS) {
      expect((await saveAction(db, viewer(role), { roomId: 'walnut', key: 'sous.calls', value: log, summary: '' })).value, role).toEqual(log);
      expect((await saveAction(db, viewer(role), { roomId: 'walnut', key: 'sous.notes', value: notes, summary: '' })).value, role).toEqual(notes);
    }
    expect(notes.map((n) => n.text)).toContain(NOTED);
  });
});

describe('C: a name from another room of the same group is still a name', () => {
  it('a note, its feed line, Sous’s answer and a call that name someone on another room’s team are held back', async () => {
    const ds = (await loadDataset(db, orgId))!.ds;
    const here = new Set((peopleOf(ds.rooms.oakland) as string[]).map((n) => n.split(' ')[0]));
    // Someone Walnut Creek names and Oakland does not, written about in Oakland.
    const other = (peopleOf(ds.rooms.walnut) as string[]).find((n) => !here.has(n.split(' ')[0]))!;
    expect(other).toBeTruthy();
    const first = other.split(' ')[0]!;
    const covers = `${other} covers Oakland on Fridays`;
    const before = await stored('oakland', 'sous.notes');
    await saveAction(db, viewer('gm'), { roomId: 'oakland', key: 'sous.notes', value: [note('n-covers', covers), note('n-patio-o', PATIO), ...before], summary: `Sous: remembered: ${covers}` });
    const calls = await stored('oakland', 'sous.calls');
    const call = { id: 'do:cover-friday', topic: 'labor', title: `Ask ${other} to cover Friday`, at: new Date().toISOString() };
    await put('oakland', 'sous.calls', [call, ...calls]);
    const ask = async (role: Role) => JSON.stringify(await askSous(db, viewer(role), { roomId: 'oakland', question: 'What did I tell you to remember about Fridays?' }, { fetchImpl: offline }));
    const feed = async (role: Role) => (await activity(db, viewer(role), 200)).map((a) => a.what);
    for (const role of MANAGERS) {
      expect((await given(role, 'oakland', 'sous.notes')).map((n) => n.text), role).toContain(covers);
      expect(await given(role, 'oakland', 'sous.calls'), role).toContainEqual(call);
      expect(await feed(role), role).toContain(`decided: Sous: remembered: ${covers}`);
    }
    expect(await ask('gm')).toContain(covers);
    for (const role of REDUCED) {
      const notes = (await given(role, 'oakland', 'sous.notes')).map((n) => n.text);
      expect(notes, role).toContain(PATIO);
      expect(notes.filter((t) => t.includes(first)), role).toEqual([]);
      expect((await given(role, 'oakland', 'sous.calls')).filter((c) => c.id === call.id), role).toEqual([]);
      const mine = await feed(role);
      expect(mine.filter((w) => w.includes(first)), role).toEqual([]);
      expect(mine, role).toContain('told Sous something to remember');
      expect(await ask(role), role).not.toContain(first);
    }
    // The nightly job marks the call as about a person, by the group's names.
    await runSous(db, orgId, { fetchImpl: offline });
    expect((await stored('oakland', 'sous.calls')).find((c) => c.id === call.id)).toMatchObject({ person: true });
    await put('oakland', 'sous.calls', calls);
  }, 120_000);

  it('the rule on its own: everyone the group names; a surname when the roster has one, never a bare initial', async () => {
    const ds = (await loadDataset(db, orgId))!.ds;
    const everyone = groupPeople(ds) as string[];
    for (const room of ROOMS) for (const n of peopleOf(ds.rooms[room]) as string[]) expect(everyone).toContain(n);
    expect(groupPeople(null)).toBeNull();
    // The sample's roster is a first name and an initial ("Cruz C."): the initial letter alone is never a name.
    const initial = everyone.find((n) => /^\p{L}+ \p{L}\.$/u.test(n))!;
    expect(initial).toBeTruthy();
    const letter = initial.split(' ')[1]!.charAt(0);
    expect(noteAbout({ text: `Plan ${letter} is the patio. Section ${letter} closes first` }, [initial])).toBe(false);
    expect(namesAnyone([`Plan ${letter} for Friday`], [initial])).toBe(false);
    // A roster with full surnames: the surname alone is a name, as a whole word and with its capital.
    const roster = ['Dana Whitlock', 'Don Price', 'Luz de la Cruz'];
    expect(noteAbout({ text: 'Whitlock never works Sundays' }, roster)).toBe(true);
    expect(noteAbout({ text: 'Ask Whitlock’s section to close first' }, roster)).toBe(true);
    expect(namesAnyone(['Move 4 hours off Whitlock’s week'], roster)).toBe(true);
    expect(callAbout({ id: 'a', title: 'Have a word with Cruz' }, roster)).toBe(true);
    expect(noteAbout({ text: 'Whitlocks Bakery delivers on Mondays' }, roster)).toBe(false);
    // A surname that is also a word is a name only where it is written as one; a first name typed by hand in any capitals.
    expect(noteAbout({ text: 'ask for the old price back from the fish supplier' }, roster)).toBe(false);
    expect(noteAbout({ text: 'de la mesa' }, roster)).toBe(false);
    expect(noteAbout({ text: 'dana never works sundays' }, roster)).toBe(true);
    // The guard on “don’t” stays.
    expect(noteAbout({ text: 'We don’t open the patio in rain' }, roster)).toBe(false);
    expect(namesAnyone(['Clock-ins don’t match yet'], roster)).toBe(false);
    expect(noteAbout({ text: 'Don’s section closes first' }, roster)).toBe(true);
  });
});

describe('D: a reduced role’s save cannot push a held-back entry out of the list', () => {
  const texts = (list: Any[]) => list.map((n) => n.text);
  const fresh = (n: number, at: (i: number) => string, tag: string) => Array.from({ length: n }, (_, i) => note(`n-${tag}-${i}`, `Delivery note ${tag} number ${i}`, at(i)));

  it('fifty new notes, dated now or years ahead, leave the held note stored; the newest sent take the room left', async () => {
    const before = await stored('walnut', 'sous.notes');
    const held = before.find((n) => n.text === NOTED)!;
    for (const role of REDUCED) {
      const now = new Date().toISOString();
      for (const [tag, at] of [['now', () => now], ['ahead', (i: number) => `20${60 + i}-01-01T00:00:00.000Z`]] as [string, (i: number) => string][]) {
        const sent = fresh(50, at, `${role}-${tag}`);
        const reply = await saveAction(db, viewer(role), { roomId: 'walnut', key: 'sous.notes', value: sent, summary: 'Sous: remembered: deliveries' });
        const after = await stored('walnut', 'sous.notes');
        expect(after, `${role} ${tag}`).toContainEqual(held);
        expect(after, `${role} ${tag}`).toHaveLength(50);
        // The limit holds, the held note has its place, and 49 of the 50 sent are stored and replied.
        expect((reply.value as Any[]).length, `${role} ${tag}`).toBe(49);
        expect(texts(reply.value as Any[]), `${role} ${tag}`).not.toContain(NOTED);
        // No stored note is dated ahead of now, so none stays first in the list for good.
        expect(after.filter((n) => Date.parse(n.at) > Date.now() + 1000), `${role} ${tag}`).toEqual([]);
      }
    }
    await put('walnut', 'sous.notes', before);
  });

  it('a notebook the held-back notes fill refuses a new note in plain words, and stores nothing', async () => {
    const before = await stored('walnut', 'sous.notes');
    const all = Array.from({ length: 50 }, (_, i) => note(`n-about-${i}`, `${who} asked for shift ${i} off`));
    await put('walnut', 'sous.notes', all);
    for (const role of REDUCED) {
      expect(await given(role, 'walnut', 'sous.notes'), role).toEqual([]);
      await expect(saveAction(db, viewer(role), { roomId: 'walnut', key: 'sous.notes', value: [note('n-new', 'Linen comes on Tuesdays')], summary: '' })).rejects.toMatchObject({ message: expect.stringMatching(/notebook is full/) });
      // Saving the empty list they see is not a new note: nothing to refuse, nothing lost.
      expect((await saveAction(db, viewer(role), { roomId: 'walnut', key: 'sous.notes', value: [], summary: '' })).value, role).toEqual([]);
      expect(await stored('walnut', 'sous.notes'), role).toEqual(all);
    }
    // A conversation's answers are notes too: it goes on without one, and never says a note was saved.
    const say = (body: Record<string, unknown>) => talkSous(db, viewer('floor'), { roomId: 'walnut', page: 'purchasing', ...body }, { fetchImpl: offline }) as Promise<Any>;
    await say({ reset: true });
    let t = await say({ text: 'How can I save money on purchasing?' });
    const replies = [t];
    for (let i = 0; i < 8 && t.turn.stage !== 'plan'; i++) replies.push(t = await say(t.turn.stage === 'options' ? { pick: t.turn.options[0].id } : { answer: t.turn.ask.answers[0].id }));
    expect(t.turn.stage).toBe('plan');
    expect(replies.filter((r) => r.saved)).toEqual([]);
    expect(await stored('walnut', 'sous.notes')).toEqual(all);
    // With room in the notebook the same conversation does keep its answers (so the check above is not empty).
    await put('walnut', 'sous.notes', before);
    await say({ reset: true });
    t = await say({ text: 'How can I save money on purchasing?' });
    const again = [t];
    for (let i = 0; i < 8 && t.turn.stage !== 'plan'; i++) again.push(t = await say(t.turn.stage === 'options' ? { pick: t.turn.options[0].id } : { answer: t.turn.ask.answers[0].id }));
    expect(again.filter((r) => r.saved).length).toBeGreaterThan(0);
    await put('walnut', 'sous.notes', before);
  });

  it('a hundred new calls, dated ahead, leave every held-back call in the log', async () => {
    const log = await stored('walnut', 'sous.calls');
    const held = log.filter((c) => c.person);
    expect(held.length).toBeGreaterThan(0);
    const sent = Array.from({ length: 100 }, (_, i) => ({ id: `do:made-up:${i}`, topic: 'stock', title: `Count shelf ${i}`, at: `20${60 + (i % 30)}-01-01T00:00:00.000Z` }));
    const reply = await saveAction(db, viewer('floor'), { roomId: 'walnut', key: 'sous.calls', value: sent, summary: '' });
    const after = await stored('walnut', 'sous.calls');
    for (const c of held) expect(after).toContainEqual(c);
    expect(after).toHaveLength(100);
    expect((reply.value as Any[]).length).toBe(100 - held.length);
    expect(after.filter((c) => Date.parse(c.at) > Date.now() + 1000)).toEqual([]);
    // A call it was given cannot be re-dated either: the stored call stands.
    await put('walnut', 'sous.calls', log);
    const mine = await given('floor', 'walnut', 'sous.calls');
    await saveAction(db, viewer('floor'), { roomId: 'walnut', key: 'sous.calls', value: mine.map((c, i) => (i === 0 ? { ...c, at: '2099-01-01T00:00:00.000Z' } : c)), summary: '' });
    const byId = (list: Any[]) => [...list].sort((a, b) => a.id.localeCompare(b.id));
    expect(byId(await stored('walnut', 'sous.calls'))).toEqual(byId(log));
    await put('walnut', 'sous.calls', log);
  });

  it('the rule on its own (pure)', () => {
    const hidden = [note('h1', `${who} is off`, '2026-01-01T00:00:00.000Z'), note('h2', `${who} is on`, '2026-01-02T00:00:00.000Z')];
    const sent = fresh(5, (i) => `2099-01-0${i + 1}T00:00:00.000Z`, 'p');
    const out = keepHeld(sent, hidden, 4) as Any[];
    expect(out).toHaveLength(4);
    for (const h of hidden) expect(out).toContainEqual(h);
    // The two newest of what was sent take the room left; an entry under a held id is dropped.
    expect(out.filter((n) => !hidden.includes(n)).map((n) => n.id)).toEqual(['n-p-4', 'n-p-3']);
    expect(keepHeld([{ ...hidden[0], text: 'Overwritten' }], hidden, 4)).toEqual([hidden[1], hidden[0]]);
    expect(keepHeld(sent, hidden, 2)).toEqual([hidden[1], hidden[0]]);
    expect(keepHeld(sent, hidden, 1)).toEqual([hidden[1], hidden[0]]);
  });
});
