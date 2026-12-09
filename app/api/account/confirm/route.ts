// "Confirm it's you" before a sensitive change (server/step-up.ts).
// GET: how this person confirms (authenticator, password or signing in again) and whether this session is still fresh.
// POST { password }: confirm with the password; the session then counts as fresh for 30 minutes.
import { getDb } from '../../../../server/db/client';
import { limit, RATE, readJson } from '../../../../server/http';
import { errorResponse, viewerFor } from '../../../../server/session';
import { confirmPassword, confirmWays } from '../../../../server/step-up';

export const dynamic = 'force-dynamic';

export async function GET(req: Request) {
  try {
    const db = getDb();
    await viewerFor(req.headers, db);
    return Response.json(await confirmWays(db, req.headers));
  } catch (err) {
    return errorResponse(err);
  }
}

export async function POST(req: Request) {
  try {
    const db = getDb();
    const v = await viewerFor(req.headers, db);
    // Slows guessing the password from an open session.
    await limit(db, 'confirm', RATE.confirm, v);
    return Response.json(await confirmPassword(db, v, req.headers, await readJson(req)));
  } catch (err) {
    return errorResponse(err);
  }
}
