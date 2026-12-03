// Team Coach: POST /api/page/staff/coach { room, person?, question? } → { text, by }.
// Claude talks the computed read through when ANTHROPIC_API_KEY is set; otherwise Coversight's own words.
import { getDb } from '../../../../../server/db/client';
import { staffCoach } from '../../../../../server/page/staff';
import { limit, RATE, readJson } from '../../../../../server/http';
import { errorResponse, viewerFor } from '../../../../../server/session';

export const dynamic = 'force-dynamic';

export async function POST(req: Request) {
  try {
    const db = getDb();
    const v = await viewerFor(req.headers, db);
    await limit(db, 'staff-coach', RATE.ai, v);
    return Response.json(await staffCoach(db, v, await readJson(req)));
  } catch (err) {
    return errorResponse(err);
  }
}
