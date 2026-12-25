// The wall between groups inside the database (migration 0027, server/db/tenant.ts), and the locked history.
// Run it on a real Postgres too: PG_FRESH_URL=... (tests/helpers/db.ts).
import { readFileSync } from 'node:fs';

import { eq, sql } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';

import type { Db } from '../server/db/client';
import { actions, auditLog, dataEgress, inputs, invites, orgs, posDays, rooms, stdDays, users } from '../server/db/schema';
import { inGroup, wallReady } from '../server/db/tenant';
import { freshDb } from './helpers/db';
import { realGroup } from './helpers/real-group';

let db: Db;
let a: Awaited<ReturnType<typeof realGroup>>;
let b: Awaited<ReturnType<typeof realGroup>>;
const rowsOf = <T>(r: unknown) => (Array.isArray(r) ? r : (r as { rows: T[] }).rows) as T[];
/** Drizzle wraps what Postgres said. */
const said = (e: unknown): string => { const x = e as { message?: string; cause?: unknown }; return `${x?.message ?? ''} ${x?.cause ? said(x.cause) : ''}`; };
const refused = async (work: PromiseLike<unknown>) => { try { await work; } catch (e) { return said(e); } return 'it was allowed'; };

beforeAll(async () => {
  db = await freshDb();
  a = await realGroup(db, 'ua', 'Harbor');
  b = await realGroup(db, 'ub', 'Pier');
}, 120_000);

describe('the wall', () => {
  it('is up, and covers every table that holds a group’s rows', async () => {
    expect(await wallReady(db)).toBe(true);
    const open = rowsOf<{ name: string }>(await db.execute(sql`select c.table_name as name from information_schema.columns c join pg_class p on p.relname = c.table_name and p.relnamespace = 'public'::regnamespace
      where c.table_schema = 'public' and c.column_name in ('org_id', 'organization_id') and p.relkind = 'r' and not p.relrowsecurity`));
    // A new table with org_id needs the same three lines as migration 0027: enable, policy, grant.
    expect(open.map((r) => r.name)).toEqual([]);
    const noPolicy = rowsOf<{ name: string }>(await db.execute(sql`select c.table_name as name from information_schema.columns c where c.table_schema = 'public' and c.column_name = 'org_id'
      and not exists (select 1 from pg_policies p where p.tablename = c.table_name and p.policyname = 'cv_tenant')`));
    expect(noPolicy.map((r) => r.name)).toEqual([]);
  });

  it('a query with no filter at all returns only the group’s own rows, on every table', async () => {
    const tables = rowsOf<{ name: string }>(await db.execute(sql`select table_name as name from information_schema.columns where table_schema = 'public' and column_name = 'org_id'`)).map((r) => r.name);
    const both = rowsOf<{ n: number }>(await db.execute(sql`select count(distinct org_id)::int as n from std_checks`))[0]!.n;
    expect(both).toBe(2); // without the wall, both groups' rows are there
    let seen = 0;
    await inGroup(db, a.orgId, async (tx) => {
      for (const t of tables) {
        const rows = rowsOf<{ org: string }>(await tx.execute(sql`select distinct org_id::text as org from ${sql.identifier(t)}`));
        for (const r of rows) { expect(r.org, t).toBe(a.orgId); seen++; }
      }
      expect((await tx.select({ id: orgs.id }).from(orgs)).map((o) => o.id)).toEqual([a.orgId]);
      expect((await tx.select({ id: users.id }).from(users)).map((u) => u.id)).toEqual(['ua']);
    });
    expect(seen).toBeGreaterThan(8);
  });

  it('refuses to write, change or remove a neighbour’s rows', async () => {
    expect(await refused(inGroup(db, a.orgId, (tx) => tx.insert(auditLog).values({ orgId: b.orgId, action: 'x' })))).toMatch(/row-level security/);
    await inGroup(db, a.orgId, async (tx) => {
      expect(await tx.update(rooms).set({ position: 9 }).where(eq(rooms.orgId, b.orgId)).returning({ id: rooms.id })).toEqual([]);
      expect(await tx.delete(posDays).where(eq(posDays.orgId, b.orgId)).returning({ day: posDays.day })).toEqual([]);
    });
    expect((await db.select().from(posDays).where(eq(posDays.orgId, b.orgId))).length).toBeGreaterThan(0);
  });

  it('never shows a sealed key, an invite’s token or how someone signs in, even the group’s own', async () => {
    await db.insert(invites).values({ orgId: a.orgId, role: 'gm', tokenHash: 'hash', expiresAt: new Date(Date.now() + 1e6) });
    for (const q of [sql`select token_hash from invites`, sql`select secret_sealed from toast_connections`, sql`select token_sealed from staff_connections`, sql`select * from accounts`, sql`select * from sessions`, sql`select * from two_factors`, sql`select * from sso_providers`]) {
      expect(await refused(inGroup(db, a.orgId, (tx) => tx.execute(q)))).toMatch(/permission denied/);
    }
  });

  it('puts the role back after it, nested or not, and after a failure', async () => {
    await db.transaction(async (t) => {
      const tx = t as unknown as Db;
      expect(await inGroup(tx, a.orgId, async (x) => (await x.select({ day: stdDays.day }).from(stdDays)).length)).toBe(7);
      expect((await tx.select({ day: stdDays.day }).from(stdDays)).length).toBe(14);
      await inGroup(tx, a.orgId, async (x) => {
        expect(await inGroup(x, b.orgId, async (y) => (await y.select({ id: orgs.id }).from(orgs))[0]!.id)).toBe(b.orgId);
        expect((await x.select({ id: orgs.id }).from(orgs))[0]!.id).toBe(a.orgId);
      });
      await inGroup(tx, a.orgId, async () => { throw new Error('stop'); }).catch(() => null);
      expect((await tx.select({ day: stdDays.day }).from(stdDays)).length).toBe(14);
    });
    expect((await db.select({ id: orgs.id }).from(orgs)).length).toBe(2);
  });

  it('is what every group-only page read goes through', () => {
    const inside = ['activity', 'inputs/history', 'notifications', 'team', 'page/portfolio', 'page/week', 'page/staff', 'page/staffing', 'page/daily', 'brain', 'brain/verified', 'outbox', 'agents', 'storage', 'windows', 'windows/[id]/trace', 'tasks', 'billing', 'state'];
    for (const r of inside) expect(readFileSync(`app/api/${r}/route.ts`, 'utf8'), r).toContain('inGroup(');
    for (const f of ['org', 'storage', 'storage-reads', 'team', 'seal', 'governance']) expect(readFileSync(`server/${f}.ts`, 'utf8'), f).toContain('inGroup(');
  });
});

