// Review finding 2 (2026-12-04): reading the consultants' call log for a role that is not given people ran the
// model twice per room on every /api/state (6.5 s on the sample, 1 ms for an owner), and again on a floor
// manager's save. Each call now carries a `person` mark from when it was logged, and a read looks at the mark.
//
// The model's derive is counted here, not timed: a read or a floor manager's save must not call it at all.
import { and, desc, eq } from 'drizzle-orm';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const derives = vi.hoisted(() => ({ n: 0 }));
vi.mock('../lib/data/model.js', async (original) => {
  const real = await original<typeof import('../lib/data/model.js')>();
  return { ...real, deriveRoom: (...args: Parameters<typeof real.deriveRoom>) => { derives.n += 1; return real.deriveRoom(...args); } };
});

import { callAbout, markCalls, peopleOf } from '../lib/data/people.js';
import { SEED } from '../lib/data/seed.js';
import { ACTION_KEYS, loadActions, saveAction } from '../server/actions';
import { agentStatus, runAgents } from '../server/agents/service';
import { runSous, talkSous } from '../server/ai/sous';
import { loadDataset } from '../server/dataset';
import type { Db } from '../server/db/client';
import { actions, memberships, users } from '../server/db/schema';
import { createSampleOrg } from '../server/org';
import { freshDb } from './helpers/db';
import { unlocked } from './helpers/unlocked';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;
type Role = 'owner' | 'gm' | 'floor' | 'accountant';
const ROOMS = Object.keys(SEED.rooms);
const offline = (async () => { throw new Error('offline'); }) as unknown as typeof fetch;

let db: Db;
let orgId: string;
/** The log the nightly job left, per room: every call marked. */
let nightly: Record<string, Any[]>;
const viewer = (role: Role) => ({ orgId, userId: { owner: 'u1', gm: 'u2', floor: 'u3', accountant: 'u4' }[role], role, rooms: role === 'owner' || role === 'accountant' ? null : ROOMS });
const stored = async (roomId: string) => {
  const [row] = await db.select({ value: actions.value }).from(actions).where(and(eq(actions.orgId, orgId), eq(actions.roomId, roomId), eq(actions.key, 'sous.calls'))).orderBy(desc(actions.at), desc(actions.id)).limit(1);
  return (row?.value ?? []) as Any[];
};
const put = (roomId: string, value: Any[]) => db.insert(actions).values({ orgId, roomId, key: 'sous.calls', value, summary: '', userId: null });
const given = async (role: Role, roomId: string) => ((await loadActions(db, orgId, viewer(role).rooms, viewer(role).userId, role))[roomId]?.['sous.calls'] ?? []) as Any[];
const unmark = (log: Any[]) => log.map(({ person: _p, ...c }) => { void _p; return c; });

beforeAll(async () => {
  db = await freshDb();
  await db.insert(users).values([{ id: 'u1', name: 'Owner', email: 'o@example.com' }, { id: 'u2', name: 'GM', email: 'g@example.com' }, { id: 'u3', name: 'Floor', email: 'f@example.com' }, { id: 'u4', name: 'Books', email: 'b@example.com' }]);
  orgId = (await createSampleOrg(db, { ownerId: 'u1' })).id;
  await db.insert(memberships).values([{ orgId, userId: 'u2', role: 'gm', rooms: ROOMS }, { orgId, userId: 'u3', role: 'floor', rooms: ROOMS }, { orgId, userId: 'u4', role: 'accountant', rooms: null }]);
  await runSous(db, orgId, { fetchImpl: offline });
  nightly = Object.fromEntries(await Promise.all(ROOMS.map(async (r) => [r, await stored(r)])));
}, 120_000);

beforeEach(async () => {
  // Each test starts from the log the nightly job left.
  for (const r of ROOMS) if (JSON.stringify(await stored(r)) !== JSON.stringify(nightly[r])) await put(r, nightly[r]!);
  derives.n = 0;
});

