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
import { actions, auditLog, memberships, users } from '../server/db/schema';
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
    // Fixed, distinct times, newest first: the stored list is put newest first (keepHeld), so with times taken from the
    // clock the order below held only when all fifty were made within one millisecond.
    const all = Array.from({ length: 50 }, (_, i) => note(`n-about-${i}`, `${who} asked for shift ${i} off`, new Date(Date.UTC(2026, 10, 1, 12, 0, 0) - i * 60_000).toISOString()));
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
  }, 60_000);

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

describe('B: the activity feed ties a choice to its call by id, never by its title', () => {
  const talk = async (role: Role, room: string, page: string, want: string) => {
    const say = (body: Record<string, unknown>) => talkSous(db, viewer(role), { roomId: room, page, ...body }, { fetchImpl: offline }) as Promise<Any>;
    await say({ reset: true });
    let t = await say({ text: page === 'controls' ? 'Who is giving away too many comps?' : 'How can I save money on purchasing?' });
    for (let i = 0; i < 10 && t.turn.stage !== 'plan'; i++) t = await say(t.turn.stage === 'options' ? { pick: (t.turn.options.find((o: Any) => o.id === want) ?? t.turn.options[0]).id } : { answer: t.turn.ask.answers[0].id });
    expect(t.turn.stage, `${role} ${room} ${page}`).toBe('plan');
    return t;
  };
  const feed = async (role: Role) => (await activity(db, viewer(role), 400)).map((a) => a.what);
  const WORD = /private word/;
  const ID = 'talk:controls:talk';

  it('the same choice picked again under another title is still said in plain words to a floor manager and an accountant', async () => {
    // A GM talks comps through in Walnut Creek and picks the private word: one person's pattern, named by their job.
    expect((await talk('gm', 'walnut', 'controls', 'talk')).turn.chosen).toBe('talk');
    const first = (await stored('walnut', 'sous.calls')).find((c) => c.id === ID);
    expect(first).toMatchObject({ title: expect.stringMatching(/^Have a private word with the /), person: true });
    // What the log held when the pattern was someone else's: the same id, other words, another stake.
    const then = { ...first, title: first.title.endsWith('bartender') ? 'Have a private word with the host' : 'Have a private word with the bartender', value: '$1', at: '2026-11-01T12:00:00.000Z' };
    await put('walnut', 'sous.calls', (await stored('walnut', 'sous.calls')).map((c) => (c.id === ID ? then : c)));
    // The GM picks it again: the feed line carries today's title, which the log does not hold.
    await talk('gm', 'walnut', 'controls', 'talk');
    for (const role of MANAGERS) expect((await feed(role)).filter((w) => w === `decided: Sous: chose ${first.title}`).length, role).toBe(2);
    for (const role of REDUCED) {
      const mine = await feed(role);
      expect(mine.filter((w) => WORD.test(w)), role).toEqual([]);
      expect(mine.filter((w) => w === 'acted on a suggestion from Sous').length, role).toBeGreaterThanOrEqual(2);
    }
    // The logged call is brought up to this pick: its words, its stake and its mark go together.
    const now = (await stored('walnut', 'sous.calls')).find((c) => c.id === ID);
    expect(now).toMatchObject({ title: first.title, value: first.value, person: true });
    expect(Date.parse(now.at)).toBeGreaterThan(Date.parse(then.at));
    expect((await stored('walnut', 'sous.calls')).filter((c) => c.id === ID)).toHaveLength(1);
    for (const role of REDUCED) expect((await given(role, 'walnut', 'sous.calls')).filter((c) => c.id === ID), role).toEqual([]);
    // The line itself says which call it is about and what the server decided, for the next read.
    const lines = (await db.select().from(auditLog).where(eq(auditLog.action, 'action.sous.learn'))).map((r) => r.detail as Any).filter((d) => d.call === ID);
    expect(lines.length).toBeGreaterThanOrEqual(2);
    expect(lines.every((d) => d.person === true)).toBe(true);
  }, 120_000);

  it('a move acted on from a screen is tied by the id it saves, whatever title the screen sends', async () => {
    const acts = await stored('walnut', 'sous.learn');
    const taps = await stored('walnut', 'brain.signals');
    const at = new Date().toISOString();
    // The Pass saves the list with the move in front and its own summary. The id is a held-back call's.
    await saveAction(db, viewer('gm'), { roomId: 'walnut', key: 'sous.learn', value: [{ topic: 'comps', id: ID, at }, ...acts], summary: 'Sous: acted on: Have a private word with the sommelier' });
    await saveAction(db, viewer('gm'), { roomId: 'walnut', key: 'brain.signals', value: [{ id: ID, topic: 'comps', kind: 'other', act: 'approved', at }, ...taps], summary: 'Sous: approved: Have a private word with the sommelier' });
    // A call about nobody, by its id: its words are given to everyone.
    const open = (await stored('walnut', 'sous.calls')).find((c) => c.person === false && !/private word/.test(c.title))!;
    await saveAction(db, viewer('gm'), { roomId: 'walnut', key: 'sous.learn', value: [{ topic: open.topic, id: open.id, at }, { topic: 'comps', id: ID, at }, ...acts], summary: `Sous: acted on: ${open.title}` });
    // A move the log does not hold yet cannot be told: held.
    await saveAction(db, viewer('gm'), { roomId: 'walnut', key: 'sous.learn', value: [{ topic: 'comps', id: 'do:not-logged-yet', at }, { topic: open.topic, id: open.id, at }, { topic: 'comps', id: ID, at }, ...acts], summary: 'Sous: acted on: Have a private word with the busser' });
    // A browser cannot say which call a line is about: the body's own `about`, `call` or `person` is not read.
    await saveAction(db, viewer('gm'), { roomId: 'walnut', key: 'sous.learn', value: [{ topic: 'comps', id: ID, at: new Date(Date.now() + 5).toISOString() }, ...acts], summary: 'Sous: acted on: Have a private word with the barback', about: { call: open.id, person: false }, call: open.id, person: false } as Any);
    for (const role of MANAGERS) {
      const all = await feed(role);
      for (const who of ['sommelier', 'busser', 'barback']) expect(all, role).toContain(`decided: Sous: acted on: Have a private word with the ${who}`);
      expect(all, role).toContain('decided: Sous: approved: Have a private word with the sommelier');
      expect(all, role).toContain(`decided: Sous: acted on: ${open.title}`);
    }
    for (const role of REDUCED) {
      const mine = await feed(role);
      expect(mine.filter((w) => WORD.test(w)), role).toEqual([]);
      expect(mine, role).toContain('answered a suggestion from Sous');
      expect(mine, role).toContain(`decided: Sous: acted on: ${open.title}`);
    }
    // Each line is tied to the entry that save added, not to one already in the list.
    const tied = (await db.select().from(auditLog).where(eq(auditLog.action, 'action.sous.learn'))).map((r) => r.detail as Any).filter((d) => /acted on/.test(d.summary)).map((d) => [d.summary.replace(/^.* /, ''), d.call ?? null, d.person ?? null]);
    expect(tied).toEqual([['sommelier', ID, true], [open.title.replace(/^.* /, ''), open.id, false], ['busser', null, null], ['barback', ID, true]]);
  }, 60_000);

  it('a line written before lines were tied to a call is said in plain words; a manager reads it as written', async () => {
    const old = [['action.sous.learn', 'Sous: chose Have a private word with the dishwasher'], ['action.brain.signals', 'Sous: set aside: Have a private word with the expo'], ['action.sous', 'Sous: set aside: One line cook’s private word is due']] as const;
    for (const [action, summary] of old) await db.insert(auditLog).values({ orgId, userId: 'u2', action, detail: { roomId: 'walnut', summary } });
    for (const role of MANAGERS) for (const [, summary] of old) expect(await feed(role), role).toContain(`decided: ${summary}`);
    for (const role of REDUCED) {
      const mine = await feed(role);
      expect(mine.filter((w) => WORD.test(w)), role).toEqual([]);
      expect(mine, role).toContain('answered something Sous noticed');
    }
  });

  it('a choice about nobody keeps its words for everyone, and a floor manager’s pick does not replace a call held back from them', async () => {
    // The GM's purchasing choice in Oakland is about a supplier.
    await talk('gm', 'oakland', 'purchasing', 'ask-back');
    const supplier = (await stored('oakland', 'sous.calls')).find((c) => c.id.startsWith('talk:purchasing:'))!;
    expect(supplier).toMatchObject({ person: false });
    for (const role of [...MANAGERS, ...REDUCED]) expect(await feed(role), role).toContain(`decided: Sous: chose ${supplier.title}`);
    // Suppose the log held that id as a one-person call. A floor manager picking the same choice leaves it as stored.
    const held = { ...supplier, title: 'Something about one person', value: '$9', person: true };
    await put('oakland', 'sous.calls', (await stored('oakland', 'sous.calls')).map((c) => (c.id === supplier.id ? held : c)));
    await talk('floor', 'oakland', 'purchasing', supplier.id.split(':')[2]);
    expect((await stored('oakland', 'sous.calls')).find((c) => c.id === supplier.id)).toEqual(held);
    // A GM's pick brings it up to date, mark and all.
    await talk('gm', 'oakland', 'purchasing', supplier.id.split(':')[2]);
    expect((await stored('oakland', 'sous.calls')).find((c) => c.id === supplier.id)).toMatchObject({ title: supplier.title, person: false });
  }, 120_000);
});

