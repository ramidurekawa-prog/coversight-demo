// The group's sign-in rules, its people's sign-in methods and its security
// log, for owners and admins. Only an owner changes the rules (PUT).
// GET ?log=1 returns the log; ?log=csv downloads it. POST { action: 'reset-two-step', userId }
// lets an owner reset a member's two-step sign-in (a lost phone).
import { getAuth } from '../../../../server/auth';
import { getDb } from '../../../../server/db/client';
import { orgSecurityLog, orgSecurityView, resetMemberTwoStep, securityCsv, setPolicy } from '../../../../server/security';
import { limit, RATE, readJson } from '../../../../server/http';
import { AuthError, can, errorResponse, viewerFor } from '../../../../server/session';
import { stepUp } from '../../../../server/step-up';

export const dynamic = 'force-dynamic';

export async function GET(req: Request) {
  try {
    const db = getDb();
    const v = await viewerFor(req.headers, db);
    if (!can(v.role, 'group.manage')) throw new AuthError(403, 'Only an owner or admin can see the group’s security settings.');
    const log = new URL(req.url).searchParams.get('log');
    if (log === 'csv') {
      return new Response(securityCsv(await orgSecurityLog(db, v, 5000)), { headers: { 'content-type': 'text/csv; charset=utf-8', 'content-disposition': 'attachment; filename="coversight-security-log.csv"', 'cache-control': 'no-store' } });
    }
    if (log) return Response.json({ events: await orgSecurityLog(db, v) }, { headers: { 'cache-control': 'no-store' } });
    return Response.json(await orgSecurityView(db, v), { headers: { 'cache-control': 'no-store' } });
  } catch (err) {
    return errorResponse(err);
  }
}

export async function PUT(req: Request) {
  try {
    const db = getDb();
    const v = await viewerFor(req.headers, db);
    await limit(db, 'org-security', RATE.admin, v);
    if (!can(v.role, 'group.own')) throw new AuthError(403, 'Only an owner can change the group’s sign-in rules.');
    // The change itself is logged as policy.changed (server/security.ts).
    await stepUp(db, v, req.headers, 'policy.change');
    const session = await getAuth().api.getSession({ headers: req.headers });
    if (!session) throw new AuthError(401, 'Sign in first.');
    const facts = { ...(session.session as unknown as { createdAt: Date; authMethod?: string | null; twoStepAt?: Date | null }), twoFactorEnabled: (session.user as { twoFactorEnabled?: boolean | null }).twoFactorEnabled };
    return Response.json(await setPolicy(db, v, await readJson(req), facts, req.headers));
  } catch (err) {
    return errorResponse(err);
  }
}

export async function POST(req: Request) {
  try {
    const db = getDb();
    const v = await viewerFor(req.headers, db);
    await limit(db, 'org-two-step', RATE.admin, v);
    if (!can(v.role, 'group.own')) throw new AuthError(403, 'Only an owner can reset someone’s two-step sign-in.');
    const session = await getAuth().api.getSession({ headers: req.headers });
    if (!session) throw new AuthError(401, 'Sign in first.');
    const b = (await readJson(req)) as { action?: string } | null;
    if (b?.action !== 'reset-two-step') throw new AuthError(403, 'Unknown action.');
    return Response.json(await resetMemberTwoStep(db, v, b, session.session as unknown as { createdAt: Date; twoStepAt?: Date | null }, req.headers));
  } catch (err) {
    return errorResponse(err);
  }
}
