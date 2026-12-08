import { getDb } from '../../../../server/db/client';
import { errorResponse, saverFor } from '../../../../server/session';
import { disconnectToast } from '../../../../server/toast-conn';
import { stepUp } from '../../../../server/step-up';

export async function POST(req: Request) {
  try {
    const db = getDb();
    const v = await saverFor(req.headers, db);
    const done = await stepUp(db, v, req.headers, 'toast.disconnect');
    await disconnectToast(db, v);
    await done();
    return Response.json({ connection: null });
  } catch (err) {
    return errorResponse(err);
  }
}
