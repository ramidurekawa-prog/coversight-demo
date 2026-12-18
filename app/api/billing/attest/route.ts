// The outside check, from the group's side: list each month's request, or open one for an approved month.
// Opening one is a sensitive change (the statement leaves the group): it needs a recent sign-in.
import { getDb } from '../../../../server/db/client';
import { listAttestations, requestAttestation } from '../../../../server/attest';
import { limit, RATE, readJson } from '../../../../server/http';
import { errorResponse, viewerFor } from '../../../../server/session';
import { stepUp } from '../../../../server/step-up';

export const dynamic = 'force-dynamic';

export async function GET(req: Request) {
  try {
    const db = getDb();
    const v = await viewerFor(req.headers, db);
    return Response.json({ checks: await listAttestations(db, v) }, { headers: { 'Cache-Control': 'private, no-store' } });
  } catch (err) {
    return errorResponse(err);
  }
}

export async function POST(req: Request) {
  try {
    const db = getDb();
    const v = await viewerFor(req.headers, db);
    await limit(db, 'billing-attest', RATE.billing, v);
    const done = await stepUp(db, v, req.headers, 'billing.attest');
    const { period } = ((await readJson(req)) ?? {}) as { period?: unknown };
    const opened = await requestAttestation(db, v, period);
    await done({ period: opened.period });
    // The token is shown this once; only its hash is kept.
    return Response.json({ ...opened, link: `/attest/${opened.token}/`, checks: await listAttestations(db, v) }, { headers: { 'Cache-Control': 'private, no-store' } });
  } catch (err) {
    return errorResponse(err);
  }
}
