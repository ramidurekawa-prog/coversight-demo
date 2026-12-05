// The Today page: the room's queue state and who did what today (GET ?room=),
// or one decision on one card (POST { roomId, op, cardId }).
import { handingJson } from '../../../../server/actions';
import { getDb } from '../../../../server/db/client';
import { actOnToday, loadToday } from '../../../../server/page/today';
import { readJson } from '../../../../server/http';
import { errorResponse, saverFor, viewerFor } from '../../../../server/session';

export const dynamic = 'force-dynamic';

export async function GET(req: Request) {
  try {
    const db = getDb();
    const v = await viewerFor(req.headers, db);
    // A read can write the queue's marks (keepMarks), and a decision writes the queue: either way its new version goes back (server/actions.ts handing).
    return await handingJson(db, v, () => loadToday(db, v, new URL(req.url).searchParams.get('room')));
  } catch (err) {
    return errorResponse(err);
  }
}

export async function POST(req: Request) {
  try {
    const db = getDb();
    const v = await saverFor(req.headers, db);
    const body = await readJson(req);
    return await handingJson(db, v, () => actOnToday(db, v, body));
  } catch (err) {
    return errorResponse(err);
  }
}
