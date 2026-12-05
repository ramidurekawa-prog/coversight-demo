import { getDb } from '../../../../server/db/client';
import { errorResponse, saverFor } from '../../../../server/session';
import { disconnectToast } from '../../../../server/toast-conn';

export async function POST(req: Request) {
  try {
    const db = getDb();
    const v = await saverFor(req.headers, db);
    await disconnectToast(db, v);
    return Response.json({ connection: null });
  } catch (err) {
    return errorResponse(err);
  }
}
