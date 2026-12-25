import { getTableName, sql, type Table } from 'drizzle-orm';

import type { Db } from '../../server/db/client';

/**
 * The history tables refuse a delete or an edit (migration 0027). A test that builds a case by removing
 * rows lifts the lock for that one step, as only the tables' owner can, and puts it back.
 */
export async function unlocked<T>(db: Db, table: Table, work: () => PromiseLike<T>): Promise<T> {
  const name = sql.identifier(getTableName(table));
  await db.execute(sql`alter table ${name} disable trigger user`);
  try { return await work(); } finally { await db.execute(sql`alter table ${name} enable trigger user`); }
}
