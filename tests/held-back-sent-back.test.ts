// Seventh review of B1.7 (2026-12-04). Founder's rule: floor managers keep names on the schedule only; nobody below
// GM, and no accountant, gets any person's sales, voids, comps or pay; an accountant gets no names.
//
// The sixth round shaped the meeting, This Week and the saved keys for the reader. A verifier then broke it four
// ways, each reproduced here on the sample group before it was fixed (one describe each):
//  1  a plain-word stand-in handed to a reduced role ("A team member") came back in its save and was stored for everyone;
//  2  the meeting slot's usual attendees (`meeting.schedule`) were handed over as stored;
//  3  a deferral whose reason was held back blocked "Finish and assign" for the reduced role;
//  4  a reduced role clearing the old meeting log wiped the lines held back from it.
import { and, desc, eq } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';

import { SEED } from '../lib/data/seed.js';
import { EVENT_SAYS, loadActions, LOG_HELD, saveAction } from '../server/actions';
import { loadDataset } from '../server/dataset';
import type { Db } from '../server/db/client';
import { actions, meetingActions, memberships, users } from '../server/db/schema';
import { peopleOf } from '../lib/data/people.js';
import { createSampleOrg } from '../server/org';
import { commitWeekPlan, updateWeekPlanItem, weekSummary } from '../server/page/week';
import { finalizeMeeting, loadMeeting, mergeState, NOTE_SAYS, OWNER_SAYS, REASON_SAYS, saveMeeting, startMeeting, updateAction } from '../server/page/meeting';
import { deriveRoom } from '../lib/data/model.js';
import { buildAgenda, finalizeProblems, setOutcome } from '../lib/data/page/meeting.js';
import { freshDb } from './helpers/db';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;
type Role = 'owner' | 'admin' | 'regional' | 'gm' | 'floor' | 'accountant';
const ROOMS = Object.keys(SEED.rooms);
const MANAGERS: Role[] = ['owner', 'admin', 'regional', 'gm'];
const REDUCED: Role[] = ['floor', 'accountant'];

let db: Db;
let orgId: string;
/** Someone on Walnut Creek's team, and their first name. */
let who: string;
let first: string;
const viewer = (role: Role) => ({ orgId, userId: { owner: 'u1', gm: 'u2', floor: 'u3', accountant: 'u4', admin: 'u5', regional: 'u6' }[role], role, rooms: role === 'owner' || role === 'admin' || role === 'accountant' ? null : ROOMS });
const stored = async (roomId: string, key: string) => {
  const [row] = await db.select({ value: actions.value }).from(actions).where(and(eq(actions.orgId, orgId), eq(actions.roomId, roomId), eq(actions.key, key))).orderBy(desc(actions.at), desc(actions.id)).limit(1);
  return row?.value as Any;
};
const put = (roomId: string, key: string, value: Any) => db.insert(actions).values({ orgId, roomId, key, value, summary: '', userId: null });
const given = async (role: Role, roomId: string, key: string) => ((await loadActions(db, orgId, viewer(role).rooms, viewer(role).userId, role))[roomId]?.[key]) as Any;
const json = (x: unknown) => JSON.stringify(x);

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
  who = (peopleOf((await loadDataset(db, orgId))!.ds.rooms.walnut) as string[])[0]!;
  first = who.split(' ')[0]!;
}, 120_000);

