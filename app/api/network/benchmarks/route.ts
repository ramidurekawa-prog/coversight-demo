// Restaurants like yours, as benchmarks: GET /api/network/benchmarks?room=<id>
// → where this room sits among restaurants like it in other groups, as a fifth
// (lib/ai/benchmarks.js). Bands only: never another restaurant's value, a cut
// point, an id or a dollar. Off below the floors, for a sample group, and for
// anything Simulated (server/network-layer.ts benchmarksFor).
import { getDb } from '../../../../server/db/client';
import { benchmarksRoom } from '../../../../server/network-view';
import { errorResponse, viewerFor } from '../../../../server/session';

export const dynamic = 'force-dynamic';

export async function GET(req: Request) {
  try {
    const db = getDb();
    const v = await viewerFor(req.headers, db);
    return Response.json(await benchmarksRoom(db, v, new URL(req.url).searchParams.get('room')));
  } catch (err) {
    return errorResponse(err);
  }
}
