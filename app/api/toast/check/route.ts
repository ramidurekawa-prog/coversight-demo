// Check Toast credentials against Toast without storing anything (owner).
import { getDb } from '../../../../server/db/client';
import { limit, RATE, readJson } from '../../../../server/http';
import { AuthError, can, errorResponse, viewerFor } from '../../../../server/session';
import { checkToast } from '../../../../server/toast-conn';

export async function POST(req: Request) {
  try {
    const v = await viewerFor(req.headers, getDb());
    await limit(getDb(), 'toast-check', RATE.toast, v);
    if (!can(v.role, 'group.own')) throw new AuthError(403, 'Only an owner can connect Toast.');
    const res = await checkToast(await readJson(req));
    const { data: _omit, ...safe } = res; // never echo the secret back
    return Response.json(safe);
  } catch (err) {
    return errorResponse(err);
  }
}
