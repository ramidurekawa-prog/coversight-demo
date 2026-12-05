// Restaurants like yours, for the people who run the group: GET /api/network/status
// → whether this group shares, how big the pool is against the floor (other
// groups only, coarse counts), and each model's state in plain words
// (server/network-layer.ts shownSummary: never params, ids, examples or exact counts).
// Owner and admin only (can(role, 'group.manage')). A sample group gets the off form.
import { getDb } from '../../../../server/db/client';
import { networkStatus } from '../../../../server/network-view';
import { errorResponse, viewerFor } from '../../../../server/session';

export const dynamic = 'force-dynamic';

export async function GET(req: Request) {
  try {
    const db = getDb();
    const v = await viewerFor(req.headers, db);
    return Response.json(await networkStatus(db, v));
  } catch (err) {
    return errorResponse(err);
  }
}
