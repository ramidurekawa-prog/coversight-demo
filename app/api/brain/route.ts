// The brain for one room: GET /api/brain?room=<id> → the kind of place and the
// calls it can make there, what the room's taps taught it (counts and lessons),
// whether approved changes show in the data, which ranking is in use and the
// room's alternating-day tests (server/brain.ts, docs/BRAIN.md). Read-only.
import { brainRoom } from '../../../server/brain';
import { getDb } from '../../../server/db/client';
import { inGroup } from '../../../server/db/tenant';
import { errorResponse, viewerFor } from '../../../server/session';

export const dynamic = 'force-dynamic';

export async function GET(req: Request) {
  try {
    const db = getDb();
    const v = await viewerFor(req.headers, db);
    return Response.json(await inGroup(db, v.orgId, (tx) => brainRoom(tx, v, new URL(req.url).searchParams.get('room'))));
  } catch (err) {
    return errorResponse(err);
  }
}
