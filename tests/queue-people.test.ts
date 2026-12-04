// B1.7, the last recorded gap (2026-12-04). Founder's rule: floor managers keep names on the schedule only; nobody
// without 'staff.names' (floor manager, accountant) gets any person's sales, voids, comps or pay.
//
// Today's saved decisions (`queue`) were handed to those roles as stored: a manager's decision on a card that is
// about one person (snoozed, handed to someone, declined with its dollar worth) stayed in the value under that
// card's id, on /api/state (loadActions) and in /api/page/today's state, history and "what changed". The reduced
// dataset already hides the card itself from them. Here, on the sample group:
//  - a read as floor and accountant holds no entry for a card about one person, on either route;
//  - a floor manager's save (a decision on Today, "show today's cards again", or the key saved whole) neither
//    drops nor overwrites those entries, and its reply does not hand them back;
//  - the counts the sidebar badge works out from /api/state are the Today page's own;
//  - a GM reads and changes everything as before.
import { and, desc, eq } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';

import { can } from '../lib/auth/roles.js';
import { deriveRoom } from '../lib/data/model.js';
import { queueHeld, queueKeep, queueMarks, queueSeen, queueUnmarked } from '../lib/data/people.js';
import { isStaffingCardId, staffingCardId } from '../lib/data/page/staffing.js';
import { DEFAULT_TZ, queueSummary, queueView, todayCards } from '../lib/data/page/today.js';
import { SEED } from '../lib/data/seed.js';
import { activity } from '../server/activity';
import { KEY_PEOPLE, loadActions, saveAction } from '../server/actions';
import { loadDataset } from '../server/dataset';
import type { Db } from '../server/db/client';
import { actions, memberships, users } from '../server/db/schema';
import { createSampleOrg } from '../server/org';
import { actOnToday, loadToday } from '../server/page/today';
import { freshDb } from './helpers/db';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;
type Role = 'owner' | 'gm' | 'floor' | 'accountant';
const ROOMS = Object.keys(SEED.rooms);
const REDUCED: Role[] = ['floor', 'accountant'];
const ROOM = 'walnut';
const PARTS = ['done', 'refused', 'snoozed', 'assigned', 'meta'] as const;

let db: Db;
let orgId: string;
/** A card only the room as stored builds (it is about one person's overtime), and one every role is given. */
let ONE: string;
let OPEN: string;
/** A second card every role is given, for the floor manager's own decision. */
let MINE: string;
const viewer = (role: Role) => ({ orgId, userId: { owner: 'u1', gm: 'u2', floor: 'u3', accountant: 'u4' }[role], role, rooms: role === 'owner' || role === 'accountant' ? null : ROOMS });
const stored = async (): Promise<Any> => (await db.select({ value: actions.value }).from(actions).where(and(eq(actions.orgId, orgId), eq(actions.roomId, ROOM), eq(actions.key, 'queue'))).orderBy(desc(actions.at), desc(actions.id)).limit(1))[0]?.value ?? null;
const given = async (role: Role): Promise<Any> => (await loadActions(db, orgId, viewer(role).rooms, viewer(role).userId, role))[ROOM]?.queue ?? null;
/** Every card id a saved queue value (or a Today state) holds a decision for. */
const ids = (q: Any) => [...new Set(PARTS.flatMap((k) => Object.keys(q?.[k] ?? {})))].sort();
const cardsFor = async (role: Role) => {
  const d = deriveRoom((await loadDataset(db, orgId, viewer(role).rooms, role))!.ds, ROOM);
  return { d, cards: todayCards(d, { today: (await loadToday(db, viewer(role), ROOM)).today }) as Any[] };
};

