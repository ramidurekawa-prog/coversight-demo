// Sixth review of B1.7 (2026-12-04). Founder's rule: floor managers keep names on the schedule only; nobody below
// GM, and no accountant, gets any person's sales, voids, comps or pay; an accountant gets no names.
//
// The earlier rounds held back the dataset, tasks, the notebook, the call log and the feed. This round is what was
// still handed over as stored, each reproduced here on the sample group before it was fixed (one describe each).
import { and, desc, eq } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';

import { SEED } from '../lib/data/seed.js';
import { loadActions, saveAction } from '../server/actions';
import { runSous, talkSous } from '../server/ai/sous';
import { loadDataset } from '../server/dataset';
import type { Db } from '../server/db/client';
import { actions, memberships, users } from '../server/db/schema';
import { peopleOf } from '../lib/data/people.js';
import { createSampleOrg } from '../server/org';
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
// eslint-disable-next-line @typescript-eslint/no-unused-vars
const given = async (role: Role, roomId: string, key: string) => ((await loadActions(db, orgId, viewer(role).rooms, viewer(role).userId, role))[roomId]?.[key]) as Any;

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
