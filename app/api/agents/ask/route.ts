// Ask the operator or accountant copilot.
import { ask } from '../../../../server/agents/service';
import { getDb } from '../../../../server/db/client';
import { limit, RATE, readJson } from '../../../../server/http';
import { errorResponse, viewerFor } from '../../../../server/session';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

export async function POST(req: Request) {
  try {
    const db = getDb();
    const v = await viewerFor(req.headers, db);
    await limit(db, 'agents-ask', RATE.ai, v);
    return Response.json(await ask(db, v, await readJson(req)));
  } catch (err) {
    return errorResponse(err);
  }
}
