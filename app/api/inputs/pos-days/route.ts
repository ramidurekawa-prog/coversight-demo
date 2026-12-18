// Keep the business days read from dropped Toast export files (server/uploads.ts). Batches of days, never the files:
// the browser reads the files and sends what it read, checked again here. The last batch rebuilds and saves the room's
// Toast summary from every day it holds, then the room's inputs come back as after any save.
import { after } from 'next/server';

import { drainEvents } from '../../../../server/events';
import { getDb } from '../../../../server/db/client';
import { BODY, readJson } from '../../../../server/http';
import { scopedInputs } from '../../../../server/page/inputs';
import { errorResponse, saverFor } from '../../../../server/session';
import { keepExportDays } from '../../../../server/uploads';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

export async function POST(req: Request) {
  try {
    const db = getDb();
    const v = await saverFor(req.headers, db);
    const result = await keepExportDays(db, v, await readJson(req, BODY.large));
    if (!result.saved) return Response.json(result);
    after(() => drainEvents(db, { orgId: v.orgId }).catch(() => null));
    return Response.json({ ...result, ...(await scopedInputs(db, v)) });
  } catch (err) {
    return errorResponse(err);
  }
}