describe('the call log is marked where it is logged and read by the mark', () => {
  it('the nightly job marks every call: the ones that name someone and the ones only the room with its people offers', () => {
    for (const r of ROOMS) {
      expect(nightly[r]!.length, r).toBeGreaterThan(5);
      expect(nightly[r]!.every((c) => typeof c.person === 'boolean'), r).toBe(true);
      const about = nightly[r]!.filter((c) => c.person);
      expect(about.length, r).toBeGreaterThan(0);
      expect(about.length, r).toBeLessThan(nightly[r]!.length / 2);
      // The overtime call names whose week it is; every room has one.
      expect(about.some((c) => /^Move \d+ hours off \p{Lu}\p{L}+’s week/u.test(c.title)), r).toBe(true);
    }
    // A register pattern is about one person and names them and the pattern (sim-user #56): only the two rooms say it.
    const register = Object.values(nightly).flat().filter((c) => /^do:register:/.test(c.id));
    expect(register.length).toBeGreaterThan(0);
    expect(register.every((c) => c.person === true && /^Look at \p{Lu}[\p{L}. ]+’s (cancelled orders|comps|discounts) before talking to them$/u.test(c.title))).toBe(true);
    expect('person' in (ACTION_KEYS['sous.calls'].schema.parse(nightly.walnut) as Any[])[0]).toBe(true);
  });

  it('a floor manager and an accountant read the log without deriving a room, and get exactly the calls not about one person', async () => {
    const owner = await loadActions(db, orgId, null, 'u1', 'owner');
    expect(derives.n).toBe(0);
    for (const role of ['floor', 'accountant'] as Role[]) {
      const got = await loadActions(db, orgId, viewer(role).rooms, viewer(role).userId, role);
      // The count, not the clock: no room is derived to read the log.
      expect(derives.n, role).toBe(0);
      for (const r of ROOMS) {
        expect(owner[r]!['sous.calls'], r).toEqual(nightly[r]);
        expect(got[r]!['sous.calls'], `${role} ${r}`).toEqual(nightly[r]!.filter((c) => !c.person));
      }
    }
  });

  it('a floor manager’s save derives nothing, keeps the calls it was not given and cannot set a mark', async () => {
    const seen = await given('floor', 'walnut');
    const held = nightly.walnut!.filter((c) => c.person);
    const more = { id: 'do:walk-in-count', topic: 'stock', title: 'Count the walk-in twice a week', at: new Date().toISOString() };
    derives.n = 0;
    // A mark sent by the browser is not taken: not on a new call, not on a call it was given, not under a held-back id.
    await saveAction(db, viewer('floor'), { roomId: 'walnut', key: 'sous.calls', value: [{ ...more, person: true }, { ...held[0], title: 'Mine now', person: false }, ...seen.map((c) => ({ ...c, person: true }))], summary: '' });
    expect(derives.n).toBe(0);
    const after = await stored('walnut');
    expect(after[0]).toEqual(more);
    for (const c of nightly.walnut!) expect(after).toContainEqual(c);
    expect(after).toHaveLength(nightly.walnut!.length + 1);
    // The new call is the floor manager's own words, with no mark until the nightly job: it is given back, the held ones are not.
    const again = await given('floor', 'walnut');
    expect(derives.n).toBe(0);
    expect(again).toEqual([more, ...seen]);
  });

  it('a floor manager cannot reword a call it was given: the stored words and mark stand', async () => {
    const seen = await given('floor', 'walnut');
    const target = seen.find((c) => c.person === false)!;
    const person = (peopleOf((await loadDataset(db, orgId))!.ds.rooms.walnut) as string[])[0]!;
    await saveAction(db, viewer('floor'), { roomId: 'walnut', key: 'sous.calls', value: seen.map((c) => (c.id === target.id ? { ...c, title: `Move 4 hours off ${person}’s week`, value: '$120/wk' } : c)), summary: '' });
    expect((await stored('walnut')).find((c) => c.id === target.id)).toEqual(target);
    expect(JSON.stringify(await given('accountant', 'walnut'))).not.toContain(person);
  });

  it('someone who is given people logging a new call has it marked then; a save that adds nothing derives nothing', async () => {
    // The same log back, with every mark flipped by the browser: stored marks stand, and nothing is derived.
    await saveAction(db, viewer('gm'), { roomId: 'walnut', key: 'sous.calls', value: nightly.walnut!.map((c) => ({ ...c, person: !c.person })), summary: '' });
    expect(derives.n).toBe(0);
    expect(await stored('walnut')).toEqual(nightly.walnut);
    // The log with its one-person calls not yet in it (a new day's data), sent by a GM's browser with no marks at all.
    const about = nightly.walnut!.filter((c) => c.person);
    await put('walnut', nightly.walnut!.filter((c) => !c.person));
    await saveAction(db, viewer('gm'), { roomId: 'walnut', key: 'sous.calls', value: unmark(nightly.walnut!), summary: 'Logged consultant calls' });
    expect(derives.n).toBeGreaterThan(0);
    expect(await stored('walnut')).toEqual(nightly.walnut);
    derives.n = 0;
    expect(await given('floor', 'walnut')).toEqual(nightly.walnut!.filter((c) => !c.person));
    expect((await given('accountant', 'walnut')).some((c) => about.some((a) => a.id === c.id))).toBe(false);
    expect(derives.n).toBe(0);
  });

  it('a log stored before calls were marked is read by its words with no derive, and the nightly job marks it', async () => {
    for (const r of ROOMS) await put(r, unmark(nightly[r]!));
    // A room the dataset does not hold: who it names cannot be read, so nothing in its log is handed over.
    await put('ghost', [{ id: 'do:plan:x', topic: 'labor', title: 'Trim Tuesday close', at: '2026-10-27T12:00:00.000Z' }, { id: 'do:plan:y', topic: 'labor', title: 'Marked as about nobody', at: '2026-10-27T12:00:00.000Z', person: false }]);
    derives.n = 0;
    for (const role of ['floor', 'accountant'] as Role[]) {
      for (const r of ROOMS) {
        const got = await given(role, r);
        // Every call that names someone is held back; a call that names nobody is read as not about a person until it is marked.
        const named = nightly[r]!.filter((c) => /^(Move \d+ hours off|Look at \p{Lu}[\p{L}. ]+’s )/u.test(c.title));
        expect(named.length, r).toBeGreaterThan(0);
        expect(got, `${role} ${r}`).toEqual(unmark(nightly[r]!).filter((c) => !named.some((n) => n.id === c.id)));
      }
    }
    expect(((await loadActions(db, orgId, null, 'u4', 'accountant')).ghost?.['sous.calls'] as Any[]).map((c) => c.id)).toEqual(['do:plan:y']);
    expect(derives.n).toBe(0);
    await unlocked(db, actions, () => db.delete(actions).where(and(eq(actions.orgId, orgId), eq(actions.roomId, 'ghost'))));
    // The next nightly run logs nothing new and marks every call as it would have been marked when logged.
    await runSous(db, orgId, { fetchImpl: offline });
    for (const r of ROOMS) expect(await stored(r), r).toEqual(nightly[r]);
    // A second run changes nothing, so it stores nothing.
    const rows = async () => (await db.select({ id: actions.id }).from(actions).where(and(eq(actions.orgId, orgId), eq(actions.key, 'sous.calls')))).length;
    const before = await rows();
    await runSous(db, orgId, { fetchImpl: offline });
    expect(await rows()).toBe(before);
  }, 120_000);

  it('the crew’s status for a floor manager derives each room at most once as stored and once reduced, per request', async () => {
    expect((await runAgents(db, orgId, { fetchImpl: offline })).ok).toBe(true);
    derives.n = 0;
    const owner = await agentStatus(db, orgId, null, 'owner');
    expect(derives.n).toBe(0);
    const floor = await agentStatus(db, orgId, ROOMS, 'floor');
    // Proposals and hand-offs carry no mark, so the two rooms are compared; each is derived once however many lines ask.
    expect(floor.proposals.length).toBeGreaterThan(0);
    expect(floor.proposals.length).toBeLessThan(owner.proposals.length);
    expect(derives.n).toBeGreaterThan(0);
    expect(derives.n).toBeLessThanOrEqual(2 * ROOMS.length);
  }, 120_000);

  // Review finding 2 (fourth review, 2026-12-04): a call logged by a conversation ("Have a private word with the
  // bartender", with that person's excess comps as its value) names nobody and carried no mark, so it was given to a
  // floor manager and an accountant, and the nightly job then marked it "not about a person" (the room builds no talk: id).
  it('a conversation’s call about one person is marked where it is logged, and the nightly job leaves the mark', async () => {
    const talk = async (role: Role, room: string, page: string, want: string) => {
      const say = (body: Record<string, unknown>) => talkSous(db, viewer(role), { roomId: room, page, ...body }, { fetchImpl: offline }) as Promise<Any>;
      await say({ reset: true });
      let t = await say({ text: page === 'controls' ? 'Who is giving away too many comps?' : 'How can I save money on purchasing?' });
      for (let i = 0; i < 10 && t.turn.stage !== 'plan'; i++) t = await say(t.turn.stage === 'options' ? { pick: (t.turn.options.find((o: Any) => o.id === want) ?? t.turn.options[0]).id } : { answer: t.turn.ask.answers[0].id });
      expect(t.turn.stage, `${role} ${room} ${page}`).toBe('plan');
      return t;
    };
    // A GM talks comps through in Walnut Creek and picks the private word: one person's register pattern, by their job.
    const plan = await talk('gm', 'walnut', 'controls', 'talk');
    expect(plan.turn.chosen).toBe('talk');
    const word = (await stored('walnut')).find((c) => c.id === 'talk:controls:talk');
    expect(word).toMatchObject({ title: expect.stringMatching(/^Have a private word with the /), value: expect.stringMatching(/^\$\d/), person: true });
    // The same GM's purchasing choice in Oakland is about a supplier: marked as about nobody, and given to everyone.
    await talk('gm', 'oakland', 'purchasing', 'ask-back');
    const supplier = (await stored('oakland')).find((c) => c.id.startsWith('talk:purchasing:'));
    expect(supplier).toMatchObject({ person: false });
    derives.n = 0;
    for (const role of ['floor', 'accountant'] as Role[]) {
      expect((await given(role, 'walnut')).some((c) => c.id === 'talk:controls:talk'), role).toBe(false);
      expect(await given(role, 'oakland'), role).toContainEqual(supplier);
    }
    expect(await given('gm', 'walnut')).toContainEqual(word);
    expect(derives.n).toBe(0);
    // The nightly job builds no talk: id. It leaves the mark the call was logged with.
    await runSous(db, orgId, { fetchImpl: offline });
    expect((await stored('walnut')).find((c) => c.id === 'talk:controls:talk')).toEqual(word);
    expect((await stored('oakland')).find((c) => c.id === supplier.id)).toEqual(supplier);
    // One logged before conversations marked their calls has no mark: it is held back as it is, with no derive,
    // and the nightly job does not mark it "about nobody" (it cannot tell).
    const { person: _p, ...old } = word;
    void _p;
    await put('walnut', (await stored('walnut')).map((c) => (c.id === old.id ? old : c)));
    derives.n = 0;
    for (const role of ['floor', 'accountant'] as Role[]) expect((await given(role, 'walnut')).some((c) => c.id === old.id), role).toBe(false);
    expect(derives.n).toBe(0);
    await runSous(db, orgId, { fetchImpl: offline });
    expect((await stored('walnut')).find((c) => c.id === old.id)).toEqual(old);
    for (const role of ['floor', 'accountant'] as Role[]) expect((await given(role, 'walnut')).some((c) => c.id === old.id), role).toBe(false);
    // A floor manager's own conversation is from the room without its people: its call is marked as about nobody.
    await talk('floor', 'walnut', 'controls', 'policy');
    const mine = (await stored('walnut')).find((c) => /^talk:controls:(add-data|policy)$/.test(c.id));
    expect(mine).toMatchObject({ person: false });
    expect(await given('accountant', 'walnut')).toContainEqual(mine);
  }, 120_000);

  it('the two rules, on their own (pure)', async () => {
    const people = peopleOf((await loadDataset(db, orgId))!.ds.rooms.walnut) as string[];
    const first = people[0]!.split(' ')[0]!;
    const call = (id: string, title: string, extra: Record<string, unknown> = {}) => ({ id, topic: 'labor', title, at: '2026-10-27T12:00:00.000Z', ...extra });
    // Read: the mark decides; with none, the words; with nothing to read them against, held back.
    expect(callAbout(call('a', `Ask ${first} about Tuesday`, { person: false }), people)).toBe(false);
    expect(callAbout(call('a', 'Trim Tuesday close', { person: true }), people)).toBe(true);
    expect(callAbout(call('a', `Ask ${first} about Tuesday`), people)).toBe(true);
    expect(callAbout(call('a', 'Trim Tuesday close'), people)).toBe(false);
    expect(callAbout(call('a', 'Trim Tuesday close'), null)).toBe(true);
    expect(callAbout({ id: 'a' }, people)).toBe(true);
    // A server called Don does not make “don’t” a name; “Don’s” still is one.
    expect(callAbout(call('a', 'Clock-ins don’t match yet'), ['Don'])).toBe(false);
    expect(callAbout(call('a', 'Trim Don’s Tuesday'), ['Don'])).toBe(true);
    // Mark: named, or offered only with people; a call the data no longer builds keeps its mark; `only` leaves the rest alone.
    const log = [call('named', `Ask ${first} about Tuesday`), call('full-only', 'Look at one person’s register pattern'), call('both', 'Trim Tuesday close'), call('gone-marked', 'An old one', { person: true }), call('gone', 'Another old one')];
    const ids = { fullIds: new Set(['named', 'full-only', 'both']), seenIds: new Set(['named', 'both']), people };
    expect((markCalls(log, ids) as Any[]).map((c) => c.person)).toEqual([true, true, false, true, false]);
    expect((markCalls(log, { ...ids, only: new Set(['both']) }) as Any[]).map((c) => c.person)).toEqual([undefined, undefined, false, true, undefined]);
    const marked = markCalls(log, ids);
    expect(markCalls(marked, ids)).toBe(marked);
    // A conversation's call (talk:…) is one the room never builds: it keeps the mark it was logged with, and with
    // none it is left with none and held back, whoever the room names.
    const said = [call('talk:controls:talk', 'Have a private word with the server'), call('talk:controls:talk2', 'Have a private word with the server', { person: true }), call('talk:purchasing:ask-back', 'Ask for the old price back', { person: false })];
    expect(markCalls(said, ids)).toBe(said);
    expect(said.map((c) => callAbout(c, people))).toEqual([true, true, false]);
    expect(callAbout(said[0], [])).toBe(true);
  });
});
