// A conversation with Sous (docs/CONVERSATIONS.md). GET /api/sous/converse?room=<id> → this
// person's saved conversation in the room, to resume it; POST { roomId, page?, text? | answer? |
// pick? | quote? | reset? } → one turn. The thread is the person's own and is read from what
// the server saved, never from the request.
import { loadTalkFor, talkSous } from '../../../../server/ai/sous';
import { getDb } from '../../../../server/db/client';
import { readJson } from '../../../../server/http';
import { errorResponse, viewerFor } from '../../../../server/session';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

export async function GET(req: Request) {
  try {
    const db = getDb();
    const v = await viewerFor(req.headers, db);
    return Response.json(await loadTalkFor(db, v, new URL(req.url).searchParams.get('room')));
  } catch (err) {
    return errorResponse(err);
  }
}

export async function POST(req: Request) {
  try {
    const db = getDb();
    const v = await viewerFor(req.headers, db);
    return Response.json(await talkSous(db, v, await readJson(req)));
  } catch (err) {
    return errorResponse(err);
  }
}
