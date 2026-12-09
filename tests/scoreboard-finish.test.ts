// Over time's "Add to Today" on the server (PGlite): a change still costing money becomes one task, rebuilt from the
// room's own weeks as the server holds them, and refused when the data does not show it. A real group typed in by
// hand on the Data page (OWN_DATA_GROUPS's blank group).
import { beforeEach, describe, expect, it } from 'vitest';

import { loadDataset } from '../server/dataset';
import type { Db } from '../server/db/client';
import { users } from '../server/db/schema';
import { commitInput } from '../server/org';
import { createTask, listTasks } from '../server/tasks';
import { createOwnOrg } from '../server/team';
import { deriveRoom } from '../lib/data/model.js';
import { leaksOf, trendsCtx, trendsFor, trendsMoveId } from '../lib/data/page/trends.js';
import { freshDb } from './helpers/db';
import { scoreboardDays } from './helpers/scoreboard-days.js';

let db: Db;
let orgId: string;
const ROOM = 'harbor-grill';
const owner = () => ({ orgId, userId: 'u1', role: 'owner' as const, rooms: null });
const as = (role: 'accountant' | 'floor') => ({ orgId, userId: 'u1', role, rooms: null });

beforeEach(async () => {
  db = await freshDb();
  await db.insert(users).values({ id: 'u1', name: 'U', email: 'u@x.co' });
  orgId = (await createOwnOrg(db, 'u1', { name: 'Harbor Hospitality', rooms: [{ name: 'Harbor Grill', seats: 90 }] }, { blank: true })).id;
  await commitInput(db, { orgId, userId: 'u1', roomId: ROOM, kind: 'days', rows: scoreboardDays() });
});

/** The labor change as the server's own copy of the room reads it. */
async function laborChange() {
  const loaded = await loadDataset(db, orgId);
  const d = deriveRoom(loaded!.ds, ROOM);
  const t = trendsFor(d.hist.rows);
  const e = leaksOf(t, trendsCtx(d)).leaks.find((x: { s: { metric: string; ongoing: boolean } }) => x.s.metric === 'labour' && x.s.ongoing);
  return trendsMoveId(e.s, t.rows) as string;
}

describe('a change on Over time becomes one task', () => {
  it('is rebuilt on the server: its title and steps are the server’s, not the browser’s', async () => {
    const id = await laborChange();
    const task = await createTask(db, owner(), { roomId: ROOM, approvalId: id, title: 'Anything the browser says', system: 'Toast', diff: [['Labor cost', '$1', '$2']] });
    expect(task.title).toBe('Find out why labor cost moved the wrong way');
    expect(task.system).toBe('Over time');
    expect(task.steps[0]).toBe('Open Coversight → Scoreboard → Over time → What moved more than normal → this change → Show the weeks');
    expect(task.steps[1]).toMatch(/^Labor cost, \d+ weeks?: change “40\.0% against a usual 2[78]\.\d%” to “Check the schedule”$/);
    expect(task.steps.join(' ')).not.toMatch(/\$1|\$2/);
    // Added twice, it is still one piece of work.
    const again = await createTask(db, owner(), { roomId: ROOM, approvalId: id, title: 'x', system: 'Over time', diff: [] });
    expect(again.id).toBe(task.id);
    expect((await listTasks(db, orgId)).filter((t: { approvalId: string }) => t.approvalId === id)).toHaveLength(1);
  });

  it('is refused for a change the room’s weeks do not show', async () => {
    await expect(createTask(db, owner(), { roomId: ROOM, approvalId: 'trends:2026-01-05:labour', title: 'x', system: 'Over time', diff: [] })).rejects.toThrow(/no longer|not/i);
    // A good change has nothing to fix.
    await expect(createTask(db, owner(), { roomId: ROOM, approvalId: 'trends:2026-11-16:covers', title: 'x', system: 'Over time', diff: [] })).rejects.toThrow();
  });

  it('is refused for the accountant, who keeps the books and changes no room', async () => {
    const id = await laborChange();
    await expect(createTask(db, as('accountant'), { roomId: ROOM, approvalId: id, title: 'x', system: 'Over time', diff: [] })).rejects.toThrow();
  });
});