describe('1: a stand-in handed to a reduced role is never stored when their save sends it back', () => {
  const plan = () => db.select({ value: actions.value, summary: actions.summary }).from(actions).where(and(eq(actions.orgId, orgId), eq(actions.roomId, 'walnut'), eq(actions.key, 'week.plan'))).orderBy(desc(actions.at), desc(actions.id)).limit(1).then((r) => r[0] as Any);

  it('This Week: a re-commit with the owner as given keeps the named owner; a status change does too', async () => {
    const mine = await weekSummary(db, viewer('owner'), 'walnut');
    const week = (mine.view as Any).period.start as string;
    const [a, b] = ((mine.view as Any).plan.ranked as Any[]).filter((c) => !c.blocked && c.id !== 'wc-ot' && !/Iris|Dani/.test(json(c)));
    await commitWeekPlan(db, viewer('gm'), { roomId: 'walnut', week, items: [{ id: a.id, owner: who, due: week }, { id: b.id, owner: 'GM', due: week }] });
    for (const role of REDUCED) {
      const p = (await weekSummary(db, viewer(role), 'walnut')).plan as Any;
      expect(p.committed.items.map((i: Any) => [i.id, i.owner]), role).toEqual([[a.id, OWNER_SAYS], [b.id, 'GM']]);
      // What the page sends on "Re-commit": every item with the owner and the date it was given.
      const again = await commitWeekPlan(db, viewer(role), { roomId: 'walnut', week, items: p.items.map((i: Any) => ({ id: i.id, owner: i.owner, due: i.due })) });
      expect(json(again), role).not.toContain(first);
      expect((again.plan as Any).committed.items.map((i: Any) => i.owner), role).toEqual([OWNER_SAYS, 'GM']);
      const now = await plan();
      expect(now.value.items.map((i: Any) => [i.id, i.owner]), role).toEqual([[a.id, who], [b.id, 'GM']]);
      // The line a manager reads in the history names the owner as stored.
      expect(now.summary, role).toContain(`(${who}, due ${week})`);
      // Moving it along leaves the owner alone.
      await updateWeekPlanItem(db, viewer(role), { roomId: 'walnut', week, id: a.id, status: 'doing' });
      expect((await plan()).value.items.map((i: Any) => [i.owner, i.status]), role).toEqual([[who, 'doing'], ['GM', 'planned']]);
    }
    for (const role of MANAGERS) expect(((await weekSummary(db, viewer(role), 'walnut')).plan as Any).committed.items.map((i: Any) => i.owner), role).toEqual([who, 'GM']);
    // An owner the reduced role names themselves is their own decision, and it is stored.
    await commitWeekPlan(db, viewer('floor'), { roomId: 'walnut', week, items: [{ id: a.id, owner: 'Floor', due: week }, { id: b.id, owner: 'GM', due: week }] });
    expect((await plan()).value.items.map((i: Any) => i.owner)).toEqual(['Floor', 'GM']);
  }, 120_000);

  it('the meeting: an action’s owner, a follow-up’s line and a note said in plain words are never stored as the plain words', async () => {
    const NOW = new Date('2026-11-10T17:00:00Z');
    const act = (title: string, owner: string) => ({ orgId, roomId: 'walnut', sourceKey: `manual:${title}`, title, owner, due: '2026-11-12', priority: 'normal', doneWhen: '', approval: '', status: 'open', history: [] });
    const rows = await db.insert(meetingActions).values([act('Count the walk-in twice a week', who), act('Call the linen supplier', 'GM')] as Any).returning({ id: meetingActions.id });
    const owned = rows[0]!.id;
    const ownerOf = async (id: string) => (await db.select().from(meetingActions).where(eq(meetingActions.id, id)))[0]!;
    for (const role of REDUCED) {
      const m = await loadMeeting(db, viewer(role), 'walnut', NOW);
      expect(m.actions.find((x) => x.id === owned)!.owner, role).toBe(OWNER_SAYS);
      // Changed on purpose (finish-meeting, 2026-12-08): the accountant reads the meeting but may not change its actions.
      if (role === 'accountant') {
        await expect(updateAction(db, viewer(role), { id: owned, patch: { owner: OWNER_SAYS, due: '2026-11-15' } }, NOW), role).rejects.toThrow(/Only an owner/);
        continue;
      }
      // The follow-through form sent with the owner as given and a new date: the date moves, the owner stands.
      const back = await updateAction(db, viewer(role), { id: owned, patch: { owner: OWNER_SAYS, due: '2026-11-14' } }, NOW);
      expect(json(back), role).not.toContain(first);
      expect(await ownerOf(owned), role).toMatchObject({ owner: who, due: '2026-11-14' });
    }
    // A floor manager starts the meeting from the room as they are given it: the follow-up line reads "A team member · due …".
    const seen = (await loadDataset(db, orgId, ROOMS, 'floor'))!.ds;
    const mine = await loadMeeting(db, viewer('floor'), 'walnut', NOW);
    const agenda = buildAgenda(deriveRoom(seen, 'walnut'), { sample: true, now: NOW, actions: mine.actions, hours: 5 }) as Any;
    const follow = agenda.items.find((x: Any) => x.follow === owned);
    expect(follow.body).toMatch(new RegExp(`^${OWNER_SAYS} · due 2026-11-14`));
    const started = await startMeeting(db, viewer('floor'), { roomId: 'walnut', agenda, attendees: ['Floor'] }, NOW);
    expect((started.live!.agenda as Any).items.find((x: Any) => x.follow === owned).body).toMatch(new RegExp(`^${OWNER_SAYS} · due`));
    const full = (await loadMeeting(db, viewer('gm'), 'walnut', NOW)).live!;
    expect((full.agenda as Any).items.find((x: Any) => x.follow === owned).body).toMatch(new RegExp(`^${who} · due 2026-11-14`));
    expect(json(full)).not.toContain(OWNER_SAYS);
    // The floor manager hands the action on with the owner box as given, types the note stand-in on an item, and finishes.
    const other = agenda.items.find((x: Any) => !x.follow)!;
    const st = { ...setOutcome(started.live!.state as Any, follow, { status: 'reassigned', action: { owner: OWNER_SAYS, due: '2026-11-20' } }, NOW), notes: { [other.id]: NOTE_SAYS } };
    const saved = await saveMeeting(db, viewer('floor'), { id: started.live!.id, version: started.live!.version, state: st }, NOW);
    expect(json((await loadMeeting(db, viewer('gm'), 'walnut', NOW)).live!.state)).not.toContain(NOTE_SAYS);
    await finalizeMeeting(db, viewer('floor'), { id: started.live!.id, version: saved.version, state: st }, new Date(NOW.getTime() + 60_000));
    expect(await ownerOf(owned)).toMatchObject({ owner: who, due: '2026-11-20', status: 'open' });
    const after = await loadMeeting(db, viewer('gm'), 'walnut', NOW);
    expect(json(after)).not.toContain(OWNER_SAYS);
    expect(json(after)).not.toContain(NOTE_SAYS);
    // An owner a floor manager names themselves is their own decision.
    await updateAction(db, viewer('floor'), { id: owned, patch: { owner: 'Floor' } }, NOW);
    expect((await ownerOf(owned)).owner).toBe('Floor');
  }, 120_000);

  it('an event said as "An event" and sent back on another day keeps its own name; it is never stored twice', async () => {
    const named = `${first} leaving party`;
    await saveAction(db, viewer('gm'), { roomId: 'walnut', key: 'forecast.signals', value: { events: [{ date: '2026-12-10', name: named, lift: 10 }, { date: '2026-12-06', name: 'Street fair', lift: 5 }] }, summary: '' });
    const seen = await given('floor', 'walnut', 'forecast.signals');
    expect(seen.events.map((e: Any) => e.name)).toEqual([EVENT_SAYS, 'Street fair']);
    // Sent back with its day moved and its lift changed.
    const reply = await saveAction(db, viewer('floor'), { roomId: 'walnut', key: 'forecast.signals', value: { events: [{ date: '2026-12-11', name: EVENT_SAYS, lift: 12 }, seen.events[1]] }, summary: '' });
    expect(json(reply)).not.toContain(first);
    expect((await stored('walnut', 'forecast.signals')).events).toEqual([{ date: '2026-12-11', name: named, lift: 12 }, { date: '2026-12-06', name: 'Street fair', lift: 5 }]);
    // Left out of a save, it stays.
    await saveAction(db, viewer('floor'), { roomId: 'walnut', key: 'forecast.signals', value: { events: [seen.events[1]] }, summary: '' });
    expect((await stored('walnut', 'forecast.signals')).events.map((e: Any) => e.name)).toEqual([named, 'Street fair']);
    // Two held events and one plain name on a new day: it cannot be said which one moved, so both stay as stored.
    const two = [{ date: '2026-12-10', name: named, lift: 10 }, { date: '2026-12-12', name: `${first} birthday`, lift: 40 }];
    await saveAction(db, viewer('gm'), { roomId: 'walnut', key: 'forecast.signals', value: { events: two }, summary: '' });
    await saveAction(db, viewer('floor'), { roomId: 'walnut', key: 'forecast.signals', value: { events: [{ date: '2026-12-14', name: EVENT_SAYS, lift: 40 }] }, summary: '' });
    expect((await stored('walnut', 'forecast.signals')).events).toEqual(two);
    // A manager's own event called "An event" is not a held one's stand-in: sent back alone, neither is touched.
    const mix = [{ date: '2026-12-10', name: named, lift: 10 }, { date: '2026-12-12', name: EVENT_SAYS, lift: 30 }];
    await saveAction(db, viewer('gm'), { roomId: 'walnut', key: 'forecast.signals', value: { events: mix }, summary: '' });
    await saveAction(db, viewer('floor'), { roomId: 'walnut', key: 'forecast.signals', value: { events: [mix[1]] }, summary: '' });
    expect((await stored('walnut', 'forecast.signals')).events).toEqual(mix);
  });
});

