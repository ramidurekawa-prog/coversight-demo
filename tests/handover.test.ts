// B4.4: when a person is taken out of a group, or loses a room, the open work that names them as its owner
// does not stay with someone who can no longer act on it: it reads "no owner", says why, and the people
// who manage the group are told.
import { and, desc, eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';

import { deriveRoom } from '../lib/data/model.js';
import { buildAgenda, setOutcome, startState } from '../lib/data/page/meeting.js';
import { SEED } from '../lib/data/seed.js';
import type { Db } from '../server/db/client';
import { actions, auditLog, meetingActions, memberships, notifications, users } from '../server/db/schema';
import { UNOWNED_WHY } from '../server/handover';
import { listNotifications } from '../server/notify';
import { createSampleOrg } from '../server/org';
import { finalizeMeeting, loadMeeting, saveMeeting, startMeeting, updateAction } from '../server/page/meeting';
import { commitWeekPlan, weekSummary } from '../server/page/week';
import { removeMember, updateMember } from '../server/team';
import { freshDb } from './helpers/db';

const WEEK = new Date('2026-10-27T12:00:00Z');
let db: Db;
let orgId: string;
const owner = () => ({ orgId, userId: 'u1', role: 'owner' as const, rooms: null });
const gina = () => ({ orgId, userId: 'u2', role: 'gm' as const, rooms: ['oakland', 'berkeley'] });

const act = (roomId: string, sourceKey: string, own: string, status = 'open') => ({ orgId, roomId, sourceKey, title: `Do ${sourceKey}`, owner: own, due: '2026-11-13', status, createdBy: 'u1' });
const owners = async (roomId: string) => Object.fromEntries((await db.select().from(meetingActions).where(and(eq(meetingActions.orgId, orgId), eq(meetingActions.roomId, roomId)))).map((a) => [a.sourceKey, [a.owner, a.reason]]));
type PlanItem = { id: string; owner: string; status: string; unowned?: string };
const planItems = async (roomId: string) => ((await weekSummary(db, owner(), roomId, WEEK)).plan.items as PlanItem[]).map((i) => [i.id, i.owner, i.unowned ?? null]);

beforeEach(async () => {
  db = await freshDb();
  await db.insert(users).values([{ id: 'u1', name: 'Maria', email: 'm@x.co' }, { id: 'u2', name: 'Gina Park', email: 'g@x.co' }, { id: 'u3', name: 'Al', email: 'al@x.co' }]);
  orgId = (await createSampleOrg(db, { ownerId: 'u1' })).id;
  await db.insert(memberships).values({ orgId, userId: 'u2', role: 'gm', rooms: ['oakland', 'berkeley'] });
  await db.insert(meetingActions).values([
    act('oakland', 'feed:toast', 'Gina Park'),
    act('oakland', 'count:limes', '  gina park '), // typed by hand: the same person
    act('oakland', 'alarm:comps', 'Maria'),
    act('oakland', 'fin:2026-11-02', 'Gina Park', 'done'), // closed: the record of who did it stays
    act('berkeley', 'feed:7shifts', 'Gina Park'),
  ]);
  await commitWeekPlan(db, gina(), { roomId: 'oakland', week: '2026-10-19', items: [{ id: 'vendor', owner: 'Gina Park', due: '2026-10-30' }, { id: 'voids', owner: 'Maria', due: '2026-10-30' }] }, WEEK);
});

describe('open work owned by someone who can no longer act', () => {
  it('a person removed from the group: their open meeting actions and plan items read no owner, with the reason', async () => {
    await removeMember(db, owner(), 'u2');
    expect(await owners('oakland')).toEqual({
      'feed:toast': ['', UNOWNED_WHY], 'count:limes': ['', UNOWNED_WHY], 'alarm:comps': ['Maria', null], 'fin:2026-11-02': ['Gina Park', null],
    });
    expect(await owners('berkeley')).toEqual({ 'feed:7shifts': ['', UNOWNED_WHY] });
    // Still on the list everyone in the room reads, not gone.
    const seen = (await loadMeeting(db, owner(), 'oakland', WEEK)).actions.filter((a) => a.status === 'open').map((a) => [a.sourceKey, a.owner]);
    expect(seen).toEqual(expect.arrayContaining([['feed:toast', ''], ['count:limes', '']]));
    expect(await planItems('oakland')).toEqual([['vendor', '', UNOWNED_WHY], ['voids', 'Maria', null]]);
    // The plan is the same revision of the same week: nothing was re-decided, one line of history says what happened.
    const after = await weekSummary(db, owner(), 'oakland', WEEK);
    expect(after.plan.committed).toMatchObject({ week: '2026-10-19', revision: 1 });
    expect(after.plan.committedBy).toBe('Gina Park');
    expect(after.plan.history[0]!.summary).toBe('owner cleared on 1 action: their owner no longer has access');
    // Who it was is kept where the action's history is.
    const [row] = await db.select().from(meetingActions).where(and(eq(meetingActions.orgId, orgId), eq(meetingActions.sourceKey, 'feed:toast')));
    expect((row!.history as { event: string; detail?: string }[]).at(-1)).toMatchObject({ event: 'owner cleared: no longer has access', detail: 'Gina Park' });
  });

  it('tells the people who manage the group, once per room, with the counts; and logs it', async () => {
    await removeMember(db, owner(), 'u2');
    const notes = await db.select().from(notifications).where(and(eq(notifications.orgId, orgId), eq(notifications.kind, 'team.unowned'))).orderBy(notifications.roomId);
    expect(notes.map((n) => [n.roomId, n.title])).toEqual([
      ['berkeley', expect.stringMatching(/^Gina Park no longer has access to .+: 1 action needs a new owner$/)],
      ['oakland', expect.stringMatching(/^Gina Park no longer has access to .+: 3 actions need a new owner$/)],
    ]);
    expect(notes[1]!.body).toBe('2 from the weekly meeting and 1 in this week’s plan now show no owner. Nothing else about them changed.');
    // A note about the team is for the roles that manage the group (server/notify.ts): it names a person.
    expect((await listNotifications(db, owner())).items.filter((n) => n.kind === 'team.unowned')).toHaveLength(2);
    await db.insert(memberships).values({ orgId, userId: 'u3', role: 'floor', rooms: ['oakland'] });
    expect((await listNotifications(db, { orgId, userId: 'u3', role: 'floor', rooms: ['oakland'] })).items.filter((n) => n.kind === 'team.unowned')).toHaveLength(0);
    // Founder decision (c), 2026-12-08: the room's GM is told too, for their own room only; never the accountant.
    await db.insert(users).values({ id: 'u4', name: 'Gale', email: 'gale@x.co' });
    await db.insert(memberships).values({ orgId, userId: 'u4', role: 'gm', rooms: ['oakland'] });
    expect((await listNotifications(db, { orgId, userId: 'u4', role: 'gm', rooms: ['oakland'] })).items.filter((n) => n.kind === 'team.unowned').map((n) => n.roomId)).toEqual(['oakland']);
    expect((await listNotifications(db, { orgId, userId: 'u1', role: 'accountant', rooms: null })).items.filter((n) => n.kind === 'team.unowned')).toHaveLength(0);
    const [log] = await db.select().from(auditLog).where(and(eq(auditLog.orgId, orgId), eq(auditLog.action, 'member.items_unowned')));
    expect(log).toMatchObject({ userId: 'u1', detail: { userId: 'u2', rooms: { oakland: { actions: 2, plan: 1 }, berkeley: { actions: 1, plan: 0 } } } });
  });

  it('a person who loses one room keeps what they own in the rooms they still have', async () => {
    await updateMember(db, owner(), 'u2', { role: 'gm', rooms: ['berkeley'] });
    expect((await owners('oakland'))['feed:toast']).toEqual(['', UNOWNED_WHY]);
    expect(await owners('berkeley')).toEqual({ 'feed:7shifts': ['Gina Park', null] });
    expect(await planItems('oakland')).toEqual([['vendor', '', UNOWNED_WHY], ['voids', 'Maria', null]]);
    // A change that takes no room away changes nothing.
    await updateMember(db, owner(), 'u2', { role: 'regional', rooms: ['berkeley'] });
    expect(await owners('berkeley')).toEqual({ 'feed:7shifts': ['Gina Park', null] });
    expect(await db.select().from(notifications).where(and(eq(notifications.orgId, orgId), eq(notifications.kind, 'team.unowned')))).toHaveLength(1);
  });

  it('leaves the work alone when someone else in the group has the same name: it cannot tell whose it is', async () => {
    await db.update(users).set({ name: 'gina park' }).where(eq(users.id, 'u3'));
    await db.insert(memberships).values({ orgId, userId: 'u3', role: 'floor', rooms: ['oakland'] });
    await removeMember(db, owner(), 'u2');
    expect((await owners('oakland'))['feed:toast']).toEqual(['Gina Park', null]);
    expect(await planItems('oakland')).toEqual([['vendor', 'Gina Park', null], ['voids', 'Maria', null]]);
  });

  it('naming a new owner takes the reason away, and a new commit of the plan needs an owner for the item', async () => {
    await removeMember(db, owner(), 'u2');
    const [row] = await db.select().from(meetingActions).where(and(eq(meetingActions.orgId, orgId), eq(meetingActions.sourceKey, 'feed:toast')));
    expect(row!.reason).toBe(UNOWNED_WHY);
    await updateAction(db, owner(), { id: row!.id, patch: { owner: 'Maria' } }, WEEK);
    expect((await owners('oakland'))['feed:toast']).toEqual(['Maria', null]);
    await expect(commitWeekPlan(db, owner(), { roomId: 'oakland', week: '2026-10-19', items: [{ id: 'vendor', owner: '', due: '2026-10-30' }] }, WEEK)).rejects.toThrow(/Name who owns/);
    await commitWeekPlan(db, owner(), { roomId: 'oakland', week: '2026-10-19', items: [{ id: 'vendor', owner: 'Maria', due: '2026-10-30' }] }, WEEK);
    expect(await planItems('oakland')).toEqual([['vendor', 'Maria', null]]);
    const [last] = await db.select().from(actions).where(and(eq(actions.orgId, orgId), eq(actions.roomId, 'oakland'), eq(actions.key, 'week.plan'))).orderBy(desc(actions.at)).limit(1);
    expect(JSON.stringify(last!.value)).not.toContain('unowned');
  });

  // B4.4b review: the hand-over runs in a savepoint so a removal never fails because of it. When it cannot be done
  // it must not vanish into a server log: the record says so and the people who manage the group are told to look.
  it('a hand-over that cannot be done is not dropped: the removal stands, the record says so and the managers are told', async () => {
    // A stored plan this code cannot read (its items are not a list) stands in for any failure part-way.
    await db.insert(actions).values({ orgId, roomId: 'oakland', key: 'week.plan', value: { week: '2026-10-19', items: 'not a list' }, userId: 'u1', at: new Date(Date.now() + 60_000) });
    await removeMember(db, owner(), 'u2');
    expect(await db.select().from(memberships).where(and(eq(memberships.orgId, orgId), eq(memberships.userId, 'u2')))).toHaveLength(0);
    // Nothing was half done: the actions it had cleared before it failed are as they were.
    expect((await owners('oakland'))['feed:toast']).toEqual(['Gina Park', null]);
    const [log] = await db.select().from(auditLog).where(and(eq(auditLog.orgId, orgId), eq(auditLog.action, 'member.items_unowned_failed')));
    expect(log).toMatchObject({ userId: 'u1', detail: { userId: 'u2' } });
    const notes = (await listNotifications(db, owner())).items.filter((n) => n.kind === 'team.unowned');
    expect(notes).toHaveLength(1);
    expect(notes[0]!.title).toBe('Gina Park no longer has access, and their open actions still carry their name');
  });

  // Review of B4.4d: the hand-over clears the actions that are stored. A meeting that was live when the person was
  // removed still held their name in its state, and finalizing it wrote the name onto an open action.
  describe('a meeting that is live when the person loses access', () => {
    type Item = { id: string; title: string; action?: { sourceKey: string } };
    type St = ReturnType<typeof startState>;
    const START = new Date('2026-10-27T17:00:00Z');
    /** Start a meeting on Oakland, give the vendor finding to `name` and one other finding to Maria, run `during`, then finalize. */
    async function meetWith(name: string, during: () => Promise<unknown>) {
      const before = await loadMeeting(db, owner(), 'oakland', START);
      const agenda = buildAgenda(deriveRoom(SEED, 'oakland'), { sample: true, now: START, actions: before.actions }) as unknown as { items: Item[] };
      const live = (await startMeeting(db, owner(), { roomId: 'oakland', agenda, attendees: ['Maria'] }, START)).live!;
      const give = (st: St, itemId: string, who: string) => setOutcome(st, agenda.items.find((x) => x.id === itemId)!, { status: 'accepted', action: { title: agenda.items.find((x) => x.id === itemId)!.title, owner: who, due: '2026-11-13', priority: 'normal', doneWhen: 'Confirmed in writing', approval: 'None' } }, START) as St;
      const other = agenda.items.find((x) => x.id.startsWith('dec:') && x.id !== 'dec:vendor' && x.action)!;
      const state = give(give(live.state as St, 'dec:vendor', name), other.id, 'Maria');
      const saved = await saveMeeting(db, owner(), { id: live.id, version: live.version, state }, START);
      await during();
      await finalizeMeeting(db, owner(), { id: live.id, version: saved.version, state }, new Date(START.getTime() + 10 * 60_000));
      const rows = await db.select().from(meetingActions).where(and(eq(meetingActions.orgId, orgId), eq(meetingActions.meetingId, live.id)));
      return { vendor: rows.find((a) => a.sourceKey === 'finding:vendor')!, other: rows.find((a) => a.sourceKey === other.action!.sourceKey)! };
    }
    const notes = () => db.select().from(notifications).where(and(eq(notifications.orgId, orgId), eq(notifications.kind, 'team.unowned'), eq(notifications.roomId, 'oakland')));

    it('removed while the meeting was live: the action is written with no owner and the reason, and the managers are told', async () => {
      const { vendor, other } = await meetWith(' gina park', () => removeMember(db, owner(), 'u2'));
      expect([vendor.status, vendor.owner, vendor.reason]).toEqual(['open', '', UNOWNED_WHY]);
      expect((vendor.history as { event: string; detail?: string }[]).at(-1)).toMatchObject({ event: 'owner cleared: no longer has access', detail: 'gina park' });
      expect([other.owner, other.reason]).toEqual(['Maria', null]);
      // One notice from the removal (the stored actions and the plan), one from the meeting, in the hand-over's words.
      const said = (await notes()).map((n) => [n.title, n.body]);
      expect(said).toHaveLength(2);
      expect(said).toContainEqual([expect.stringMatching(/^Gina Park no longer has access to .+: 1 action needs a new owner$/), '1 from the weekly meeting now shows no owner. Nothing else about them changed.']);
      const logs = await db.select().from(auditLog).where(and(eq(auditLog.orgId, orgId), eq(auditLog.action, 'member.items_unowned')));
      expect(logs.map((l) => l.detail)).toContainEqual({ userId: 'u2', rooms: { oakland: { actions: 1, plan: 0 } } });
    });

    it('losing only this room while the meeting was live does the same', async () => {
      const { vendor } = await meetWith('Gina Park', () => updateMember(db, owner(), 'u2', { role: 'gm', rooms: ['berkeley'] }));
      expect([vendor.owner, vendor.reason]).toEqual(['', UNOWNED_WHY]);
    });

    it('someone who still has the room keeps the action, whatever else changed for them', async () => {
      const kept = await meetWith('Gina Park', () => updateMember(db, owner(), 'u2', { role: 'regional', rooms: ['oakland'] }));
      expect([kept.vendor.owner, kept.vendor.reason]).toEqual(['Gina Park', null]);
      expect(await notes()).toHaveLength(0);
    });

    // Review of B4.4: any change to a membership since the meeting started was read as "lost this room" when the
    // person does not have the room now, so someone who never had it was written as "no longer has access".
    it('someone who never had the room, and whose membership changed for another reason, is not written as having lost it', async () => {
      await db.insert(memberships).values({ orgId, userId: 'u3', role: 'gm', rooms: ['berkeley'] });
      const { vendor } = await meetWith('Al', () => updateMember(db, owner(), 'u3', { role: 'gm', rooms: ['berkeley', 'walnut'] }));
      expect([vendor.owner, vendor.reason]).toEqual(['Al', null]);
      expect((vendor.history as { event: string }[]).some((h) => /no longer has access/.test(h.event))).toBe(false);
      expect(await notes()).toHaveLength(0);
      expect(await db.select().from(auditLog).where(and(eq(auditLog.orgId, orgId), eq(auditLog.action, 'member.items_unowned')))).toHaveLength(0);
    });

    it('the room taken away in one change and something else changed after it is still a loss', async () => {
      const { vendor } = await meetWith('Gina Park', async () => {
        await updateMember(db, owner(), 'u2', { role: 'gm', rooms: ['berkeley'] });
        await updateMember(db, owner(), 'u2', { role: 'floor', rooms: ['berkeley'] });
      });
      expect([vendor.owner, vendor.reason]).toEqual(['', UNOWNED_WHY]);
    });

    it('a change recorded before the record said what the person had is read as before: it cannot be told, so the action is not left with them', async () => {
      await db.insert(memberships).values({ orgId, userId: 'u3', role: 'gm', rooms: ['berkeley'] });
      const { vendor } = await meetWith('Al', () => db.insert(auditLog).values({ orgId, userId: 'u1', action: 'member.updated', detail: { userId: 'u3', role: 'gm', rooms: ['berkeley'] }, at: new Date(START.getTime() + 60_000) }));
      expect([vendor.owner, vendor.reason]).toEqual(['', UNOWNED_WHY]);
    });

    it('a name someone else in the group also has is left alone, as the hand-over leaves it', async () => {
      await db.update(users).set({ name: 'gina park' }).where(eq(users.id, 'u3'));
      await db.insert(memberships).values({ orgId, userId: 'u3', role: 'floor', rooms: ['oakland'] });
      const { vendor } = await meetWith('Gina Park', () => removeMember(db, owner(), 'u2'));
      expect([vendor.owner, vendor.reason]).toEqual(['Gina Park', null]);
    });
  });
});
