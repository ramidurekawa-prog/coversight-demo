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
import { askSous, loadSous, runSous, talkSous } from '../server/ai/sous';
import { loadDataset } from '../server/dataset';
import type { Db } from '../server/db/client';
import { actions, auditLog, meetingActions, memberships, users } from '../server/db/schema';
import { peopleOf } from '../lib/data/people.js';
import { createSampleOrg } from '../server/org';
import { loadDaily, NOTE_HELD, saveNote } from '../server/page/daily';
import { commitWeekPlan, updateWeekPlanItem, weekSummary } from '../server/page/week';
import { finalizeMeeting, loadMeeting, NOTE_SAYS, OWNER_SAYS, saveMeeting, startMeeting, updateAction } from '../server/page/meeting';
import { deriveRoom } from '../lib/data/model.js';
import { buildAgenda, draftAction, setOutcome } from '../lib/data/page/meeting.js';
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

describe('the weekly meeting is shaped for the person reading it', () => {
  const NOW = new Date('2026-11-10T17:00:00Z');
  const LATER = new Date(NOW.getTime() + 5 * 60_000);
  const far = '2099-01-01T00:00:00.000Z';
  let agenda: Any;
  let ids: Record<'named' | 'owned' | 'finding' | 'plain', string>;
  let liveId: string;
  let gmState: Any;
  const json = (x: unknown) => JSON.stringify(x);
  const NAMES = () => [first, 'Dani', 'Iris'];
  const clean = (x: unknown, label: string) => { for (const n of NAMES()) expect(json(x), `${label}: ${n}`).not.toContain(n); };

  it('a GM’s live meeting is not handed to a floor manager or an accountant as stored', async () => {
    const act = (title: string, owner: string, extra: Record<string, unknown> = {}) => ({ orgId, roomId: 'walnut', sourceKey: `manual:${title}`, title, owner, due: '2026-11-12', priority: 'normal', doneWhen: '', approval: '', status: 'open', history: [], ...extra });
    const rows = await db.insert(meetingActions).values([
      act(`Talk to ${first} about comps`, 'GM'),
      act('Count the walk-in twice a week', who),
      act('Fix the overtime before Sunday', 'GM', { sourceKey: 'finding:wc-ot', findingId: 'wc-ot' }),
      act('Call the linen supplier', 'GM'),
    ] as Any).returning({ id: meetingActions.id });
    ids = { named: rows[0]!.id, owned: rows[1]!.id, finding: rows[2]!.id, plain: rows[3]!.id };
    const d = deriveRoom((await loadDataset(db, orgId))!.ds, 'walnut');
    const before = await loadMeeting(db, viewer('gm'), 'walnut', NOW);
    expect(before.actions).toHaveLength(4);
    // The overtime move (one person's week) and the comps decision (which names who is past their limit) are both on it.
    agenda = buildAgenda(d, { sample: true, now: NOW, actions: before.actions.filter((a) => a.id !== ids.finding), hours: 5, dismissed: { 'wc-vendor': far, 'wc-benedict': far } });
    const item = (id: string) => agenda.items.find((x: Any) => x.id === id);
    expect(item('dec:wc-ot').title).toMatch(/Iris/);
    expect(item('dec:wc-comps').body).toMatch(/Dani K\./);
    const started = await startMeeting(db, viewer('gm'), { roomId: 'walnut', agenda, attendees: ['GM', who] }, NOW);
    liveId = started.live!.id;
    const accept = (st: Any, id: string) => setOutcome(st, item(id), { status: 'accepted', action: draftAction(item(id), { status: 'accepted' }, { now: NOW, owner: 'GM' }) }, NOW);
    let st = accept(accept(started.live!.state, 'dec:wc-ot'), 'dec:wc-comps');
    const other = agenda.items.find((x: Any) => x.id.startsWith('dec:') && !['dec:wc-ot', 'dec:wc-comps'].includes(x.id)) ?? item('fin');
    st = setOutcome(st, other, { status: 'deferred', reason: `${first} knows the rep` }, NOW);
    gmState = { ...st, notes: { fin: `${first} was out sick`, confirm: 'Next check Friday' } };
    await saveMeeting(db, viewer('gm'), { id: liveId, version: started.live!.version, state: gmState }, NOW);
    // From here the agenda and the state are the ones the server stored (the schema drops what it does not name).
    const asStored = (await loadMeeting(db, viewer('gm'), 'walnut', NOW)).live!;
    agenda = asStored.agenda;
    gmState = asStored.state;
    expect(gmState.notes.fin).toBe(`${first} was out sick`);

    for (const role of MANAGERS) {
      const m = await loadMeeting(db, viewer(role), 'walnut', NOW);
      expect(m.live!.agenda, role).toEqual(agenda);
      expect(m.live!.state, role).toEqual(gmState);
      expect(m.actions.map((a) => a.owner), role).toContain(who);
    }
    for (const role of REDUCED) {
      const m = await loadMeeting(db, viewer(role), 'walnut', NOW);
      clean(m, role);
      const seen = m.live!.agenda as Any;
      // The agenda keeps its length and order: the meeting's place is an index into it.
      expect(seen.items.map((x: Any) => x.id), role).toEqual(agenda.items.map((x: Any) => x.id));
      const mine = (id: string) => seen.items.find((x: Any) => x.id === id);
      expect(mine('dec:wc-ot'), role).toMatchObject({ held: true, options: ['discussed'], figures: [], mins: item('dec:wc-ot').mins });
      expect(mine('dec:wc-ot').action, role).toBeUndefined();
      // A decision the reduced room also builds is said in its words; its figures and its action stay.
      expect(mine('dec:wc-comps'), role).toMatchObject({ title: item('dec:wc-comps').title, figures: item('dec:wc-comps').figures, options: item('dec:wc-comps').options });
      expect(mine('dec:wc-comps').body, role).toMatch(/with someone past their own limit/);
      expect(mine(`follow:${ids.named}`), role).toMatchObject({ held: true });
      expect(mine(`follow:${ids.owned}`).body, role).toMatch(new RegExp(`^${OWNER_SAYS} · due 2026-11-12`));
      expect(mine(`follow:${ids.plain}`), role).toEqual(item(`follow:${ids.plain}`));
      expect(mine('fin'), role).toEqual(item('fin'));
      const state = m.live!.state as Any;
      expect(Object.keys(state.outcomes).sort(), role).toEqual(['dec:wc-comps', other.id].sort());
      expect(state.outcomes[other.id], role).toEqual({ status: 'deferred', at: gmState.outcomes[other.id].at });
      expect(state.notes, role).toEqual({ fin: NOTE_SAYS, confirm: 'Next check Friday' });
      expect(state.attendees, role).toEqual(['GM']);
      expect(state.events.map((e: Any) => e.item), role).toEqual(['dec:wc-comps', other.id]);
      // The follow-through list: the one-person actions are not on it, and a team member who owns one is not named.
      expect(m.actions.map((a) => [a.id, a.owner]).sort(), role).toEqual([[ids.owned, OWNER_SAYS], [ids.plain, 'GM']].sort());
      await expect(updateAction(db, viewer(role), { id: ids.named, patch: { status: 'done' } }, NOW), role).rejects.toThrow(/no such action/);
      await expect(updateAction(db, viewer(role), { id: ids.finding, patch: { status: 'done' } }, NOW), role).rejects.toThrow(/no such action/);
      const patched = await updateAction(db, viewer(role), { id: ids.plain, patch: { due: '2026-11-13' } }, NOW);
      clean(patched, role);
      expect(patched.actions.map((a) => a.id).sort(), role).toEqual([ids.owned, ids.plain].sort());
    }
  });

  it('a floor manager who picks the meeting up saves around what was held back, and finalizing keeps it', async () => {
    const seen = (await loadMeeting(db, viewer('floor'), 'walnut', LATER)).live!;
    expect(seen.canEdit).toBe(true);
    const other = Object.keys((seen.state as Any).outcomes).find((id) => id !== 'dec:wc-comps')!;
    // What a browser would send back: the state as given, a note of their own, a note typed over the placeholder,
    // themselves as an attendee, and a "decision" on the item they were not shown.
    const mine = { ...(seen.state as Any), i: 2, notes: { ...(seen.state as Any).notes, fin: 'Typed over', 'dec:wc-comps': 'Bar meeting Thursday' }, attendees: ['GM', 'Floor'], outcomes: { ...(seen.state as Any).outcomes, 'dec:wc-ot': { status: 'discussed', at: LATER.toISOString() } } };
    const saved = await saveMeeting(db, viewer('floor'), { id: liveId, version: seen.version, state: mine }, LATER);
    const kept = (await loadMeeting(db, viewer('gm'), 'walnut', LATER)).live!.state as Any;
    expect(kept.i).toBe(2);
    expect(kept.outcomes).toEqual(gmState.outcomes);
    expect(kept.notes).toEqual({ ...gmState.notes, 'dec:wc-comps': 'Bar meeting Thursday' });
    expect(kept.attendees.sort()).toEqual(['Floor', 'GM', who].sort());
    expect(kept.events).toEqual(gmState.events);
    // The floor manager finalizes with the state they hold: the reply is shaped, the record and the actions are whole.
    const done = await finalizeMeeting(db, viewer('floor'), { id: liveId, version: saved.version, state: mine }, new Date(LATER.getTime() + 60_000));
    clean(done, 'floor finalize');
    expect((done.record as Any).notes.map((n: Any) => n.item)).toEqual(['confirm', 'dec:wc-comps']);
    const full = (await loadMeeting(db, viewer('gm'), 'walnut', LATER)).history[0] as Any;
    expect(full.notes.map((n: Any) => n.note)).toContain(`${first} was out sick`);
    expect(full.attendees).toContain(who);
    expect(full.decisions.map((x: Any) => x.item)).toEqual(expect.arrayContaining(['dec:wc-ot', 'dec:wc-comps', other]));
    expect(full.decisions.find((x: Any) => x.item === other).reason).toBe(`${first} knows the rep`);
    const acts = await db.select().from(meetingActions).where(and(eq(meetingActions.orgId, orgId), eq(meetingActions.roomId, 'walnut'), eq(meetingActions.sourceKey, 'finding:wc-ot')));
    expect(acts).toHaveLength(1);
    expect(acts[0]).toMatchObject({ status: 'open', title: expect.stringMatching(/Iris/) });
    for (const role of REDUCED) {
      const m = await loadMeeting(db, viewer(role), 'walnut', LATER);
      clean(m, role);
      const rec = m.history[0] as Any;
      expect(rec.decisions.map((x: Any) => x.item), role).toEqual(['dec:wc-comps']);
      expect(rec.attendees.sort(), role).toEqual(['Floor', 'GM']);
      expect(rec.actions.some((a: Any) => a.findingId === 'wc-ot'), role).toBe(false);
      expect(m.actions.some((a) => a.findingId === 'wc-ot'), role).toBe(false);
    }
    // An older meeting kept as a plain log reads the same way.
    await db.insert(actions).values({ orgId, roomId: 'walnut', key: 'meeting', value: { log: [`${first}: voids 3x the room, written warning`, 'Patio heaters ordered'], at: '2026-10-01T17:00:00.000Z' }, summary: '', userId: null });
    for (const role of REDUCED) expect(((await loadMeeting(db, viewer(role), 'walnut', LATER)).history.find((h: Any) => h.legacy) as Any).log, role).toEqual(['Patio heaters ordered']);
    expect(((await loadMeeting(db, viewer('owner'), 'walnut', LATER)).history.find((h: Any) => h.legacy) as Any).log).toHaveLength(2);
  });
});

