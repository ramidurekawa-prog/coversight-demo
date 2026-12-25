// B1.7: what a reply holds depends on who asked. Each test here fails if the
// rule it names is taken out of the server function behind the route.
import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';

import { answer } from '../lib/agents/copilot.js';
import { GROUP, loadActions, ME, saveAction } from '../server/actions';
import { activity } from '../server/activity';
import { ask, factsFor } from '../server/agents/service';
import type { Db } from '../server/db/client';
import { actions, auditLog, invoices, memberships, notifications, outbox, snapshots, users } from '../server/db/schema';
import { jobStatus } from '../server/jobs';
import { listNotifications, listOutbox, markRead, notify } from '../server/notify';
import { createSampleOrg } from '../server/org';
import { createInvite, exportOrg, listMembers } from '../server/team';
import { freshDb } from './helpers/db';
import { unlocked } from './helpers/unlocked';

let db: Db;
let orgId: string;
const owner = () => ({ orgId, userId: 'u1', role: 'owner' as const, rooms: null });
const admin = () => ({ orgId, userId: 'u5', role: 'admin' as const, rooms: null });
const accountant = () => ({ orgId, userId: 'u2', role: 'accountant' as const, rooms: null });
const regional = () => ({ orgId, userId: 'u6', role: 'regional' as const, rooms: null });
const gm = () => ({ orgId, userId: 'u3', role: 'gm' as const, rooms: ['oakland'] });
const floor = () => ({ orgId, userId: 'u4', role: 'floor' as const, rooms: ['oakland'] });

beforeEach(async () => {
  db = await freshDb();
  await db.insert(users).values([
    { id: 'u1', name: 'Owner', email: 'owner@example.com' }, { id: 'u2', name: 'Books', email: 'books@example.com' }, { id: 'u3', name: 'GM', email: 'gm@example.com' },
    { id: 'u4', name: 'Floor', email: 'floor@example.com' }, { id: 'u5', name: 'Admin', email: 'admin@example.com' }, { id: 'u6', name: 'Regional', email: 'regional@example.com' },
  ]);
  orgId = (await createSampleOrg(db, { ownerId: 'u1' })).id;
  await db.insert(memberships).values([
    { orgId, userId: 'u2', role: 'accountant', rooms: null }, { orgId, userId: 'u3', role: 'gm', rooms: ['oakland'] },
    { orgId, userId: 'u4', role: 'floor', rooms: ['oakland'] }, { orgId, userId: 'u5', role: 'admin', rooms: null },
  ]);
});

const invoiceRow = () => ({ orgId, period: '2026-10', status: 'final', lines: [{ kind: 'fee', cents: 100 }], accruals: [], pricing: {}, reconciledCents: 100, totalCents: 100 });

describe('saved decisions', () => {
  it('the books (package, prices, accounts, calendar) are read only by roles that may see the books', async () => {
    await saveAction(db, owner(), { key: 'pricing', value: { perRoomMonthlyCents: 100, feePct: 1 } });
    await saveAction(db, accountant(), { key: 'glmap', value: { labour: { account: '6000 Wages', by: 'Books', at: '2026-11-01' } } });
    await saveAction(db, accountant(), { key: 'accountant.calendar', value: { calendar: '445' } });
    await db.insert(actions).values({ orgId, roomId: GROUP, key: 'billing', value: { status: 'open' }, userId: 'u2' });
    const KEYS = ['accountant.calendar', 'billing', 'glmap', 'pricing'];
    const held = async (v: { userId: string; role: string; rooms: string[] | null }) => Object.keys((await loadActions(db, orgId, v.rooms, v.userId, v.role))[GROUP] ?? {}).filter((k) => KEYS.includes(k)).sort();
    for (const v of [floor(), gm(), regional()]) expect(await held(v), v.role).toEqual([]);
    for (const v of [owner(), admin(), accountant()]) expect(await held(v), v.role).toEqual(KEYS);
    // Jobs and the crew pass no role and read everything.
    expect(Object.keys((await loadActions(db, orgId))[GROUP]!).filter((k) => KEYS.includes(k)).sort()).toEqual(KEYS);
  });
});

