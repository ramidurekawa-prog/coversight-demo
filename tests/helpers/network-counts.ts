// A real group that counts toward the network (server/network.ts counts()): marked a pilot by
// Coversight staff and with a live POS feed. Tests that pool use it beside the owner's yes.
import { sql } from 'drizzle-orm';

import type { Db } from '../../server/db/client';
import { orgs, posDays } from '../../server/db/schema';
import { LIVE_MIN } from '../../server/network';

/** Days from a nightly Toast file in a room no page reads, ending today and ending at each `at`, so any clock a test uses sees them. */
export async function counting(db: Db, orgId: string, { at = [] as Date[], room = '__live_check' } = {}) {
  await db.update(orgs).set({ meta: sql`jsonb_set(${orgs.meta}, '{account}', '"pilot"')` }).where(sql`${orgs.id} = ${orgId}`);
  const days = new Set<string>();
  for (const end of [new Date(), ...at]) for (let i = 0; i < LIVE_MIN.days; i++) days.add(new Date(end.getTime() - i * 86_400_000).toISOString().slice(0, 10));
  const rows = [...days].map((day) => ({ orgId, roomId: room, day, source: 'toast-sftp', items: [], orders: [], time: [], payments: [] }));
  if (rows.length) await db.insert(posDays).values(rows).onConflictDoNothing();
}
