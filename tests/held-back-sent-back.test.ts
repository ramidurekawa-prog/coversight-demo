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
import { EVENT_SAYS, loadActions, saveAction } from '../server/actions';
import { loadDataset } from '../server/dataset';
import type { Db } from '../server/db/client';
import { actions, meetingActions, memberships, users } from '../server/db/schema';
import { peopleOf } from '../lib/data/people.js';
import { createSampleOrg } from '../server/org';
import { commitWeekPlan, updateWeekPlanItem, weekSummary } from '../server/page/week';
import { finalizeMeeting, loadMeeting, mergeState, NOTE_SAYS, OWNER_SAYS, saveMeeting, startMeeting, updateAction } from '../server/page/meeting';
import { deriveRoom } from '../lib/data/model.js';
import { buildAgenda, finalizeProblems, setOutcome } from '../lib/data/page/meeting.js';
import { freshDb } from './helpers/db';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;
type Role = 'owner' | 'admin' | 'regional' | 'gm' | 'floor' | 'accountant';
const ROOMS = Object.keys(SEED.rooms);
const MANAGERS: Role[] = ['owner', 'admin', 'regional', 'gm'];
const REDUCED: Role[] = ['floor', 'accountant'];
const REASON_SAYS = 'A manager gave a reason here that your role is not shown. It is kept.';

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
const put = (roomId: string, key: string, value: Any, at?: Date) => db.insert(actions).values({ orgId, roomId, key, value, summary: '', userId: null, ...(at ? { at } : {}) });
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
});
