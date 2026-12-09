// One stored table as a CSV download (owner only): ?table=std_lines&room=&from=&to=.
// Streamed a page at a time; the one-file export leaves these tables out
// because a year of one location is close to a million lines. Never a name
// directory or what a source sent as-is.
import { z } from 'zod';

import { can } from '../../../../lib/auth/roles.js';
import { getDb } from '../../../../server/db/client';
import { limit, RATE } from '../../../../server/http';
import { InputError } from '../../../../server/org';
import { AuthError, errorResponse, viewerFor } from '../../../../server/session';
import { DOWNLOADS, downloadTable, type DownloadTable } from '../../../../server/storage-reads';
import { stepUp } from '../../../../server/step-up';

export const dynamic = 'force-dynamic';

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const query = z.object({
  table: z.enum(Object.keys(DOWNLOADS) as [DownloadTable, ...DownloadTable[]]),
  room: z.string().min(1).max(60).optional(),
  from: day.optional(),
  to: day.optional(),
});

export async function GET(req: Request) {
  try {
    const db = getDb();
    const v = await viewerFor(req.headers, db);
    if (!can(v.role, 'group.own')) throw new AuthError(403, 'Only an owner can download the group’s stored data.');
    const q = query.safeParse(Object.fromEntries(new URL(req.url).searchParams));
    if (!q.success) throw new InputError(`table must be one of ${Object.keys(DOWNLOADS).join(', ')}; from and to are YYYY-MM-DD`);
    await limit(db, 'export', RATE.export, { userId: v.userId });
    const done = await stepUp(db, v, req.headers, 'data.export');
    const { table, room, from, to } = q.data;
    await done({ what: table });
    const pages = downloadTable(db, v.orgId, table, { roomIds: room ? [room] : v.rooms, from, to });
    const enc = new TextEncoder();
    const body = new ReadableStream<Uint8Array>({
      async pull(c) {
        const next = await pages.next();
        if (next.done) c.close(); else c.enqueue(enc.encode(next.value));
      },
    });
    const name = `coversight-${table.replace(/_/g, '-')}${room ? `-${room.replace(/[^a-z0-9-]/gi, '')}` : ''}${from ? `-from-${from}` : ''}${to ? `-to-${to}` : ''}.csv`;
    return new Response(body, { headers: { 'content-type': 'text/csv; charset=utf-8', 'content-disposition': `attachment; filename="${name}"`, 'cache-control': 'no-store' } });
  } catch (err) {
    return errorResponse(err);
  }
}
