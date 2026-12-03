// Your own sign-in security: two-step, passkeys, the devices signed in as you
// and your recent security events. POST signs one device out. A session that
// still owes a sign-in step is refused here with the step as `reason`, which
// is how the sign-in screen learns what to ask for next.
import { sessionTokenFrom } from '../../../../server/auth-store';
import { getDb } from '../../../../server/db/client';
import { accountSecurity, revokeDevice } from '../../../../server/security';
import { limit, RATE, readJson } from '../../../../server/http';
import { errorResponse, viewerFor } from '../../../../server/session';

export const dynamic = 'force-dynamic';

export async function GET(req: Request) {
  try {
    const db = getDb();
    const v = await viewerFor(req.headers, db);
    return Response.json(await accountSecurity(db, v, sessionTokenFrom(req.headers)), { headers: { 'cache-control': 'no-store' } });
  } catch (err) {
    return errorResponse(err);
  }
}

export async function POST(req: Request) {
  try {
    const db = getDb();
    const v = await viewerFor(req.headers, db);
    await limit(db, 'account-security', RATE.admin, { userId: v.userId });
    return Response.json(await revokeDevice(db, v, await readJson(req), req.headers));
  } catch (err) {
    return errorResponse(err);
  }
}