describe('after all of it', () => {
  const PLAIN = ['acted on a suggestion from Sous', 'answered a suggestion from Sous', 'told Sous something to remember', 'answered something Sous noticed', 'logged consultant calls'];

  it('a manager’s notes, calls and feed are what is stored, in full', async () => {
    const lines = async (role: Role) => (await activity(db, viewer(role), 400)).filter((a) => a.room && !String(a.room).startsWith('user:')).map((a) => `${a.room} ${a.who} ${a.what}`);
    const owner = await lines('owner');
    expect(owner.some((w) => /private word/.test(w))).toBe(true);
    expect(owner.some((w) => w.includes(who.split(' ')[0]!))).toBe(true);
    for (const role of MANAGERS) {
      for (const room of ROOMS) {
        expect(await given(role, room, 'sous.notes'), `${role} ${room}`).toEqual(await stored(room, 'sous.notes'));
        expect(await given(role, room, 'sous.calls'), `${role} ${room}`).toEqual(await stored(room, 'sous.calls'));
      }
      // Every room line as written, none in the key's plain words, and the same lines for all four.
      const mine = await lines(role);
      // Changed on purpose (teardown P3-08): a save with no summary used to read "decided: <key>"; it now reads the key's
      // plain words for everyone alike, so a manager's plain lines are exactly the owner's, never a held summary.
      expect(mine.filter((w) => PLAIN.some((p) => w.endsWith(` ${p}`))), role).toEqual(owner.filter((w) => PLAIN.some((p) => w.endsWith(` ${p}`))));
      expect(mine, role).toEqual(owner);
    }
    // And the roles that are not given people have as many room lines: held to plain words, never dropped.
    expect((await lines('accountant')).length).toBe(owner.length);
    expect((await lines('accountant')).some((w) => PLAIN.some((p) => w.endsWith(` ${p}`)))).toBe(true);
  });

  it('the nightly job after these saves leaves every call and its mark as it is', async () => {
    const before = Object.fromEntries(await Promise.all(ROOMS.map(async (r) => [r, await stored(r, 'sous.calls')]))) as Record<string, Any[]>;
    const notes = Object.fromEntries(await Promise.all(ROOMS.map(async (r) => [r, await stored(r, 'sous.notes')]))) as Record<string, Any[]>;
    expect(before.walnut!.find((c) => c.id === 'talk:controls:talk')).toMatchObject({ person: true });
    const seen = Object.fromEntries(await Promise.all(ROOMS.map(async (r) => [r, await given('floor', r, 'sous.calls')]))) as Record<string, Any[]>;
    await runSous(db, orgId, { fetchImpl: offline });
    for (const r of ROOMS) {
      const after = await stored(r, 'sous.calls');
      for (const c of before[r]!) expect(after, r).toContainEqual(c);
      expect(after.filter((c) => typeof c.person !== 'boolean' && !c.id.startsWith('talk:')), r).toEqual([]);
      expect(await stored(r, 'sous.notes'), r).toEqual(notes[r]);
      // What a floor manager is given is what it was given before, with whatever the job logged tonight that is about nobody.
      const now = await given('floor', r, 'sous.calls');
      for (const c of seen[r]!) expect(now, r).toContainEqual(c);
      expect(now.filter((c) => c.person === true), r).toEqual([]);
    }
  }, 120_000);
});