describe('Sous reads open meeting actions the way the meeting page hands them over', () => {
  it('a floor manager and an accountant are not told a one-person action, on any page or in an answer', async () => {
    // Walnut Creek's open actions from the meeting above: one names someone, one is the overtime finding, one is owned by a team member.
    const open = await db.select().from(meetingActions).where(and(eq(meetingActions.orgId, orgId), eq(meetingActions.roomId, 'walnut'), eq(meetingActions.status, 'open')));
    const named = open.find((a) => a.title === `Talk to ${first} about comps`)!;
    const ot = open.find((a) => a.findingId === 'wc-ot')!;
    expect(named && ot).toBeTruthy();
    const owned = open.find((a) => a.owner === who)!;
    const ask = (role: Role) => askSous(db, viewer(role), { roomId: 'walnut', question: 'What needs me before we open?' }, { fetchImpl: offline });
    const heard = async (role: Role) => JSON.stringify([await loadSous(db, viewer(role), 'walnut', { fetchImpl: offline, page: 'today' }), await loadSous(db, viewer(role), 'walnut', { fetchImpl: offline, page: 'meeting' }), await ask(role)]);
    /** One action past due at a time (the sample's today is in late October), so it is the one the day loop leads with. */
    const only = async (id: string) => {
      await db.update(meetingActions).set({ due: '2099-01-01' }).where(and(eq(meetingActions.orgId, orgId), eq(meetingActions.roomId, 'walnut')));
      await db.update(meetingActions).set({ due: '2026-10-20' }).where(eq(meetingActions.id, id));
    };
    for (const [a, words] of [[named, `Talk to ${first}`], [ot, ot.title]] as const) {
      await only(a.id);
      expect(await heard('gm'), words).toContain(a.title);
      for (const role of REDUCED) expect(await heard(role), `${role}: ${words}`).not.toContain(words);
    }
    // An action about nobody is still theirs to hear about; the team member who owns it is not named.
    await only(owned.id);
    expect(await heard('gm')).toContain(`${owned.title} (${who})`);
    for (const role of REDUCED) {
      const said = await heard(role);
      expect(said, role).toContain(`${owned.title} (${OWNER_SAYS})`);
      expect(said, role).not.toContain(`(${who})`);
      expect(said, role).not.toContain(`${who}’s`);
    }
  }, 120_000);
});