beforeAll(async () => {
  db = await freshDb();
  await db.insert(users).values([
    { id: 'u1', name: 'Owner', email: 'o@example.com' }, { id: 'u2', name: 'GM', email: 'g@example.com' },
    { id: 'u3', name: 'Floor', email: 'f@example.com' }, { id: 'u4', name: 'Books', email: 'b@example.com' },
  ]);
  orgId = (await createSampleOrg(db, { ownerId: 'u1' })).id;
  await db.insert(memberships).values([
    { orgId, userId: 'u2', role: 'gm', rooms: ROOMS }, { orgId, userId: 'u3', role: 'floor', rooms: ROOMS }, { orgId, userId: 'u4', role: 'accountant', rooms: null },
  ]);
  // The cards about one person are worked out, never typed: the room as a GM is given it, less the room as a floor manager is.
  const gm = (await loadToday(db, viewer('gm'), ROOM)).cards.map((c) => c.id);
  const floor = (await loadToday(db, viewer('floor'), ROOM)).cards.map((c) => c.id);
  const only = gm.filter((id) => !floor.includes(id));
  expect(only.length, 'the sample room has a card about one person').toBeGreaterThan(0);
  expect(floor.length, 'and two cards for everyone').toBeGreaterThan(1);
  ONE = only[0]!;
  [OPEN, MINE] = floor as [string, string];
  // The GM snoozes the one-person card and hands it to the kitchen manager, and snoozes a card everyone is given.
  await actOnToday(db, viewer('gm'), { roomId: ROOM, op: 'snooze', cardId: OPEN });
  await actOnToday(db, viewer('gm'), { roomId: ROOM, op: 'snooze', cardId: ONE });
}, 120_000);

describe('a read by a role that is not given people', () => {
  it('the roles under test are the ones the rule names, by permission', () => {
    for (const role of REDUCED) expect(can(role, 'staff.names'), role).toBe(false);
    expect(can('gm', 'staff.names')).toBe(true);
  });

  it('/api/state: the saved decisions hold nothing under a card about one person', async () => {
    expect(ids(await stored())).toEqual([ONE, OPEN].sort());
    for (const role of REDUCED) {
      const q = await given(role);
      expect(ids(q), role).toEqual([OPEN]);
      // Nothing else in the value says the card either (no mark, no leftover meta).
      expect(JSON.stringify(q), role).not.toContain(`"${ONE}"`);
    }
  });

  it('/api/page/today: state, history and what changed hold nothing about it either', async () => {
    for (const role of REDUCED) {
      const page: Any = await loadToday(db, viewer(role), ROOM);
      expect(ids(page.state), role).toEqual([OPEN]);
      expect(page.history.map((h: Any) => h.cardId), role).toEqual([OPEN]);
      expect(page.cards.map((c: Any) => c.id), role).not.toContain(ONE);
      expect([...page.changes.added, ...page.changes.gone], role).not.toContain(ONE);
      expect(JSON.stringify(page), role).not.toContain(`"${ONE}"`);
    }
  });

  it('what changed: a manager’s build of the queue is not read back to them as a card that went', async () => {
    // A GM's read keeps the day's card ids (the full list); the floor manager's read after it must not call the
    // one-person card "gone", and the GM's next read must not call it "added".
    await loadToday(db, viewer('gm'), ROOM);
    for (const role of REDUCED) expect((await loadToday(db, viewer(role), ROOM)).changes.gone, role).not.toContain(ONE);
    expect((await loadToday(db, viewer('gm'), ROOM)).changes.added).not.toContain(ONE);
  });

  it('the badge: the counts worked out from /api/state are the Today page’s own', async () => {
    for (const role of REDUCED) {
      const page: Any = await loadToday(db, viewer(role), ROOM);
      const { d, cards } = await cardsFor(role);
      const view = queueView(await given(role), { today: page.today, own: !!(d.room.fromToast || d.room.ownBase), tz: d.room.tz || DEFAULT_TZ, cards });
      expect(queueSummary(cards, view), role).toEqual(page.summary);
      expect(page.summary.snoozed, role).toBe(1);
    }
  });
});

