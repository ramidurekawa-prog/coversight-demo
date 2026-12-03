// Automatic adding and removing of people from the group's identity provider
// (SCIM), owner only: see whether it is on, make or replace the secret the
// provider uses (shown once), or turn it off.
import { getAuth } from '../../../../server/auth';
import { getDb } from '../../../../server/db/client';
import { InputError } from '../../../../server/org';
import { scimNewToken, scimOff, scimStatus } from '../../../../server/scim';
import { limit, RATE, readJson } from '../../../../server/http';
import { AuthError, can, errorResponse, viewerFor } from '../../../../server/session';

export const dynamic = 'force-dynamic';

const base = () => String(getAuth().options.baseURL ?? '').replace(/\/+$/, '');

export async function GET(req: Request) {
  try {
    const db = getDb();
    const v = await viewerFor(req.headers, db);
    return Response.json(await scimStatus(db, v, base()), { headers: { 'cache-control': 'no-store' } });
  } catch (err) {
    return errorResponse(err);
  }
}

export async function POST(req: Request) {
  try {
    const db = getDb();
    const v = await viewerFor(req.headers, db);
    await limit(db, 'org-scim', RATE.admin, v);
    if (!can(v.role, 'group.own')) throw new AuthError(403, 'Only an owner can set up automatic adding and removing of people.');
    const b = (await readJson(req)) as { action?: string } | null;
    if (b?.action === 'off') return Response.json(await scimOff(db, v, req.headers, base()));
    if (b?.action === 'new-secret') {
      const session = await getAuth().api.getSession({ headers: req.headers });
      if (!session) throw new AuthError(401, 'Sign in first.');
      return Response.json(await scimNewToken(db, v, session.session as unknown as { createdAt: Date; twoStepAt?: Date | null }, req.headers, base()), { headers: { 'cache-control': 'no-store' } });
    }
    throw new InputError('Unknown action.');
  } catch (err) {
    return errorResponse(err);
  }
}
