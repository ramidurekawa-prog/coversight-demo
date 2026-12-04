// Public industry data for one room: GET /api/network/industry?room=<id> →
// the points on file (fed with a key, or entered by hand under
// `industry.entries`), each feed's state, and what is missing. Never pooled,
// never a key or a feed's error text. A sample group gets the empty form.
import { getDb } from '../../../../server/db/client';
import { industryRoom } from '../../../../server/network-view';
import { errorResponse, viewerFor } from '../../../../server/session';

export const dynamic = 'force-dynamic';

export async function GET(req: Request) {
  try {
    const db = getDb();
    const v = await viewerFor(req.headers, db);
    return Response.json(await industryRoom(db, v, new URL(req.url).searchParams.get('room')));
  } catch (err) {
    return errorResponse(err);
  }
}
