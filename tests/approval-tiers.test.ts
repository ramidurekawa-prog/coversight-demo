// Who may approve a change, by the lever it pulls (lib/auth/roles.js approvalPermission). A change to who works when or
// to what guests pay is a manager's, under every screen's id for it; the rest is anyone who works the room.
import { beforeEach, describe, expect, it } from 'vitest';

import { LEVER_APPROVAL, PERMISSIONS, approvalPermission, can } from '../lib/auth/roles.js';
import type { Db } from '../server/db/client';
import { tasks, users } from '../server/db/schema';
import { createSampleOrg } from '../server/org';
import { saveAction } from '../server/actions';
import { createOwnOrg } from '../server/team';
import { rooms } from '../server/db/schema';
import { eq } from 'drizzle-orm';
import { SEED } from '../lib/data/seed.js';
import { dealTask } from '../lib/data/page/menu-deals.js';
import { CHECK_FIRST, createTask, PRICE_APPROVAL_REFUSAL, recheckOpen, STAFFING_APPROVAL_REFUSAL } from '../server/tasks';
import { notifications } from '../server/db/schema';
import { freshDb } from './helpers/db';

describe('the approval tier of each change', () => {
  it('reads the id first, then the lever of the finding behind it', () => {
    expect(approvalPermission('shift:2026-10-27:dinner:end:x')).toBe('staffing.approve');
    expect(approvalPermission('cut:2026-10-27:20:30')).toBe('staffing.approve');
    expect(approvalPermission('tue-cut')).toBe('staffing.approve');
    expect(approvalPermission('price:ribeye:44')).toBe('price.approve');
    expect(approvalPermission('deal:deal-abc')).toBe('price.approve');
    expect(approvalPermission('delivery-markup')).toBe('price.approve');
    expect(approvalPermission('agent:satpeak', 'Labour')).toBe('staffing.approve');
    expect(approvalPermission('menu:bk-mix', 'Menu')).toBe('price.approve');
    expect(approvalPermission('lever:vendor', 'Purchasing')).toBe('room.write');
    expect(approvalPermission('void-reason', 'Controls')).toBe('room.write');
    expect(approvalPermission('kitchen:oakland:grill:frisat:19-20')).toBe('room.write');
    expect(approvalPermission('agent:x', 'Unknown')).toBe('room.write');
  });

  it('every lever names a permission that exists, and the manager tiers leave out the floor manager and the accountant', () => {
    for (const p of Object.values(LEVER_APPROVAL)) expect(Object.keys(PERMISSIONS)).toContain(p);
    for (const p of ['staffing.approve', 'price.approve']) {
      expect(can('floor', p)).toBe(false);
      expect(can('accountant', p)).toBe(false);
      for (const r of ['owner', 'admin', 'regional', 'gm']) expect(can(r, p)).toBe(true);
    }
  });
});

