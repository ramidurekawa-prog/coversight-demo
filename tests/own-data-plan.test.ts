// The dry run for moving real groups onto only their own data (B3.1g). It must
// write nothing, leave the sample alone, and say plainly what a group shows
// today that is the sample's.
import { beforeEach, describe, expect, it } from 'vitest';

import { SEED } from '../lib/data/seed.js';
import type { Db } from '../server/db/client';
import { auditLog, inputs, orgs, roomData, rooms, users } from '../server/db/schema';
import { ownDataPlan } from '../server/own-data';
import { commitChecked } from '../server/page/inputs';
import { createOwnOrg } from '../server/team';
import { freshDb } from './helpers/db';
import { DAYS, MENU } from './helpers/own-rooms.js';

let db: Db;
const snapshot = async () => JSON.stringify({ o: await db.select().from(orgs), r: await db.select().from(rooms), d: await db.select().from(roomData), i: await db.select().from(inputs), a: await db.select().from(auditLog) });
const group = { name: 'Harbor Hospitality', rooms: [{ name: 'Harbor Grill', seats: 90 }] };
const seedDishes = (Object.values((SEED as unknown as { rooms: Record<string, { menu: unknown[] }> }).rooms)[0]!).menu.length;

beforeEach(async () => {
  db = await freshDb();
  await db.insert(users).values({ id: 'u1', name: 'Maria', email: 'maria@example.com' });
});

describe('the dry run for real groups', () => {
  it('writes nothing', async () => {
    await createOwnOrg(db, 'u1', group);
    const before = await snapshot();
    const plan = await ownDataPlan(db);
    expect(plan).toMatchObject({ dryRun: true, wrote: 0 });
    expect(await snapshot()).toBe(before);
  });

  it('a group created the old way with nothing entered: everything it shows is the sample’s, and would be empty', async () => {
    await createOwnOrg(db, 'u1', group);
    const plan = await ownDataPlan(db);
    expect(plan).toMatchObject({ realGroups: 1, toChange: 1 });
    const room = plan.groups[0]!.rooms[0]!;
    expect(room).toMatchObject({ name: 'Harbor Grill', nothingEntered: true, entered: {}, error: null });
    expect(room.showsNow!.dishes).toBe(seedDishes);
    expect(room.showsNow!.team).toBeGreaterThan(0);
    expect(room.wouldShow).toEqual({ weeks: 0, weekSales: null, weekFood: null, weekLabor: null, dishes: 0, team: 0, invoiceItems: 0 });
  });

  it('what the group entered is kept: its own weeks and menu, and nothing else', async () => {
    const org = await createOwnOrg(db, 'u1', group);
    const owner = { orgId: org.id, userId: 'u1', role: 'owner' as const, rooms: null };
    await commitChecked(db, owner, { roomId: 'harbor-grill', kind: 'days', rows: DAYS });
    // On a group stored as a copy of the sample, the sample's menu is what a first menu is checked against (F28), so it asks to confirm.
    await expect(commitChecked(db, owner, { roomId: 'harbor-grill', kind: 'recipes', rows: MENU })).rejects.toThrow(/Needs your confirmation/);
    await commitChecked(db, owner, { roomId: 'harbor-grill', kind: 'recipes', rows: MENU, confirm: true });
    const room = (await ownDataPlan(db)).groups[0]!.rooms[0]!;
    expect(room.entered).toEqual({ days: 14, recipes: 2 });
    expect(room.nothingEntered).toBe(false);
    expect(room.wouldShow).toMatchObject({ weeks: 2, weekSales: 8400, weekLabor: 2100, dishes: 2, team: 0, invoiceItems: 0 });
  });

  it('a group already on its own data needs no change, and sample groups are not listed', async () => {
    await createOwnOrg(db, 'u1', group, { blank: true });
    await db.insert(orgs).values({ name: 'Rosewood (sample)', sample: true, meta: {} });
    const plan = await ownDataPlan(db);
    expect(plan).toMatchObject({ realGroups: 1, toChange: 0 });
    expect(plan.groups[0]).toMatchObject({ alreadyOnOwnData: true });
    expect(plan.groups[0]!.rooms[0]!.showsNow).toEqual(plan.groups[0]!.rooms[0]!.wouldShow);
  });
});