describe('a save by a floor manager', () => {
  it('a decision on Today keeps the manager’s entry in the row and out of the reply', async () => {
    const before = await stored();
    const reply: Any = await actOnToday(db, viewer('floor'), { roomId: ROOM, op: 'snooze', cardId: MINE });
    expect(ids(reply.state)).toEqual([MINE, OPEN].sort());
    expect(JSON.stringify(reply)).not.toContain(`"${ONE}"`);
    const after = await stored();
    expect(ids(after)).toEqual([MINE, ONE, OPEN].sort());
    for (const k of PARTS) expect(after[k]?.[ONE], k).toEqual(before[k]?.[ONE]);
    // And the floor manager is given their own decision back on a reload.
    expect(ids(await given('floor'))).toEqual([MINE, OPEN].sort());
  });

  it('cannot take back a decision on a card it is not given', async () => {
    await expect(actOnToday(db, viewer('floor'), { roomId: ROOM, op: 'undo', cardId: ONE })).rejects.toThrow(/isn’t done, snoozed, declined or assigned/);
    expect(ids(await stored())).toContain(ONE);
  });

  it('"show today’s cards again" clears what it was given and leaves the manager’s entry', async () => {
    const before = await stored();
    const reply: Any = await actOnToday(db, viewer('floor'), { roomId: ROOM, op: 'reset' });
    expect(ids(reply.state)).toEqual([]);
    const after = await stored();
    expect(ids(after)).toEqual([ONE]);
    for (const k of PARTS) expect(after[k]?.[ONE], k).toEqual(before[k]?.[ONE]);
  });

  it('the key saved whole (/api/actions): an empty value drops nothing held, and a stand-in is never stored', async () => {
    const before = await stored();
    const empty = await saveAction(db, viewer('floor'), { roomId: ROOM, key: 'queue', value: { done: {}, refused: {} }, summary: 'x' });
    expect(ids(await stored())).toEqual([ONE]);
    expect(JSON.stringify(empty.value)).not.toContain(`"${ONE}"`);
    // A stand-in under the held card's id, with a dollar worth and a mark that says "about nobody": none of it is taken.
    const at = new Date().toISOString();
    const standIn = { done: { [ONE]: at }, refused: { [ONE]: at }, snoozed: {}, meta: { [ONE]: { reason: 'handled', worth: 1 } }, person: { [ONE]: false } };
    const reply = await saveAction(db, viewer('floor'), { roomId: ROOM, key: 'queue', value: standIn, summary: 'x' });
    const after = await stored();
    for (const k of PARTS) expect(after[k]?.[ONE], k).toEqual(before[k]?.[ONE]);
    expect(JSON.stringify(reply.value)).not.toContain(`"${ONE}"`);
    for (const role of REDUCED) expect(ids(await given(role)), role).toEqual([]);
  });
});

describe('a manager', () => {
  it('reads every decision, on both routes, and can take the one-person card back', async () => {
    expect(ids(await given('gm'))).toEqual([ONE]);
    const page: Any = await loadToday(db, viewer('gm'), ROOM);
    expect(ids(page.state)).toEqual([ONE]);
    expect(page.history.map((h: Any) => `${h.op}:${h.cardId}`)).toContain(`snooze:${ONE}`);
    const back: Any = await actOnToday(db, viewer('gm'), { roomId: ROOM, op: 'undo', cardId: ONE });
    expect(ids(back.state)).toEqual([]);
    expect(ids(await stored())).toEqual([]);
  });

  it('a decline with its dollar worth, and a hand-off, on the one-person card stay with managers', async () => {
    // Saved whole by a GM (the worth is what the server would keep with a decline; nothing here types a figure the page shows).
    const at = new Date().toISOString();
    const value = { done: {}, refused: { [ONE]: at }, snoozed: {}, assigned: { [OPEN]: { to: 'kitchen', at } }, meta: { [ONE]: { reason: 'not_now', worth: 240 } } };
    await saveAction(db, viewer('gm'), { roomId: ROOM, key: 'queue', value, summary: 'x' });
    await actOnToday(db, viewer('gm'), { roomId: ROOM, op: 'snooze', cardId: MINE });
    for (const role of REDUCED) {
      const q = await given(role);
      expect(ids(q), role).toEqual([MINE, OPEN].sort());
      expect(JSON.stringify(q), role).not.toContain('240');
      const page: Any = await loadToday(db, viewer(role), ROOM);
      expect(ids(page.state), role).toEqual([MINE, OPEN].sort());
      expect(JSON.stringify(page), role).not.toContain(`"${ONE}"`);
    }
    const gm = await given('gm');
    expect(gm.meta[ONE]).toEqual({ reason: 'not_now', worth: 240 });
    expect(ids(gm)).toEqual([MINE, ONE, OPEN].sort());
  });
});

