// A group's company sign-in, owner only: add a provider, read what to paste
// into it, check the DNS record that proves the domain, or remove it.
import { addCompanySignIn, removeCompanySignIn, setupDetails, verifyCompanyDomain } from '../../../../server/company-sso';
import { getDb } from '../../../../server/db/client';
import { InputError } from '../../../../server/org';
import { limit, RATE, readJson } from '../../../../server/http';
import { AuthError, can, errorResponse, viewerFor } from '../../../../server/session';
import { stepUp } from '../../../../server/step-up';

export const dynamic = 'force-dynamic';

export async function POST(req: Request) {
  try {
    const db = getDb();
    const v = await viewerFor(req.headers, db);
    await limit(db, 'org-sso', RATE.admin, v);
    if (!can(v.role, 'group.own')) throw new AuthError(403, 'Only an owner can set up company sign-in.');
    const b = (await readJson(req)) as { action?: string; providerId?: string } | null;
    // Adding, proving or removing a provider changes who can get in (each logged by server/company-sso.ts); reading its setup details does not.
    if (b?.action === 'add' || b?.action === 'verify' || b?.action === 'remove') await stepUp(db, v, req.headers, 'sso.change');
    if (b?.action === 'add') return Response.json(await addCompanySignIn(db, v, b, req.headers));
    if (b?.action === 'verify') return Response.json(await verifyCompanyDomain(db, v, b, req.headers));
    if (b?.action === 'remove') return Response.json(await removeCompanySignIn(db, v, b, req.headers));
    if (b?.action === 'details' && typeof b.providerId === 'string') return Response.json(await setupDetails(db, v, b.providerId));
    throw new InputError('Unknown action.');
  } catch (err) {
    return errorResponse(err);
  }
}