describe('This Week’s committed plan is shaped for the person reading it', () => {
  it('a one-person item, its dollars and its history line are not handed to a floor manager or an accountant, and their saves keep it', async () => {
    const mine = await weekSummary(db, viewer('owner'), 'walnut');
    const week = (mine.view as Any).period.start as string;
    const ranked = ((mine.view as Any).plan.ranked as Any[]).filter((c) => !c.blocked);
    const ot = ranked.find((c) => c.id === 'wc-ot');
    expect(ot.title).toMatch(/Iris/);
    const [a, b] = ranked.filter((c) => c.id !== 'wc-ot' && !/Iris|Dani/.test(JSON.stringify(c)));
    await commitWeekPlan(db, viewer('owner'), { roomId: 'walnut', week, items: [{ id: 'wc-ot', owner: 'GM', due: week }, { id: a.id, owner: who, due: week }] });
    const stored = async () => (await stored_('walnut')) as Any;
    const stored_ = (roomId: string) => db.select({ value: actions.value }).from(actions).where(and(eq(actions.orgId, orgId), eq(actions.roomId, roomId), eq(actions.key, 'week.plan'))).orderBy(desc(actions.at), desc(actions.id)).limit(1).then((r) => r[0]?.value);
    for (const role of MANAGERS) {
      const p = (await weekSummary(db, viewer(role), 'walnut')).plan as Any;
      expect(p.committed.items.map((i: Any) => [i.id, i.owner]), role).toEqual([['wc-ot', 'GM'], [a.id, who]]);
      expect(p.history[0].summary, role).toContain(ot.title);
    }
    for (const role of REDUCED) {
      const p = (await weekSummary(db, viewer(role), 'walnut')).plan as Any;
      expect(JSON.stringify(p), role).not.toContain('Iris');
      expect(JSON.stringify(p), role).not.toContain(first);
      expect(p.committed.items.map((i: Any) => [i.id, i.owner]), role).toEqual([[a.id, OWNER_SAYS]]);
      expect(p.items.map((i: Any) => i.id), role).toEqual([a.id]);
      expect(p.history.at(-1).summary, role).toBe('commit r1');
      // Moving their own item along keeps the held one; the held one is not theirs to move.
      await expect(updateWeekPlanItem(db, viewer(role), { roomId: 'walnut', week, id: 'wc-ot', status: 'dropped' }), role).rejects.toThrow(/isn’t in the plan/);
      const moved = await updateWeekPlanItem(db, viewer(role), { roomId: 'walnut', week, id: a.id, status: 'doing' });
      expect(JSON.stringify(moved), role).not.toContain('Iris');
      expect((await stored()).items.map((i: Any) => [i.id, i.status]), role).toEqual([['wc-ot', 'planned'], [a.id, 'doing']]);
      await updateWeekPlanItem(db, viewer(role), { roomId: 'walnut', week, id: a.id, status: 'planned' });
    }
    // A floor manager commits the plan again with another action: the held item stays in it, first.
    const again = await commitWeekPlan(db, viewer('floor'), { roomId: 'walnut', week, items: [{ id: b.id, owner: 'Floor', due: week }] });
    expect(JSON.stringify(again)).not.toContain('Iris');
    expect((again.plan as Any).committed.items.map((i: Any) => i.id)).toEqual([b.id]);
    expect((await stored()).items.map((i: Any) => i.id)).toEqual(['wc-ot', b.id]);
    expect((await stored()).items[0]).toMatchObject({ title: ot.title, owner: 'GM' });
    expect(((await weekSummary(db, viewer('gm'), 'walnut')).plan as Any).committed.items.map((i: Any) => i.id)).toEqual(['wc-ot', b.id]);
  }, 120_000);
});