describe('notifications', () => {
  const note = (kind: string, roomId: string | null, title: string) => ({ orgId, roomId, kind, title });

  it('an invoice note is for the books, a group roll-up for people who see every room', async () => {
    const made = await db.insert(notifications).values([
      note('invoice.draft', null, 'invoice'), note('invoice.stripe', null, 'stripe'), note('portfolio.weekly', null, 'weekly'),
      note('portfolio.escalation', null, 'escalation'), note('team.joined', null, 'joined'), note('week', 'oakland', 'room'),
    ]).returning();
    const titles = async (v: Parameters<typeof listNotifications>[1]) => { const r = await listNotifications(db, v); expect(r.unread, v.role).toBe(r.items.length); return r.items.map((i) => i.title).sort(); };
    // Changed on purpose (review finding D): "someone joined" is a group line, for owners and admins only, as in the activity feed.
    expect(await titles(floor())).toEqual(['room']);
    expect(await titles(gm())).toEqual(['room']);
    expect(await titles(regional())).toEqual(['escalation', 'room', 'weekly']);
    expect(await titles(accountant())).toEqual(['escalation', 'invoice', 'room', 'stripe', 'weekly']);
    expect(await titles(owner())).toHaveLength(6);
    expect(await titles(admin())).toHaveLength(6);
    // Read marks follow the same rule: naming a hidden note's id marks nothing, and "all" stops at what is shown.
    expect(await markRead(db, floor(), made.map((n) => n.id))).toBe(1);
    expect(await markRead(db, gm(), 'all')).toBe(1);
  });

  it('an escalation is for the people who see its room; only the weekly roll-up is for people who see every room (review finding D)', async () => {
    await db.insert(memberships).values({ orgId, userId: 'u6', role: 'regional', rooms: ['berkeley'] });
    await db.insert(notifications).values([
      note('portfolio.escalation', 'oakland', 'oakland open'), note('portfolio.escalation', 'berkeley', 'berkeley open'),
      note('portfolio.escalation', null, 'old, no room'), note('portfolio.weekly', null, 'weekly'), note('portfolio.weekly', 'oakland', 'weekly with a room'),
    ]);
    const titles = async (v: Parameters<typeof listNotifications>[1]) => (await listNotifications(db, v)).items.map((i) => i.title).sort();
    expect(await titles(gm())).toEqual(['oakland open']);
    expect(await titles(floor())).toEqual(['oakland open']);
    expect(await titles({ ...regional(), rooms: ['berkeley'] })).toEqual(['berkeley open']);
    for (const v of [accountant(), admin(), owner()]) expect(await titles(v), v.role).toHaveLength(5);
    expect(await markRead(db, gm(), 'all')).toBe(1);
    // The job sends it with the room.
    const { readFileSync } = await import('node:fs');
    expect(readFileSync('server/page/portfolio.ts', 'utf8')).toMatch(/roomId: x\.roomId, kind: 'portfolio\.escalation'/);
    // Email: the same people. Oakland asks for email; its GM and floor manager get the escalation, Berkeley's regional manager does not.
    await db.insert(actions).values({ orgId, roomId: 'oakland', key: 'fences', value: { version: 4, f: {}, al: { push: true, sms: false, email: true, onePerService: false, quiet: false } } });
    await notify(db, { orgId, roomId: 'oakland', kind: 'portfolio.escalation', title: 'Still open' });
    await notify(db, { orgId, roomId: 'oakland', kind: 'team.joined', title: 'Sam joined' });
    await notify(db, { orgId, roomId: 'oakland', kind: 'portfolio.weekly', title: 'Roll-up' });
    const to = async (subject: string) => (await db.select().from(outbox).where(eq(outbox.orgId, orgId))).filter((m) => m.subject === subject).map((m) => m.toAddress).sort();
    expect(await to('Coversight: Still open')).toEqual(['admin@example.com', 'books@example.com', 'floor@example.com', 'gm@example.com', 'owner@example.com']);
    expect(await to('Coversight: Sam joined')).toEqual(['admin@example.com', 'owner@example.com']);
    expect(await to('Coversight: Roll-up')).toEqual(['admin@example.com', 'books@example.com', 'owner@example.com']);
  });

  it('email follows the same rule', async () => {
    await db.insert(actions).values({ orgId, roomId: 'oakland', key: 'fences', value: { version: 4, f: {}, al: { push: true, sms: false, email: true, onePerService: false, quiet: false } } });
    await notify(db, { orgId, roomId: 'oakland', kind: 'invoice.draft', title: 'Invoice drafted' });
    await notify(db, { orgId, roomId: 'oakland', kind: 'portfolio.weekly', title: 'Roll-up' });
    const to = async (subject: string) => (await db.select().from(outbox).where(eq(outbox.orgId, orgId))).filter((m) => m.subject === subject).map((m) => m.toAddress).sort();
    expect(await to('Coversight: Invoice drafted')).toEqual(['admin@example.com', 'books@example.com', 'owner@example.com']);
    expect(await to('Coversight: Roll-up')).toEqual(['admin@example.com', 'books@example.com', 'owner@example.com']);
    await notify(db, { orgId, roomId: 'oakland', kind: 'window.waiting', title: 'Room note' });
    expect(await to('Coversight: Room note')).toContain('floor@example.com');
  });
});

