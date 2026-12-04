// Restaurants like yours: GET /api/network?room=<id> → whether this group shares
// and what restaurants like this room in other groups learned (server/network.ts).
// Counts and shares of sales only; no other group's name, room or figure.
import { getDb } from '../../../server/db/client';
import { networkRoom } from '../../../server/network-view';
import { errorResponse, viewerFor } from '../../../server/session';

export const dynamic = 'force-dynamic';

export async function GET(req: Request) {
  try {
    const db = getDb();
    const v = await viewerFor(req.headers, db);
    return Response.json(await networkRoom(db, v, new URL(req.url).searchParams.get('room')));
  } catch (err) {
    return errorResponse(err);
  }
}