describe('2: the meeting slot’s usual attendees are shaped for the reader', () => {
  const slot = () => ({ day: 2, time: '15:00', mins: 30, attendees: ['GM', who] });

  it('a floor manager and an accountant are not handed an attendee the group names; a floor manager’s save keeps them, first', async () => {
    await saveAction(db, viewer('gm'), { roomId: 'oakland', key: 'meeting.schedule', value: slot(), summary: '' });
    for (const role of MANAGERS) expect(await given(role, 'oakland', 'meeting.schedule'), role).toEqual(slot());
    for (const role of REDUCED) expect(await given(role, 'oakland', 'meeting.schedule'), role).toEqual({ ...slot(), attendees: ['GM'] });
    // The floor manager moves the time and adds themselves: the reply is what a reload gives, the row holds everyone.
    const reply = await saveAction(db, viewer('floor'), { roomId: 'oakland', key: 'meeting.schedule', value: { ...slot(), time: '16:00', attendees: ['GM', 'Floor'] }, summary: 'Weekly meeting attendees: GM, Floor' });
    expect(reply.value).toEqual({ ...slot(), time: '16:00', attendees: ['GM', 'Floor'] });
    expect(reply.value).toEqual(await given('floor', 'oakland', 'meeting.schedule'));
    expect(await stored('oakland', 'meeting.schedule')).toEqual({ ...slot(), time: '16:00', attendees: [who, 'GM', 'Floor'] });
    // A full list of their own cannot push the held attendee out; the limit holds.
    const twelve = Array.from({ length: 12 }, (_, i) => `Guest ${i + 1}`);
    await saveAction(db, viewer('floor'), { roomId: 'oakland', key: 'meeting.schedule', value: { ...slot(), attendees: twelve }, summary: '' });
    expect((await stored('oakland', 'meeting.schedule')).attendees).toEqual([who, ...twelve.slice(0, 11)]);
    // A save with no list at all keeps them too.
    await saveAction(db, viewer('floor'), { roomId: 'oakland', key: 'meeting.schedule', value: { day: 3, time: '10:00' }, summary: '' });
    expect(await stored('oakland', 'meeting.schedule')).toEqual({ day: 3, time: '10:00', attendees: [who] });
    // A manager's save is stored as sent.
    await saveAction(db, viewer('gm'), { roomId: 'oakland', key: 'meeting.schedule', value: { day: 3, time: '10:00', attendees: ['GM'] }, summary: '' });
    expect((await stored('oakland', 'meeting.schedule')).attendees).toEqual(['GM']);
  });

  it('a meeting a floor manager starts from that slot still counts the attendee they were not shown', async () => {
    const NOW = new Date('2026-11-11T17:00:00Z');
    await saveAction(db, viewer('gm'), { roomId: 'berkeley', key: 'meeting.schedule', value: slot(), summary: '' });
    const seen = (await loadDataset(db, orgId, ROOMS, 'floor'))!.ds;
    const agenda = buildAgenda(deriveRoom(seen, 'berkeley'), { sample: true, now: NOW, actions: [], hours: 5 });
    const mine = await given('floor', 'berkeley', 'meeting.schedule');
    const started = await startMeeting(db, viewer('floor'), { roomId: 'berkeley', agenda, attendees: mine.attendees }, NOW);
    expect((started.live!.state as Any).attendees).toEqual(['GM']);
    expect(((await loadMeeting(db, viewer('gm'), 'berkeley', NOW)).live!.state as Any).attendees).toEqual([who, 'GM']);
  }, 120_000);
});