describe('the activity feed', () => {
  it('places a test or task line in its room, also one stored before the room was written down (review finding C)', async () => {
    const { readFileSync } = await import('node:fs');
    const { startWindow, stopWindow } = await import('../server/proof');
    const { updateTask } = await import('../server/tasks');
    const { tasks, testWindows } = await import('../server/db/schema');
    const made: Record<string, { w: string; t: string }> = {};
    for (const roomId of ['oakland', 'berkeley']) {
      const w = await startWindow(db, owner(), { roomId, lever: 'labour' });
      await stopWindow(db, owner(), w.id);
      const [t] = await db.insert(tasks).values({ orgId, roomId, approvalId: 'note:x', title: 'A change', system: 'Toast menu', steps: [], expect: { type: 'manual' }, createdBy: 'u1' }).returning();
      await updateTask(db, owner(), t!.id, 'done');
      await updateTask(db, owner(), t!.id, 'reopen');
      made[roomId] = { w: w.id, t: t!.id };
    }
    // Going forward every such line says its room.
    const fresh = (await db.select().from(auditLog).where(eq(auditLog.orgId, orgId))).filter((r) => /^(window|task)\./.test(r.action));
    expect(fresh.length).toBeGreaterThanOrEqual(8);
    for (const r of fresh) expect((r.detail as { roomId?: string }).roomId, r.action).toMatch(/^(oakland|berkeley)$/);
    for (const f of ['server/proof.ts', 'server/tasks.ts']) {
      const writes = readFileSync(f, 'utf8').split('\n').filter((l) => l.includes('insert(auditLog)'));
      expect(writes.length, f).toBeGreaterThanOrEqual(3);
      for (const l of writes) expect(l, f).toMatch(/detail: \{[^}]*\broomId\b/);
    }
    // Lines as they were stored before: the id only. Their room is found from the test or the task.
    await unlocked(db, auditLog, () => db.delete(auditLog).where(eq(auditLog.orgId, orgId)));
    const t = (i: number) => new Date(Date.UTC(2026, 10, 2, 0, 0, i));
    await db.insert(auditLog).values([
      { orgId, userId: null, action: 'window.verified', detail: { id: made.oakland!.w, verdict: 'verified' }, at: t(1) },
      { orgId, userId: null, action: 'window.verified', detail: { id: made.berkeley!.w, verdict: 'verified' }, at: t(2) },
      { orgId, userId: null, action: 'window.reversed', detail: { id: made.berkeley!.w }, at: t(3) },
      { orgId, userId: 'u1', action: 'window.stopped', detail: { id: made.oakland!.w }, at: t(4) },
      { orgId, userId: 'u1', action: 'task.done', detail: { id: made.oakland!.t, from: 'open', to: 'done' }, at: t(5) },
      { orgId, userId: null, action: 'task.verified', detail: { id: made.berkeley!.t }, at: t(6) },
      { orgId, userId: null, action: 'task.mismatch', detail: { id: made.oakland!.t }, at: t(7) },
      // A test or task that is gone, and an id from nowhere, stay group lines.
      { orgId, userId: null, action: 'window.verified', detail: { id: '00000000-0000-4000-8000-000000000000' }, at: t(8) },
      { orgId, userId: null, action: 'task.verified', detail: { id: 'not-an-id' }, at: t(9) },
    ]);
    const lines = async (v: Parameters<typeof activity>[1]) => (await activity(db, v)).map((a) => `${a.what} @${a.room ?? '-'}`).reverse();
    const OAK = ['test verified @oakland', 'stopped a test @oakland', 'made an approved change @oakland', 'change not showing in Toast @oakland'];
    const BERK = ['test verified @berkeley', 'verified result reversed @berkeley', 'change confirmed in Toast @berkeley'];
    const BOTH = ['test verified @oakland', 'test verified @berkeley', 'verified result reversed @berkeley', 'stopped a test @oakland', 'made an approved change @oakland', 'change confirmed in Toast @berkeley', 'change not showing in Toast @oakland'];
    expect(await lines(gm())).toEqual(OAK);
    expect(await lines(floor())).toEqual(OAK);
    expect(await lines({ ...regional(), rooms: ['berkeley'] })).toEqual(BERK);
    expect(await lines({ ...gm(), rooms: [] })).toEqual([]);
    // The accountant sees every room, and so every verified test.
    expect(await lines(accountant())).toEqual(BOTH);
    expect((await lines(accountant())).filter((l) => l.startsWith('test verified'))).toHaveLength(2);
    expect(await lines(owner())).toEqual([...BOTH, 'test verified @-', 'change confirmed in Toast @-']);
    // The room is the test's own: once it sits in a room this GM does not have, its lines go with it.
    await db.update(testWindows).set({ roomId: 'walnut' }).where(eq(testWindows.id, made.oakland!.w));
    expect(await lines(gm())).toEqual(['made an approved change @oakland', 'change not showing in Toast @oakland']);
  }, 120_000);

  it('holds group lines for owners and admins, the books for the books, people notes for managers, and your own settings for you', async () => {
    const t = (i: number) => new Date(Date.UTC(2026, 10, 1, 0, 0, i));
    await db.insert(auditLog).values([
      { orgId, userId: 'u1', action: 'invite.created', detail: { role: 'gm' }, at: t(1) },
      { orgId, userId: 'u1', action: 'member.updated', detail: { userId: 'u3' }, at: t(2) },
      { orgId, userId: 'u1', action: 'invoice.finalized', detail: { period: '2026-10' }, at: t(3) },
      { orgId, userId: 'u2', action: 'action.billing', detail: { roomId: '', summary: 'October package approved' }, at: t(4) },
      { orgId, userId: 'u3', action: 'action.staff.notes', detail: { roomId: 'oakland', summary: 'a word with a server' }, at: t(5) },
      { orgId, userId: 'u4', action: 'input.committed', detail: { roomId: 'oakland' }, at: t(6) },
      { orgId, userId: 'u1', action: 'action.today.layout', detail: { roomId: 'user:u1', summary: 'owner layout' }, at: t(7) },
      { orgId, userId: 'u2', action: 'action.sous.me', detail: { roomId: 'user:u2', summary: 'books questions' }, at: t(8) },
      { orgId, userId: 'u4', action: 'sous.ask', detail: {}, at: t(9) },
    ]);
    const what = async (v: Parameters<typeof activity>[1]) => (await activity(db, v)).map((a) => a.what).filter((w) => w !== 'created the group').reverse();
    expect(await what(floor())).toEqual(['entered data', 'sous.ask']);
    expect(await what(gm())).toEqual(['decided: a word with a server', 'entered data']);
    expect(await what(accountant())).toEqual(['finalized an invoice', 'decided: October package approved', 'entered data', 'decided: books questions']);
    expect(await what(regional())).toEqual(['decided: a word with a server', 'entered data']);
    expect(await what(owner())).toEqual(['created an invite', 'changed someone’s role', 'finalized an invoice', 'decided: October package approved', 'decided: a word with a server', 'entered data', 'decided: owner layout', 'sous.ask']);
    expect((await activity(db, floor())).some((a) => a.what === 'created the group')).toBe(false);
  });
});

