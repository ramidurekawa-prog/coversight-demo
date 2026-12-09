// Check, then store the credentials sealed (owner).
import { getDb } from '../../../../server/db/client';
import { limit, RATE, readJson } from '../../../../server/http';
import { errorResponse, viewerFor } from '../../../../server/session';
import { connectToast } from '../../../../server/toast-conn';
import { stepUp } from '../../../../server/step-up';

export async function POST(req: Request) {
  try {
    const db = getDb();
    const v = await viewerFor(req.headers, db);
    await limit(db, 'toast-connect', RATE.toast, v);
    const done = await stepUp(db, v, req.headers, 'toast.connect');
    const res = await connectToast(db, v, await readJson(req));
    if (res.connected) await done();
    if (!res.connected && 'check' in res && res.check) { const { data: _omit, ...safe } = res.check; return Response.json({ connected: false, check: safe }); }
    return Response.json(res);
  } catch (err) {
    return errorResponse(err);
  }
}
