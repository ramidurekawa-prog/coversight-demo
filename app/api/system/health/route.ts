// The operator's health summary for the group in view: what is waiting, stuck or failing.
// Read-only, for the people who run the group; counts and ages only (server/ops-health.ts).
// What each alert means and the safe thing to do: docs/release/RUNBOOK.md.
import { getDb } from '../../../../server/db/client';
import { opsHealth } from '../../../../server/ops-health';
import { errorResponse, viewerFor } from '../../../../server/session';

export const dynamic = 'force-dynamic';

export async function GET(req: Request) {
  try {
    const db = getDb();
    const v = await viewerFor(req.headers, db);
    return Response.json(await opsHealth(db, v));
  } catch (err) {
    return errorResponse(err);
  }
}