describe('the outbox', () => {
  it('never shows an invite link: the email keeps it, the list masks it', async () => {
    const { token } = await createInvite(db, owner(), { role: 'gm', rooms: ['berkeley'], email: 'new@example.com' });
    for (const v of [owner(), admin()]) {
      const rows = await listOutbox(db, v);
      expect(rows.map((m) => m.kind)).toEqual(['invite']);
      expect(rows[0]!.body).toContain('/join/…');
      expect(JSON.stringify(rows)).not.toContain(token);
    }
    expect((await db.select().from(outbox).where(eq(outbox.orgId, orgId)))[0]!.body).toContain(`/join/${token}/`);
    expect(JSON.stringify(await listMembers(db, owner()))).not.toContain(token);
    expect(JSON.stringify(await exportOrg(db, owner()))).not.toContain(token);
  });
});

describe('the copilots', () => {
  const facts = () => ({
    rooms: [{ id: 'oakland', name: 'Oakland' }, { id: 'berkeley', name: 'Berkeley' }],
    windows: [
      { roomId: 'oakland', title: 'Overtime', status: 'verified', bookedCents: 100, lever: 'overtime', method: 'before_after', day: 28 },
      { roomId: 'berkeley', title: 'Ribeye price', status: 'verified', bookedCents: 100, lever: 'price', method: 'before_after', day: 28 },
    ],
    proposals: [{ key: 'ranking:berkeley', kind: 'ranking', roomId: 'berkeley' }, { key: 'plan:oakland:x', kind: 'plan', roomId: 'oakland' }, { key: 'billing:2026-10', kind: 'todo', roomId: null }],
    tasks: [{ roomId: 'oakland', approvalId: 'staff:oakland:ana-b' }, { roomId: 'oakland', approvalId: 'price:ribeye:45' }, { roomId: 'berkeley', approvalId: 'price:ribeye:45' }],
    invoices: [{ period: '2026-10', status: 'final' }],
    glmap: { labour: { account: '6000 Wages', by: 'Books' } },
    conn: null,
  });

  it('answer from the viewer’s part of the facts only', () => {
    const f = factsFor(floor(), facts());
    expect(f.rooms.map((r) => r.id)).toEqual(['oakland']);
    expect(f.windows.map((w) => w.roomId)).toEqual(['oakland']);
    expect(f.proposals.map((p) => p.key)).toEqual(['plan:oakland:x']);
    expect(f.tasks.map((t) => t.approvalId)).toEqual(['price:ribeye:45']);
    expect(f.invoices).toEqual([]);
    expect(f.glmap).toEqual({});
    expect(factsFor(gm(), facts()).tasks.map((t) => t.approvalId)).toEqual(['staff:oakland:ana-b', 'price:ribeye:45']);
    expect(factsFor(gm(), facts()).invoices).toEqual([]);
    expect(factsFor(accountant(), facts()).invoices).toHaveLength(1);
    expect(factsFor(accountant(), facts()).proposals).toHaveLength(2); // every room, but not the group-wide one
    expect(factsFor(owner(), facts())).toEqual(facts());
    // The same question, asked of each one's facts: the invoice line is there only with the books.
    const q = 'what invoices are open?';
    expect(answer('operator', q, factsFor(owner(), facts())).text).toMatch(/Invoices: 2026-10/);
    const mine = answer('operator', q, f).text;
    expect(mine).toMatch(/Overtime/);
    expect(mine).not.toMatch(/2026-10|Ribeye/);
  });

  it('the accountant copilot is for roles that may see the books', async () => {
    await db.insert(invoices).values(invoiceRow());
    const q = { who: 'accountant', question: 'what invoices are open?' };
    expect((await ask(db, floor(), q)).copilot).toBe('operator');
    expect((await ask(db, gm(), q)).copilot).toBe('operator');
    expect((await ask(db, accountant(), q)).copilot).toBe('accountant');
    expect((await ask(db, owner(), q)).copilot).toBe('accountant');
  }, 60_000);
});

