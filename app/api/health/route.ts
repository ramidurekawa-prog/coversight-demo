// Uptime check: is the database reachable, and is its schema the one this code was built for? Secret-free.
// Read every few minutes by .github/workflows/uptime.yml (RUNBOOK "Uptime check").
// `schema`: 'current' when every migration this build ships has been applied, 'behind' when some have not
// (a deploy whose migrations failed: the code would query tables or columns that are not there),
// 'unknown' when the migration log can't be read. Only counts are compared; nothing is named.
// `wall`: whether the database itself keeps groups apart (server/db/tenant.ts). Reported, never a reason to be down.
import { sql } from 'drizzle-orm';

import journal from '../../../server/db/migrations/meta/_journal.json';
import { getDb, hasDatabase } from '../../../server/db/client';
import { wallReady } from '../../../server/db/tenant';

export const dynamic = 'force-dynamic';

const SHIPPED = (journal as { entries: unknown[] }).entries.length;

export async function GET() {
  if (!hasDatabase()) return Response.json({ ok: false, database: 'not configured' }, { status: 503 });
  try {
    await getDb().execute(sql`select 1`);
  } catch {
    return Response.json({ ok: false, database: 'unreachable' }, { status: 503 });
  }
  let schema: 'current' | 'behind' | 'unknown' = 'unknown';
  try {
    const rows = (await getDb().execute(sql`select count(*)::int as n from drizzle.__drizzle_migrations`)) as unknown as { n: number }[] | { rows: { n: number }[] };
    const n = Array.isArray(rows) ? rows[0]?.n : rows.rows?.[0]?.n;
    if (typeof n === 'number') schema = n >= SHIPPED ? 'current' : 'behind';
  } catch { /* the log is not readable: say so, the database itself answered */ }
  const wall = await wallReady(getDb()).catch(() => false);
  return Response.json({ ok: schema !== 'behind', database: 'ok', schema, wall: wall ? 'up' : 'missing' }, { status: schema === 'behind' ? 503 : 200 });
}
