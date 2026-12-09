// Turn a recording of what someone said into words, with the room's own names (never saved).
import { getDb } from '../../../../server/db/client';
import { BODY, limit, RATE, readJson } from '../../../../server/http';
import { errorResponse, viewerFor } from '../../../../server/session';
import { hearAudio } from '../../../../server/hear';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

export async function POST(req: Request) {
  try {
    const db = getDb();
    const v = await viewerFor(req.headers, db);
    await limit(db, 'hear', RATE.extract, v);
    return Response.json(await hearAudio(db, v, await readJson(req, BODY.large)));
  } catch (err) {
    return errorResponse(err);
  }
}