describe('the jobs list', () => {
  it('says which snapshots exist, never what they hold', async () => {
    await db.insert(snapshots).values([{ orgId, roomId: 'oakland', kind: 'sous:owner', data: { brief: 'written-for-the-owner' } }, { orgId, roomId: 'berkeley', kind: 'mise', data: { read: 'another-room' } }]);
    for (const v of [owner(), gm(), floor()]) {
      const st = await jobStatus(db, orgId, v.rooms);
      expect(st.snapshots['oakland:sous:owner']).toEqual({ roomId: 'oakland', kind: 'sous:owner', at: expect.any(Date) });
      expect(JSON.stringify(st)).not.toMatch(/written-for-the-owner|another-room/);
    }
    expect(Object.keys((await jobStatus(db, orgId, ['oakland'])).snapshots)).toEqual(['oakland:sous:owner']);
  });
});

describe('the owner’s export', () => {
  it('holds the invoices, and nobody else’s own settings', async () => {
    await db.insert(invoices).values({ ...invoiceRow(), stripeInvoiceId: 'in_provider_id', stripeUrl: 'https://pay.example/hosted' });
    await saveAction(db, owner(), { key: 'today.layout', value: {} });
    await saveAction(db, gm(), { key: 'labour.view', value: 'gm' });
    await createInvite(db, owner(), { role: 'admin', email: 'new-admin@example.com' });
    const out = await exportOrg(db, owner());
    const [stored] = await db.select().from(invoices).where(eq(invoices.orgId, orgId));
    expect(out.invoices).toEqual([expect.objectContaining({ period: stored!.period, status: 'final', totalCents: stored!.totalCents, reconciledCents: stored!.reconciledCents, lines: stored!.lines })]);
    expect(out.decisions.map((d) => d.roomId).filter((r) => r.startsWith('user:'))).toEqual(['user:u1']);
    expect(out.emails).toHaveLength(1);
    expect(JSON.stringify(out)).not.toMatch(/tokenHash|token_hash|secretSealed|in_provider_id|pay\.example|Join as/);
    // The read is one snapshot and writes nothing inside it; the audit line is written after.
    expect((await db.select().from(auditLog).where(eq(auditLog.orgId, orgId))).filter((a) => a.action === 'org.exported')).toHaveLength(1);
    expect((await loadActions(db, orgId, null, 'u1', 'owner'))[ME]).toBeDefined();
  });
});
