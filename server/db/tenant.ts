// The wall between groups, inside the database (migration 0027, docs/GOVERNANCE.md).
//
// Every query already filters on the group. This is the second lock behind that one: `inGroup()` runs its work in a
// transaction that has stepped into the `coversight_tenant` role with the group's id set, and Postgres's own row
// security then hides every other group's rows, whatever the query says. A forgotten filter returns nothing instead
// of a neighbour's sales. Sealed keys and invite tokens can't be read inside it at all.
//
// What runs inside: the reads a page makes (the routes that call `inGroup`), the save path (server/org.ts) and the
// stored days (server/storage.ts). What can't: sign-in, a person's list of groups, the network's pooled rows and the
// jobs that pick groups, which work across groups by design. tests/tenant-wall.test.ts holds both lists.
import { sql } from 'drizzle-orm';
import type { PgTransactionConfig } from 'drizzle-orm/pg-core';

import type { Db } from './client';

const ready = new WeakMap<object, Promise<boolean>>();
const rowsOf = <T>(r: unknown) => (Array.isArray(r) ? r : ((r as { rows?: T[] }).rows ?? [])) as T[];

/** Does this database have the wall (migration 0027), and may the app step inside it? Asked once per connection pool; a no is asked again. */
export async function wallReady(db: Db): Promise<boolean> {
  const known = ready.get(db as object);
  if (known) return known;
  const ask = (async () => {
    const [r] = rowsOf<{ ok: boolean }>(await db.execute(sql`select exists(select 1 from pg_roles r where r.rolname = 'coversight_tenant' and pg_has_role(current_user, r.oid, 'member')) and to_regprocedure('cv_org()') is not null as ok`));
    return !!r?.ok;
  })();
  ready.set(db as object, ask);
  const ok = await ask.catch(() => false);
  if (!ok) ready.delete(db as object);
  return ok;
}

const nested = (db: Db) => typeof (db as unknown as { rollback?: unknown }).rollback === 'function';

/**
 * Run `work` for one group, behind the wall. `work` must use only the handle it is given, and must not keep it.
 * Inside a transaction already, the caller's own role is put back afterwards. On a database without the wall yet
 * (a preview whose migrations have not run) the work runs as before, held by its own filters.
 */
export async function inGroup<T>(db: Db, orgId: string, work: (tx: Db) => Promise<T>, config?: PgTransactionConfig): Promise<T> {
  const walled = await wallReady(db);
  return db.transaction(async (t) => {
    const tx = t as unknown as Db;
    if (!walled) return work(tx);
    if (!nested(db)) {
      await tx.execute(sql`select set_config('cv.org', ${orgId}, true), set_config('role', 'coversight_tenant', true)`);
      return work(tx);
    }
    const [was] = rowsOf<{ org: string | null; role: string }>(await tx.execute(sql`select current_setting('cv.org', true) as org, current_setting('role') as role`));
    await tx.execute(sql`select set_config('cv.org', ${orgId}, true), set_config('role', 'coversight_tenant', true)`);
    const out = await work(tx);
    // A failure rolls the savepoint back, and the settings with it.
    await tx.execute(sql`select set_config('role', ${was?.role ?? 'none'}, true), set_config('cv.org', ${was?.org ?? ''}, true)`);
    return out;
  }, config);
}