describe('3: a deferral whose reason is held back does not block finishing', () => {
  it('the reduced role reads a plain stand-in for the reason; saving and finishing keep the stored reason', async () => {
    const NOW = new Date('2026-11-12T17:00:00Z');
    const reason = `${first} knows the rep`;
    const d = deriveRoom((await loadDataset(db, orgId))!.ds, 'oakland');
    const agenda = buildAgenda(d, { sample: true, now: NOW, actions: [], hours: 5 }) as Any;
    const started = await startMeeting(db, viewer('gm'), { roomId: 'oakland', agenda, attendees: ['GM'] }, NOW);
    const id = started.live!.id;
    // An item the floor manager is shown in full, deferred by the GM with a reason that names someone.
    const shown = ((await loadMeeting(db, viewer('floor'), 'oakland', NOW)).live!.agenda as Any).items.find((x: Any) => !x.held && x.options.includes('deferred') && x.action);
    const item = agenda.items.find((x: Any) => x.id === shown.id);
    const gmState = setOutcome(started.live!.state as Any, item, { status: 'deferred', reason }, NOW);
    await saveMeeting(db, viewer('gm'), { id, version: started.live!.version, state: gmState }, NOW);
    expect(finalizeProblems(agenda, gmState)).toEqual([]);
    for (const role of REDUCED) {
      const live = (await loadMeeting(db, viewer(role), 'oakland', NOW)).live!;
      expect(json(live), role).not.toContain(first);
      expect((live.state as Any).outcomes[item.id], role).toEqual({ status: 'deferred', reason: REASON_SAYS, at: gmState.outcomes[item.id].at });
      // What the page checks before it lets "Finish and assign" through.
      expect(finalizeProblems(live.agenda, live.state), role).toEqual([]);
    }
    // The floor manager picks it up, saves the state as given and finishes: the reason stored is the manager's.
    const LATER = new Date(NOW.getTime() + 5 * 60_000);
    const mine = (await loadMeeting(db, viewer('floor'), 'oakland', LATER)).live!;
    const saved = await saveMeeting(db, viewer('floor'), { id, version: mine.version, state: { ...(mine.state as Any), i: 1 } }, LATER);
    const kept = (await loadMeeting(db, viewer('gm'), 'oakland', LATER)).live!.state as Any;
    expect(kept.outcomes[item.id]).toEqual(gmState.outcomes[item.id]);
    expect(kept.events).toEqual(gmState.events);
    const done = await finalizeMeeting(db, viewer('floor'), { id, version: saved.version, state: { ...(mine.state as Any), i: 1 } }, new Date(LATER.getTime() + 60_000));
    expect(json(done)).not.toContain(first);
    const after = await loadMeeting(db, viewer('gm'), 'oakland', LATER);
    const rec = after.history[0] as Any;
    expect(rec.deferred).toEqual([{ title: item.title, reason }]);
    expect(rec.decisions.find((x: Any) => x.item === item.id).reason).toBe(reason);
    expect(json(after)).not.toContain(REASON_SAYS);
    const held = await db.select().from(meetingActions).where(and(eq(meetingActions.orgId, orgId), eq(meetingActions.roomId, 'oakland'), eq(meetingActions.status, 'deferred')));
    expect(held.map((a) => a.reason)).toEqual([reason]);
  }, 120_000);

  it('the rule on its own: the stand-in is swapped back, and is never stored under another decision or in the event log (pure)', () => {
    const at = '2026-11-12T17:00:00.000Z';
    const storedState = { i: 0, itemAt: at, outcomes: { a: { status: 'deferred', reason: 'Dana knows the rep', at } }, notes: {}, attendees: [], events: [{ at, item: 'a', status: 'deferred', reason: 'Dana knows the rep' }] } as Any;
    const hold = { items: new Set<string>(), outcomes: new Set(['a']), notes: new Set<string>(), attendees: [], events: new Map([[`${at}|a|deferred`, storedState.events[0]]]) } as Any;
    const same = mergeState(storedState, { ...storedState, outcomes: { a: { status: 'deferred', reason: REASON_SAYS, at } }, events: [{ at, item: 'a', status: 'deferred' }] }, hold);
    expect(same.outcomes).toEqual(storedState.outcomes);
    expect(same.events).toEqual(storedState.events);
    // A new decision is the person's own: the stand-in does not ride along as its reason, here or in an event.
    const later = '2026-11-12T17:05:00.000Z';
    const moved = mergeState(storedState, { ...storedState, outcomes: { a: { status: 'evidence', reason: REASON_SAYS, at: later }, b: { status: 'deferred', reason: REASON_SAYS, at: later } }, events: [{ at, item: 'a', status: 'deferred' }, { at: later, item: 'a', status: 'evidence', reason: REASON_SAYS }] }, hold);
    expect(json(moved)).not.toContain(REASON_SAYS);
    expect(moved.outcomes.a).toEqual({ status: 'evidence', at: later });
    expect(moved.events[0]).toEqual(storedState.events[0]);
  });
});

