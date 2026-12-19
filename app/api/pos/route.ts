// POS feeds that need no Toast API key (Toast's nightly export, Square, Clover): status only, never a secret.
import { getDb } from '../../../server/db/client';
import { feedStatus } from '../../../server/pos-feeds';
import { errorResponse, viewerFor } from '../../../server/session';

export const dynamic = 'force-dynamic';

export async function GET(req: Request) {
  try {
    const db = getDb();
    const v = await viewerFor(req.headers, db);
    return Response.json(await feedStatus(db, v.orgId));
  } catch (err) {
    return errorResponse(err);
  }
}
