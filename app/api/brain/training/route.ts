// Training readiness: GET /api/brain/training → how many shared records and
// measured results the network holds against what a model needs. Counts only;
// the examples themselves are never returned. Owner or admin (server/brain.ts).
import { trainingStatus } from '../../../../server/brain';
import { getDb } from '../../../../server/db/client';
import { errorResponse, viewerFor } from '../../../../server/session';

export const dynamic = 'force-dynamic';

export async function GET(req: Request) {
  try {
    const db = getDb();
    const v = await viewerFor(req.headers, db);
    return Response.json(await trainingStatus(db, v));
  } catch (err) {
    return errorResponse(err);
  }
}
