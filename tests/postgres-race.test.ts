// The save path's locks, on real PostgreSQL with real concurrent connections.
// The other tests run on PGlite, which has one connection, so two requests
// never truly overlap there. This file runs only when PG_TEST_URL names a
// scratch database (never production: it writes sample groups into it):
//   PG_TEST_URL=postgres://user:pass@127.0.0.1:5432/scratch pnpm exec vitest run tests/postgres-race.test.ts
import { randomUUID } from 'node:crypto';

import { and, desc, eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/postgres-js';
import { migrate } from 'drizzle-orm/postgres-js/migrator';
import postgres from 'postgres';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { setDb, type Db } from '../server/db/client';
import { saveAction } from '../server/actions';
import { draftInvoice, finalizeInvoice } from '../server/billing';
import { auditLog, events, inputHeads, inputRequests, inputs, invoices, memberships, schema, tasks, testWindows, users } from '../server/db/schema';
import { drainEvents, type Handler } from '../server/events';
import { createSampleOrg } from '../server/org';
import { commitChecked } from '../server/page/inputs';
import { createTask, updateTask } from '../server/tasks';
import { createOwnOrg, removeMember, updateMember } from '../server/team';

const url = process.env.PG_TEST_URL;
const ITEMS = ['Salmon fillet', 'Romaine hearts', 'Ribeye, choice', 'Chicken, whole'];
const waste = (i: number, qty = 1) => ({ item: ITEMS[i % ITEMS.length]!, qty, reason: 'trim', date: `2026-10-${String(10 + i).padStart(2, '0')}` });
const invoice = (i: number) => ({ item: `Item ${i}`, vendor: 'Vendor', unit: 'case', qty: 1 + i, unit_price: 10 + i, date: '2026-10-20' });

describe.skipIf(!url)('real PostgreSQL, many connections at once', () => {
  let sql: ReturnType<typeof postgres>;
  let db: Db;
  let orgId: string;
  let people: string[];
  const who = (userId: string) => ({ orgId, userId, role: 'owner' as const, rooms: null });
  const count = async (table: any, where: any) => (await db.select().from(table).where(where)).length;

  beforeAll(async () => {
    sql = postgres(url!, { max: 12, onnotice: () => {} });
    db = drizzle(sql, { schema }) as unknown as Db;
    await migrate(db as never, { migrationsFolder: new URL('../server/db/migrations', import.meta.url).pathname });
    setDb(db);
  }, 120_000);
  afterAll(async () => { setDb(null); await sql?.end(); });

  beforeEach(async () => {
    people = Array.from({ length: 8 }, () => `race-${randomUUID()}`);
    await db.insert(users).values(people.map((id) => ({ id, name: 'Racer', email: `${id}@example.com` })));
    orgId = (await createSampleOrg(db, { ownerId: people[0]! })).id;
  }, 120_000);

  it('eight people replacing one list from the same version: exactly one wins, seven are told', async () => {
    const results = await Promise.allSettled(people.map((p, i) => commitChecked(db, who(p), { roomId: 'oakland', kind: 'invoices', rows: [invoice(i)], opts: { replace: true }, expectedVersion: 0, attempt: `replace-${i}-${randomUUID().slice(0, 8)}` })));
    const won = results.filter((r) => r.status === 'fulfilled');
    const lost = results.filter((r) => r.status === 'rejected') as PromiseRejectedResult[];
    expect(won.length).toBe(1);
    expect(lost.length).toBe(7);
    for (const l of lost) expect(l.reason).toMatchObject({ name: 'ConflictError', detail: { reason: 'stale_version', currentVersion: 1 } });
    expect(await count(inputs, and(eq(inputs.orgId, orgId), eq(inputs.kind, 'invoices')))).toBe(1);
    const [head] = await db.select().from(inputHeads).where(and(eq(inputHeads.orgId, orgId), eq(inputHeads.roomId, 'oakland'), eq(inputHeads.kind, 'invoices')));
    expect(head).toMatchObject({ version: 1 });
    expect(await count(events, eq(events.orgId, orgId))).toBe(1);
  }, 120_000);

  it('two managers act on one task at the same moment (Done and Cancel): one wins, the other is refused, and the log shows one move', async () => {
    for (let i = 0; i < 6; i++) {
      const t = await createTask(db, who(people[0]!), { roomId: 'oakland', approvalId: `race-${i}-${randomUUID().slice(0, 8)}`, title: 'Require a reason code', system: 'Toast', diff: [['Void after send', 'Server can void', 'Manager only']] });
      const res = await Promise.allSettled([updateTask(db, who(people[0]!), t.id, 'done', { was: 'open' }), updateTask(db, who(people[1]!), t.id, 'cancel', { was: 'open' })]);
      expect(res.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
      const lost = res.find((r) => r.status === 'rejected') as PromiseRejectedResult;
      expect(lost.reason.name).toBe('ConflictError');
      const [row] = await db.select().from(tasks).where(eq(tasks.id, t.id));
      const moves = (await db.select().from(auditLog).where(eq(auditLog.orgId, orgId))).filter((a) => (a.detail as { id?: string })?.id === t.id && a.action !== 'task.created');
      expect(moves).toHaveLength(1);
      expect((moves[0]!.detail as { to: string }).to).toBe(row!.status);
    }
  }, 60_000);

  it('two owners remove or demote each other at the same moment: the group always keeps an owner', async () => {
    for (let i = 0; i < 6; i++) {
      const [a, b] = [`own-a-${randomUUID()}`, `own-b-${randomUUID()}`];
      await db.insert(users).values([{ id: a, name: 'A', email: `${a}@example.com` }, { id: b, name: 'B', email: `${b}@example.com` }]);
      const g = await createOwnOrg(db, a, { name: `Two owners ${i}`, rooms: [{ name: 'Room', seats: 40 }] }, { blank: true });
      await db.insert(memberships).values({ orgId: g.id, userId: b, role: 'owner', rooms: null });
      const as = (userId: string) => ({ orgId: g.id, userId, role: 'owner' as const, rooms: null });
      const res = await Promise.allSettled(i % 2
        ? [removeMember(db, as(a), b), removeMember(db, as(b), a)]
        : [updateMember(db, as(a), b, { role: 'admin' }), updateMember(db, as(b), a, { role: 'admin' })]);
      expect(res.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
      const owners = (await db.select().from(memberships).where(eq(memberships.orgId, g.id))).filter((m) => m.role === 'owner');
      expect(owners).toHaveLength(1);
    }
  }, 60_000);

  it('one save sent eight times at once (a retry storm): stored once, the rest get the first result', async () => {
    const attempt = `storm-${randomUUID().slice(0, 8)}`;
    const results = await Promise.all(Array.from({ length: 8 }, () => commitChecked(db, who(people[0]!), { roomId: 'oakland', kind: 'waste', rows: [waste(0, 2)], attempt })));
    expect(new Set(results.map((r) => r.id)).size).toBe(1);
    expect(results.filter((r) => !r.replayed).length).toBe(1);
    expect(await count(inputs, and(eq(inputs.orgId, orgId), eq(inputs.kind, 'waste')))).toBe(1);
    expect(await count(inputRequests, and(eq(inputRequests.orgId, orgId), eq(inputRequests.key, attempt)))).toBe(1);
    expect(await count(auditLog, and(eq(auditLog.orgId, orgId), eq(auditLog.action, 'input.committed')))).toBe(1);
    expect(await count(events, eq(events.orgId, orgId))).toBe(1);
  }, 120_000);

  it('eight people adding rows at once: every row is kept, versions run 1 to 8 with no gap', async () => {
    const results = await Promise.all(people.map((p, i) => commitChecked(db, who(p), { roomId: 'oakland', kind: 'waste', rows: [waste(i, i + 1)], attempt: `add-${i}-${randomUUID().slice(0, 8)}` })));
    expect(results.map((r) => r.version).sort((a, b) => a! - b!)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    const [head] = await db.select().from(inputHeads).where(and(eq(inputHeads.orgId, orgId), eq(inputHeads.roomId, 'oakland'), eq(inputHeads.kind, 'waste')));
    const [current] = await db.select().from(inputs).where(eq(inputs.id, head!.inputId!));
    expect((current!.rows as unknown[]).length).toBe(8);
    // Each save is kept as its own revision; the newest by time is the one the pointer names.
    const all = await db.select().from(inputs).where(and(eq(inputs.orgId, orgId), eq(inputs.kind, 'waste'))).orderBy(desc(inputs.createdAt));
    expect(all.length).toBe(8);
    expect(all[0]!.id).toBe(head!.inputId);
    expect(all.map((r) => r.version)).toEqual([8, 7, 6, 5, 4, 3, 2, 1]);
  }, 120_000);

  it('four workers draining the outbox at once: each event is handled once', async () => {
    for (let i = 0; i < 6; i++) await commitChecked(db, who(people[0]!), { roomId: 'oakland', kind: 'waste', rows: [waste(i, i + 1)], attempt: `ev-${i}-${randomUUID().slice(0, 8)}` });
    const seen: string[] = [];
    const handler: Handler = async (_db, batch) => { seen.push(...batch.map((e) => e.id)); await new Promise((r) => setTimeout(r, 20)); };
    const runs = await Promise.all(['w1', 'w2', 'w3', 'w4'].map((worker) => drainEvents(db, { orgId, worker, handlers: { 'input.saved': handler } })));
    expect(runs.reduce((s, r) => s + r.done, 0)).toBe(6);
    expect(seen.length).toBe(6);
    expect(new Set(seen).size).toBe(6);
    expect(await count(events, and(eq(events.orgId, orgId), eq(events.status, 'done')))).toBe(6);
  }, 120_000);
  describe('money', () => {
    let real: string;
    const owner = () => ({ orgId: real, userId: people[0]!, role: 'owner' as const, rooms: null });
    const approve = (period: string) => saveAction(db, owner(), { roomId: '', key: 'billing', value: { status: 'approved', period } });
    beforeEach(async () => {
      real = (await createOwnOrg(db, people[0]!, { name: 'Harbor Hospitality', rooms: [{ name: 'Harbor Grill', seats: 90 }] })).id;
      await db.insert(testWindows).values({
        orgId: real, roomId: 'harbor-grill', lever: 'overtime', metric: 'otMinutes', title: 'Overtime: Kitchen overtime', direction: 'down', baseline: 240, centsPerUnitWeek: 15,
        startedAt: '2026-08-08', guard: { avgCheckBase: 30, turnBase: 70 }, status: 'verified', method: 'diff_in_diff', bookedCents: 2800, lowCents: 2800, closedAt: new Date('2026-09-05T12:00:00Z'),
      });
    }, 120_000);

    it('one month finalized six times at once: one final invoice, one finalize on the record', async () => {
      await approve('2026-10');
      const results = await Promise.allSettled(Array.from({ length: 6 }, () => finalizeInvoice(db, owner(), '2026-10')));
      const ok = results.filter((r) => r.status === 'fulfilled') as PromiseFulfilledResult<{ id: string; status: string; totalCents: number }>[];
      expect(ok.length).toBeGreaterThanOrEqual(1);
      expect(new Set(ok.map((r) => r.value.id)).size).toBe(1);
      for (const r of ok) expect(r.value).toMatchObject({ status: 'final', totalCents: 34900 + 1860 });
      expect(await count(invoices, and(eq(invoices.orgId, real), eq(invoices.period, '2026-10')))).toBe(1);
      expect(await count(auditLog, and(eq(auditLog.orgId, real), eq(auditLog.action, 'invoice.finalized')))).toBe(1);
    }, 120_000);

    it('two later months finalized at once after a reversal: the credit is returned once', async () => {
      await approve('2026-10');
      await finalizeInvoice(db, owner(), '2026-10');
      await db.update(testWindows).set({ status: 'reversed', bookedCents: 0, reversedAt: new Date('2026-10-22T00:00:00Z') }).where(eq(testWindows.orgId, real));
      await draftInvoice(db, real, '2026-11');
      await draftInvoice(db, real, '2026-12');
      await approve('2026-11');
      await Promise.allSettled([
        finalizeInvoice(db, owner(), '2026-11'),
        (async () => { await approve('2026-12'); return finalizeInvoice(db, owner(), '2026-12'); })(),
      ]);
      const finals = await db.select().from(invoices).where(and(eq(invoices.orgId, real), eq(invoices.status, 'final')));
      const credits = finals.flatMap((f) => (f.lines as { kind: string; cents: number }[]).filter((l) => l.kind === 'credit'));
      expect(credits.map((c) => c.cents)).toEqual([-600]);
    }, 120_000);
  });
});