describe('a row saved before decisions were marked', () => {
  it('is held back whole on /api/state, read right by the Today page, and marked by that read', async () => {
    const at = new Date().toISOString();
    await db.insert(actions).values({ orgId, roomId: ROOM, key: 'queue', value: { done: {}, refused: {}, snoozed: {}, assigned: { [ONE]: { to: 'owner', at }, [OPEN]: { to: 'kitchen', at } }, meta: {} }, summary: '', userId: null });
    // Nothing says which card is about one person yet, and a read of /api/state never runs the model: nothing is handed over.
    expect(ids(await given('floor'))).toEqual([]);
    // The Today page has the room in hand: it tells the cards apart, and keeps the answer with the row.
    const page: Any = await loadToday(db, viewer('floor'), ROOM);
    expect(ids(page.state)).toEqual([OPEN]);
    expect(ids(await stored())).toEqual([ONE, OPEN].sort());
    for (const role of REDUCED) expect(ids(await given(role)), role).toEqual([OPEN]);
    expect(ids(await given('gm'))).toEqual([ONE, OPEN].sort());
  });
});

describe('the activity feed', () => {
  // Already so before this change (server/activity.ts holds a line whose words name someone); pinned here beside the rest.
  it('says a decision on the one-person card with its title to a manager only', async () => {
    const title = (await cardsFor('gm')).cards.find((c) => c.id === ONE).title as string;
    const feed = async (role: Role) => (await activity(db, viewer(role), 200)).map((a) => a.what);
    expect((await feed('gm')).some((line) => line.includes(title))).toBe(true);
    for (const role of REDUCED) expect((await feed(role)).some((line) => line.includes(title)), role).toBe(false);
  });
});

// From the review (release record B8.2d, "still open"): a card id can hold a held entry and also be a card the
// floor manager's own queue builds (the mark was put when the room as stored did not build the card, or the data
// moved since). The floor manager's decision on it then replaced the mark (true -> false) and, with it, the entry.
describe('a held mark on a card the floor manager’s own queue builds', () => {
  const held = async () => {
    const at = new Date().toISOString();
    const value = { done: {}, refused: {}, snoozed: {}, assigned: { [MINE]: { to: 'owner', at } }, meta: {}, person: { [MINE]: true } };
    await db.insert(actions).values({ orgId, roomId: ROOM, key: 'queue', value, summary: '', userId: null });
    return value;
  };

  it('the floor manager’s decision on Today is refused, and the entry and its mark stand', async () => {
    const value = await held();
    expect((await loadToday(db, viewer('floor'), ROOM)).cards.map((c) => c.id)).toContain(MINE);
    for (const op of ['done', 'snooze', 'assign'] as const) {
      await expect(actOnToday(db, viewer('floor'), { roomId: ROOM, op, cardId: MINE, ...(op === 'assign' ? { to: 'kitchen' } : {}) }), op).rejects.toThrow(/manager/);
      expect(await stored(), op).toEqual(value);
    }
  });

  it('a save with the server’s own "about nobody" mark from that role does not replace a stored "about one person"', async () => {
    const value = await held();
    const at = new Date().toISOString();
    const reply = await saveAction(db, viewer('floor'), { roomId: ROOM, key: 'queue', value: { done: { [MINE]: at }, refused: {}, snoozed: {}, assigned: {}, meta: {} }, summary: 'x' }, undefined, { person: { [MINE]: false } });
    expect(await stored()).toEqual(value);
    expect(JSON.stringify(reply.value)).not.toContain(`"${MINE}"`);
  });

  it('a manager still decides on it, and their mark (worked out with the room in hand) replaces the old one', async () => {
    await held();
    const back: Any = await actOnToday(db, viewer('gm'), { roomId: ROOM, op: 'done', cardId: MINE });
    expect(Object.keys(back.state.done)).toContain(MINE);
    expect((await stored()).person[MINE]).toBe(false);
    // Now about nobody, so the floor manager is given it and can take it back.
    expect(ids(await given('floor'))).toEqual([MINE]);
    await actOnToday(db, viewer('floor'), { roomId: ROOM, op: 'undo', cardId: MINE });
    expect(ids(await stored())).toEqual([]);
  });
});

