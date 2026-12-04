// What is said about a real group's room on its own data, outside the pages:
// Sous, the day loop, the week, All rooms, the agent crew and the notes they
// send. With nothing entered, and with a first two weeks typed in, none of
// them may state something the room's own rows do not support: an "all
// clear", a "usual night", a "steady week" or the sample's own wording.
// (docs/release/RELEASE_RECORD.md, B3.1e6.)
import { beforeEach, describe, expect, it } from 'vitest';

import { openingChecks } from '../lib/ai/loop.js';
import { deriveRoom } from '../lib/data/model.js';
import { askSous } from '../server/ai/sous';
import { loadDataset } from '../server/dataset';
import type { Db } from '../server/db/client';
import { users } from '../server/db/schema';
import { commitChecked } from '../server/page/inputs';
import { createOwnOrg } from '../server/team';
import { freshDb } from './helpers/db';
import { DAYS, MENU } from './helpers/own-rooms.js';

let db: Db;
let owner: { orgId: string; userId: string; role: 'owner'; rooms: null };
/* Monday Nov 30 2026, 10 am in the room: the day after the last day typed in. */
const now = new Date('2026-11-30T18:00:00Z');
const offline = (async () => { throw new Error('offline'); }) as unknown as typeof fetch;
const R = 'harbor-grill';

beforeEach(async () => {
  db = await freshDb();
  await db.insert(users).values({ id: 'u1', name: 'Maria', email: 'maria@example.com' });
  const org = await createOwnOrg(db, 'u1', { name: 'Harbor Hospitality', rooms: [{ name: 'Harbor Grill', seats: 90 }] }, { blank: true });
  owner = { orgId: org.id, userId: 'u1', role: 'owner', rooms: null };
});

/** Two weeks of days and a two-dish menu, typed in on the Data page. */
const typeIn = async (days: unknown[] = DAYS) => {
  await commitChecked(db, owner, { roomId: R, kind: 'days', rows: days });
  await commitChecked(db, owner, { roomId: R, kind: 'recipes', rows: MENU });
};
const ask = async (question: string, page = 'today') => (await askSous(db, owner, { roomId: R, question, page }, { now, fetchImpl: offline })) as { text: string; short?: string; todo?: string | null };
/** The room as the model derives it from what the group has stored. */
const room = async () => deriveRoom((await loadDataset(db, owner.orgId))!.ds, R);

describe('“What needs me before we open?” on a room on its own data', () => {
  it('with nothing entered: says what it could not check, never that the day is staffed and the data current', async () => {
    const a = await ask('What needs me before we open?');
    expect(`${a.text} ${a.short}`).not.toMatch(/staffed to the forecast|data is current|Nothing to fix|Nothing is open from yesterday/);
    expect(a.text).toMatch(/no daily sales on file/);
    expect(a.short).toMatch(/could not check/);
    expect(a.todo).toMatch(/a day’s sales and covers/);
  });

  it('with two weeks typed in: still names the checks that wait on data', async () => {
    await typeIn();
    const a = await ask('What needs me before we open?');
    expect(`${a.text} ${a.short}`).not.toMatch(/staffed to the forecast|data is current/);
    expect(a.text).toMatch(/Covercast needs more days of sales/);
  });
});

describe('whether approved changes got made, on a room where nothing was ever approved', () => {
  it('is not said: “every change you approved has been made” needs a change that was approved', async () => {
    const d = await room();
    expect(openingChecks(d, { now: now.getTime(), tasks: [] }).map((c: { id: string }) => c.id)).not.toContain('follow');
    const a = await ask('What did we approve that never got done?');
    expect(`${a.text} ${a.short}`).not.toMatch(/Every change you approved has been made|Nothing approved is stuck/);
  });

  it('is said once a change was approved and the data confirms it', async () => {
    const d = await room();
    const done = { id: 't1', roomId: R, status: 'verified', title: 'Raise the burger', createdAt: '2026-11-20T18:00:00Z' };
    const c = openingChecks(d, { now: now.getTime(), tasks: [done] }).find((x: { id: string }) => x.id === 'follow');
    expect(c).toMatchObject({ status: 'clear', say: 'Every change you approved has been made.' });
    expect(c.text).toBe('Nothing approved is stuck waiting to be made, and 1 change is confirmed by the data.');
  });
});