describe('the other saved keys that carry people are shaped for the person reading them', () => {
  const at = '2026-12-01T12:00:00.000Z';
  const state = (role: Role) => loadActions(db, orgId, viewer(role).rooms, viewer(role).userId, role).then((a) => (a.walnut ?? {}) as Record<string, Any>);
  const latest = (key: string) => stored('walnut', key) as Promise<Any>;

  it('Labor’s marks, approvals for a person and a staffing change’s id with a name', async () => {
    const title = 'Move 4 hours off Iris’s week before Sunday';
    await saveAction(db, viewer('gm'), { roomId: 'walnut', key: 'labour.moves', value: { 'cand:wc-ot': { s: 'planned', at, t: title }, 'svc:tue': { s: 'skipped', at, t: 'Tuesday lunch: one fewer server' } }, summary: '' });
    const slug = who.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
    const shift = `shift:2026-12-05:dinner:end:server-${slug}-1700:2000`;
    const open = 'shift:2026-12-05:lunch:add:server-1100:1100';
    await saveAction(db, viewer('gm'), { roomId: 'walnut', key: 'approvals', value: { [`staff:${slug}:talk`]: { at }, [`staff:${slug}:comps`]: { at }, [shift]: { at }, [open]: { at }, 'wc-vendor': { at } }, summary: '' });
    await saveAction(db, viewer('gm'), { roomId: 'walnut', key: 'staffing.seen', value: { 'staff:2026-12-05:dinner': { title: `End ${who}’s shift at 8:00 pm, not 10:00 pm`, kind: 'end', version: '1', at, approvalId: shift } }, summary: '' });
    await saveAction(db, viewer('gm'), { roomId: 'walnut', key: 'service.night', value: { date: '2026-12-05', answer: 'yes', at: '17:00', approvalId: shift, past: [{ date: '2026-12-04', answer: 'yes', at: '17:00', approvalId: shift, when: at }] }, summary: '' });
    for (const role of MANAGERS) {
      const s = await state(role);
      expect(s['labour.moves']['cand:wc-ot'].t, role).toBe(title);
      expect(Object.keys(s.approvals), role).toHaveLength(5);
      expect(s['service.night'].approvalId, role).toBe(shift);
    }
    // A floor manager runs the schedule: the names on it stay; nothing about one person does.
    const floor = await state('floor');
    expect(Object.keys(floor['labour.moves'])).toEqual(['svc:tue']);
    expect(Object.keys(floor.approvals).sort()).toEqual([shift, open, 'wc-vendor'].sort());
    expect(floor['staffing.seen']['staff:2026-12-05:dinner'].approvalId).toBe(shift);
    expect(floor['service.night'].approvalId).toBe(shift);
    // An accountant gets no names at all.
    const books = await state('accountant');
    expect(Object.keys(books['labour.moves'])).toEqual(['svc:tue']);
    expect(Object.keys(books.approvals).sort()).toEqual([open, 'wc-vendor'].sort());
    expect(books['staffing.seen']).toEqual({});
    expect(books['service.night']).toEqual({ date: '2026-12-05', answer: 'yes', at: '17:00', past: [{ date: '2026-12-04', answer: 'yes', at: '17:00', when: at }] });
    for (const key of ['labour.moves', 'approvals', 'staffing.seen', 'service.night']) expect(JSON.stringify(books[key]), key).not.toMatch(new RegExp(`${slug}|${first}|Iris`));
    // A floor manager's whole-record saves keep what they were not given, and the reply is what a reload gives.
    const moves = await saveAction(db, viewer('floor'), { roomId: 'walnut', key: 'labour.moves', value: { 'svc:wed': { s: 'planned', at, t: 'Wednesday dinner' } }, summary: '' });
    expect(Object.keys(await latest('labour.moves')).sort()).toEqual(['cand:wc-ot', 'svc:wed']);
    expect((await latest('labour.moves'))['cand:wc-ot'].t).toBe(title);
    expect(moves.value).toEqual((await state('floor'))['labour.moves']);
    const ok = await saveAction(db, viewer('floor'), { roomId: 'walnut', key: 'approvals', value: { ...floor.approvals, 'wc-benedict': { at } }, summary: '' });
    expect(Object.keys(await latest('approvals'))).toHaveLength(6);
    expect(Object.keys(ok.value as object).some((k) => k.startsWith('staff:'))).toBe(false);
  });
});