describe('the rule on its own (pure)', () => {
  const at = '2026-12-04T10:00:00.000Z';
  const q = { done: { a: at, b: at }, refused: { c: at }, snoozed: {}, assigned: { d: { to: 'owner', at } }, meta: { c: { reason: 'not_now', worth: 7 } }, person: { a: false, b: true, c: true } };

  it('held: marked as about one person, or not marked at all; seen: the rest, with no marks', () => {
    expect(queueUnmarked(q)).toEqual(['d']);
    expect(queueHeld(q).sort()).toEqual(['b', 'c', 'd']);
    expect(queueSeen(q)).toEqual({ done: { a: at }, refused: {}, snoozed: {}, assigned: {}, meta: {} });
    // An older row with no marks of its own is read by the marks the room has now.
    expect(queueSeen({ done: { a: at, b: at }, refused: {} }, { a: false, b: true })).toEqual({ done: { a: at }, refused: {} });
    expect(queueSeen(null)).toBe(null);
  });

  it('keep: every held entry stands as stored with its mark; what was sent fills the rest', () => {
    const sent = { done: { b: 'x', e: at }, refused: {}, person: { e: false } };
    const kept = queueKeep(q, sent) as Any;
    expect(kept.done).toEqual({ e: at, b: at });
    expect(kept.refused).toEqual({ c: at });
    expect(kept.assigned).toEqual({ d: { to: 'owner', at } });
    expect(kept.meta).toEqual({ c: { reason: 'not_now', worth: 7 } });
    expect(kept.person).toEqual({ e: false, b: true, c: true });
    expect(queueSeen(kept)).toEqual({ done: { e: at }, refused: {}, assigned: {}, meta: {} });
  });

  it('marks: the server’s only, for decided cards only', () => {
    const sent = { done: { a: at, z: at }, refused: {}, person: { a: true, z: false, gone: true } };
    expect((queueMarks(sent, q, null) as Any).person).toEqual({ a: false });
    expect((queueMarks(sent, q, { z: true }) as Any).person).toEqual({ a: false, z: true });
    expect('person' in (queueMarks({ done: {}, refused: {}, person: { a: true } }, q, null) as Any)).toBe(false);
  });

  it('a staffing call’s id is a service on a day, never a person', () => {
    expect(isStaffingCardId(staffingCardId('2026-12-04', 'dinner'))).toBe(true);
    for (const id of ['ot', 'find:x', 'staff:Ana B.', 'staff:2026-12-04']) expect(isStaffingCardId(id), id).toBe(false);
  });
});

describe('the table of saved keys', () => {
  it('says the queue is held back, and why', () => {
    expect(KEY_PEOPLE.queue[0]).toBe('held');
    expect(KEY_PEOPLE.queue[1]).toMatch(/one person/);
  });
});