describe('the history', () => {
  it('cannot be edited or deleted, by the app’s own login either', async () => {
    await db.insert(actions).values({ orgId: a.orgId, roomId: a.roomId, key: 'plan.x', value: { v: 1 }, userId: 'ua' });
    await db.insert(dataEgress).values({ orgId: a.orgId, provider: 'anthropic', purpose: 'x', sha256: 'x', ok: true });
    expect(await refused(db.update(actions).set({ value: { v: 2 } }).where(eq(actions.key, 'plan.x')))).toMatch(/locked/);
    expect(await refused(db.delete(actions).where(eq(actions.key, 'plan.x')))).toMatch(/locked/);
    expect(await refused(db.update(auditLog).set({ action: 'y' }))).toMatch(/locked/);
    expect(await refused(db.delete(auditLog))).toMatch(/locked/);
    expect(await refused(db.update(dataEgress).set({ ok: false }))).toMatch(/locked/);
  });

  it('lets go of a person whose account is deleted, and of a group that is', async () => {
    await db.insert(users).values({ id: 'gone', name: 'G', email: 'g@example.com' });
    await db.insert(auditLog).values({ orgId: b.orgId, action: 'gone.was.here', userId: 'gone' });
    await db.delete(users).where(eq(users.id, 'gone'));
    const [row] = await db.select().from(auditLog).where(eq(auditLog.action, 'gone.was.here'));
    expect(row).toMatchObject({ userId: null });
    await db.delete(orgs).where(eq(orgs.id, b.orgId));
    expect(await db.select().from(auditLog).where(eq(auditLog.orgId, b.orgId))).toEqual([]);
    expect(await db.select().from(inputs).where(eq(inputs.orgId, b.orgId))).toEqual([]);
    expect((await db.select().from(orgs)).map((o) => o.id)).toEqual([a.orgId]);
  });
});
