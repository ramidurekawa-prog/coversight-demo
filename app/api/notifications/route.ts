// The bell: list notifications, or mark some (or 'all') read.
import { getDb } from '../../../server/db/client';
import { inGroup } from '../../../server/db/tenant';
import { listNotifications, markRead } from '../../../server/notify';
import { readJson } from '../../../server/http';
import { errorResponse, saverFor, viewerFor } from '../../../server/session';

export const dynamic = 'force-dynamic';

export async function GET(req: Request) {
  try {
    const db = getDb();
    const v = await viewerFor(req.headers, db);
    return Response.json(await inGroup(db, v.orgId, (tx) => listNotifications(tx, v)));
  } catch (err) {
    return errorResponse(err);
  }
}

export async function POST(req: Request) {
  try {
    const db = getDb();
    const v = await saverFor(req.headers, db);
    const { ids } = ((await readJson(req)) ?? {}) as { ids?: unknown };
    await markRead(db, v, ids);
    return Response.json(await inGroup(db, v.orgId, (tx) => listNotifications(tx, v)));
  } catch (err) {
    return errorResponse(err);
  }
}