describe('on the server', () => {
  let db: Db;
  let orgId: string;
  const floor = () => ({ orgId, userId: 'u3', role: 'floor' as const, rooms: ['oakland', 'walnut'] });
  const gm = () => ({ orgId, userId: 'u1', role: 'gm' as const, rooms: ['oakland', 'walnut'] });
  const ask = (roomId: string, approvalId: string) => ({ roomId, approvalId, title: 'x', system: 'Anywhere', diff: [] as [string, string, string][] });
  beforeEach(async () => {
    db = await freshDb();
    await db.insert(users).values([{ id: 'u1', name: 'U', email: 'u@x.co' }, { id: 'u3', name: 'F', email: 'f@x.co' }]);
    orgId = (await createSampleOrg(db, { ownerId: 'u1' })).id;
  });

  it('a floor manager may not approve a staffing or price finding under any screen’s id; a GM may', async () => {
    await expect(createTask(db, floor(), ask('oakland', 'agent:satpeak'))).rejects.toThrow(STAFFING_APPROVAL_REFUSAL);
    await expect(createTask(db, floor(), ask('oakland', 'lever:satpeak'))).rejects.toThrow(STAFFING_APPROVAL_REFUSAL);
    await expect(createTask(db, floor(), ask('oakland', 'agent:ribeye'))).rejects.toThrow(PRICE_APPROVAL_REFUSAL);
    await expect(createTask(db, floor(), ask('walnut', 'delivery-markup'))).rejects.toThrow(PRICE_APPROVAL_REFUSAL);
    expect(await db.select().from(tasks)).toHaveLength(0);
    const made = await createTask(db, gm(), ask('oakland', 'agent:satpeak'));
    expect(made.approvalId).toBe('agent:satpeak');
    // The GM's task is not handed to the floor manager under another screen's id either.
    await expect(createTask(db, floor(), ask('oakland', 'lever:satpeak'))).rejects.toThrow(STAFFING_APPROVAL_REFUSAL);
  });

  it('a floor manager still approves suppliers, giveaway rules, the kitchen and the floor', async () => {
    expect((await createTask(db, floor(), ask('oakland', 'agent:vendor'))).approvalId).toBe('agent:vendor');
    expect((await createTask(db, floor(), ask('oakland', 'agent:grill'))).approvalId).toBe('agent:grill');
    expect((await createTask(db, floor(), ask('oakland', 'agent:paystage'))).approvalId).toBe('agent:paystage');
  });

  it('a deal’s Toast task is written from the deal saved as live, and refused for one that is not', async () => {
    const owner = { orgId, userId: 'u1', role: 'owner' as const, rooms: null };
    const dish = (SEED as unknown as { rooms: { oakland: { menu: { key: string; cat: string }[] } } }).rooms.oakland.menu.find((m) => m.cat === 'Dessert')!.key;
    const deal = { id: 'deal-one', kind: 'comeback', status: 'live', free: dish, days: 30, at: '2026-10-27T12:00:00.000Z' };
    // Not saved yet: refused, so a task is never written from the browser's words alone.
    await expect(createTask(db, owner, { ...ask('oakland', 'deal:deal-one'), title: 'Set up the deal: free lobster' })).rejects.toThrow(/not saved as live/);
    await saveAction(db, owner, { roomId: 'oakland', key: 'menu.deals', value: [{ ...deal, status: 'draft' }], expected: null });
    await expect(createTask(db, owner, ask('oakland', 'deal:deal-one'))).rejects.toThrow(/not saved as live/);
    const [row] = await db.select().from(tasks);
    expect(row).toBeUndefined();
    const { actions } = await import('../server/db/schema');
    const ver = (await db.select({ id: actions.id }).from(actions).where(eq(actions.key, 'menu.deals')))[0]!.id;
    await saveAction(db, owner, { roomId: 'oakland', key: 'menu.deals', value: [deal], expected: ver });
    const t = await createTask(db, owner, { ...ask('oakland', 'deal:deal-one'), title: 'Set up the deal: free lobster', diff: [['Discount in Toast', 'None', '$50 off']] });
    const want = dealTask((SEED as unknown as { rooms: { oakland: { menu: { key: string; name: string }[] } } }).rooms.oakland.menu, deal)!;
    expect(t.title).toBe(want.title);
    expect(JSON.stringify(t.steps)).not.toContain('$50');
    // A floor manager does not set up a deal: it changes what guests pay.
    await expect(createTask(db, floor(), ask('oakland', 'deal:deal-two'))).rejects.toThrow(PRICE_APPROVAL_REFUSAL);
  });

  it('the sample’s written staffing approvals are refused in a group on its own data', async () => {
    await db.insert(users).values({ id: 'u2', name: 'V', email: 'v@x.co' });
    const own = await createOwnOrg(db, 'u2', { name: 'Harbor', rooms: [{ name: 'Harbor Grill', seats: 60 }] }, { blank: true });
    const r = (await db.select({ id: rooms.id }).from(rooms).where(eq(rooms.orgId, own.id))).find((x) => x.id !== 'all')!;
    const me = { orgId: own.id, userId: 'u2', role: 'owner' as const, rooms: null };
    for (const id of ['tue-cut', 'draft-schedule', 'bk-draft', 'wc-draft']) await expect(createTask(db, me, ask(r.id, id))).rejects.toThrow(/belongs to the sample restaurant/);
    // In the sample group, a GM still approves Tuesday's cut; a floor manager does not.
    await expect(createTask(db, floor(), ask('oakland', 'tue-cut'))).rejects.toThrow(STAFFING_APPROVAL_REFUSAL);
    expect((await createTask(db, gm(), ask('oakland', 'tue-cut'))).approvalId).toBe('tue-cut');
  });

  it('an approved change not made yet is checked again on fresh data: held with what changed, cleared when it holds again', async () => {
    const owner = { orgId, userId: 'u1', role: 'owner' as const, rooms: null };
    const { actions } = await import('../server/db/schema');
    const dish = (SEED as unknown as { rooms: { oakland: { menu: { key: string; cat: string }[] } } }).rooms.oakland.menu.find((m) => m.cat === 'Dessert')!.key;
    const deal = { id: 'deal-one', kind: 'comeback', status: 'live', free: dish, days: 30, at: '2026-10-27T12:00:00.000Z' };
    const save = async (value: unknown) => {
      const ver = (await db.select({ id: actions.id, at: actions.at }).from(actions).where(eq(actions.key, 'menu.deals'))).sort((a, b) => +b.at - +a.at)[0]?.id ?? null;
      await saveAction(db, owner, { roomId: 'oakland', key: 'menu.deals', value, expected: ver });
    };
    await save([deal]);
    const t = await createTask(db, owner, ask('oakland', 'deal:deal-one'));
    const price = await createTask(db, gm(), { roomId: 'oakland', approvalId: 'price:ribeye:44', title: 'x', system: 'Toast menu', diff: [] });
    expect(await recheckOpen(db, orgId)).toMatchObject({ held: [], cleared: [] });
    // The deal is ended on the Menu page while its Toast setup is still waiting.
    await save([{ ...deal, status: 'ended' }]);
    const r = await recheckOpen(db, orgId);
    expect(r.held).toEqual([t.id]);
    const note = async (id: string) => (await db.select({ note: tasks.note, status: tasks.status }).from(tasks).where(eq(tasks.id, id)))[0]!;
    expect((await note(t.id)).note).toMatch(new RegExp(`^${CHECK_FIRST}That deal is not saved as live`));
    expect((await note(t.id)).status).toBe('open');
    expect((await note(price.id)).note).toBeNull();
    const told = await db.select().from(notifications).where(eq(notifications.kind, 'task.held'));
    expect(told).toHaveLength(1);
    // A second night says nothing new.
    await recheckOpen(db, orgId);
    expect(await db.select().from(notifications).where(eq(notifications.kind, 'task.held'))).toHaveLength(1);
    // Live again: the note goes.
    await save([deal]);
    expect((await recheckOpen(db, orgId)).cleared).toEqual([t.id]);
    expect((await note(t.id)).note).toBeNull();
  });
});
