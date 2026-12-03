// Save hand-entered rows (recipes, counts, invoices…) for one room and kind.
// The rows are checked again on the server with the screen's own rules.
import { after } from 'next/server';

import { drainEvents } from '../../../server/events';
import { getDb } from '../../../server/db/client';
import { commitChecked, scopedInputs } from '../../../server/page/inputs';
import { BODY, readJson } from '../../../server/http';
import { errorResponse, viewerFor } from '../../../server/session';

export async function POST(req: Request) {
  try {
    const db = getDb();
    const v = await viewerFor(req.headers, db);
    const result = await commitChecked(db, v, await readJson(req, BODY.large));
    // New data: the save's outbox event is worked once the reply has gone (Mise re-reads the group), so saving stays fast.
    // If this server dies first, the next job run picks the event up.
    after(() => drainEvents(db, { orgId: v.orgId }).catch(() => null));
    return Response.json({ ...result, ...(await scopedInputs(db, v)) });
  } catch (err) {
    return errorResponse(err);
  }
}
