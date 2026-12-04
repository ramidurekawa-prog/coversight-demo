// Finish a new account: the person's name and, unless they joined by invite, their workspace.
import { setupAccount } from '../../../../server/account';
import { getDb } from '../../../../server/db/client';
import { limitSaves, readJson } from '../../../../server/http';
import { errorResponse, setOrgCookie, signedInFor } from '../../../../server/session';

export const dynamic = 'force-dynamic';

export async function POST(req: Request) {
  try {
    const session = await signedInFor(req.headers);
    // No group yet, so the everyday-save count is the person's own.
    await limitSaves(getDb(), { userId: session.user.id });
    const out = await setupAccount(getDb(), session.user.id, !!(session.user as { isAnonymous?: boolean }).isAnonymous, await readJson(req));
    return Response.json(out, { headers: { 'set-cookie': setOrgCookie(out.orgId) } });
  } catch (err) {
    return errorResponse(err);
  }
}
