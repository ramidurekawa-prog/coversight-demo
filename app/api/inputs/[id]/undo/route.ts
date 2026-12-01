// Undo one entry: only the one a room holds now, in one of the viewer's rooms.
import { after } from 'next/server';

import { drainEvents } from '../../../../../server/events';
import { getDb } from '../../../../../server/db/client';
import { scopedInputs, undoChecked } from '../../../../../server/page/inputs';
import { errorResponse, viewerFor } from '../../../../../server/session';

export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  try {
    const db = getDb();
    const v = await viewerFor(req.headers, db);
    const { id } = await ctx.params;
    await undoChecked(db, v, id);
    // New data: the save's outbox event is worked once the reply has gone (Mise re-reads the group), so saving stays fast.
    // If this server dies first, the next job run picks the event up.
    after(() => drainEvents(db, { orgId: v.orgId }).catch(() => null));
    return Response.json(await scopedInputs(db, v));
  } catch (err) {
    return errorResponse(err);
  }
}