describe('4: the old meeting log is not cleared by a person some of its lines are held back from', () => {
  const named = () => `${first}: voids 3x the room, written warning`;

  it('a floor manager’s clear is refused while a line is held, and changes nobody’s history; a manager’s clear clears', async () => {
    const at = '2026-10-01T17:00:00.000Z';
    await put('walnut', 'meeting', { log: [named(), 'Patio heaters ordered'], at });
    expect((await given('floor', 'walnut', 'meeting')).log).toEqual(['Patio heaters ordered']);
    // Refused in plain words, nothing stored: the history reads the same afterwards, for them and for a manager.
    const history = async (role: 'floor' | 'gm') => ((await loadMeeting(db, viewer(role), 'walnut')).history.filter((h: Any) => h.legacy) as Any[]).map((h) => h.log);
    const was = { floor: await history('floor'), gm: await history('gm') };
    await expect(saveAction(db, viewer('floor'), { roomId: 'walnut', key: 'meeting', value: null, summary: '' })).rejects.toMatchObject({ message: LOG_HELD });
    expect(LOG_HELD).not.toContain(first);
    expect(await stored('walnut', 'meeting')).toEqual({ log: [named(), 'Patio heaters ordered'], at });
    // An older record in the same run of meetings holds the line; the newest holds nothing about anyone.
    await put('walnut', 'meeting', { log: ['Fryer fixed'], at: '2026-10-08T17:00:00.000Z' });
    const then = { floor: await history('floor'), gm: await history('gm') };
    for (let i = 0; i < 2; i++) await expect(saveAction(db, viewer('floor'), { roomId: 'walnut', key: 'meeting', value: null, summary: '' })).rejects.toMatchObject({ message: LOG_HELD });
    expect(await stored('walnut', 'meeting')).toEqual({ log: ['Fryer fixed'], at: '2026-10-08T17:00:00.000Z' });
    expect({ floor: await history('floor'), gm: await history('gm') }).toEqual(then);
    expect(then.gm.length).toBe(was.gm.length + 1);
    expect(then.gm.flat().filter((l: string) => l === named()).length).toBe(1);
    for (const role of REDUCED) expect(json((await loadMeeting(db, viewer(role), 'walnut')).history), role).not.toContain(first);
    // A manager is given every line, so their clear is a clear.
    await saveAction(db, viewer('gm'), { roomId: 'walnut', key: 'meeting', value: null, summary: '' });
    expect(await stored('walnut', 'meeting')).toBeNull();
    // With nothing held anywhere in the run, a floor manager's clear is a clear too.
    await put('walnut', 'meeting', { log: ['Patio heaters ordered'], at });
    await saveAction(db, viewer('floor'), { roomId: 'walnut', key: 'meeting', value: null, summary: '' });
    expect(await stored('walnut', 'meeting')).toBeNull();
  });
});
