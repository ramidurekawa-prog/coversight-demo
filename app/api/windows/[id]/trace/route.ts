// One test's result followed back to what the sources sent (server/trace.ts). Read-only.
import { z } from 'zod';

import { can } from '../../../../../lib/auth/roles.js';
import { getDb } from '../../../../../server/db/client';
import { inGroup } from '../../../../../server/db/tenant';
import { AuthError, errorResponse, viewerFor } from '../../../../../server/session';
import { traceWindow } from '../../../../../server/trace';

export const dynamic = 'force-dynamic';

export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const db = getDb();
    const v = await viewerFor(req.headers, db);
    // The people who may see a location's data history, and those who may see the books it was billed on.
    if (!can(v.role, 'data.history') && !can(v.role, 'books.view')) throw new AuthError(403, 'Only a manager or your accountant can follow a result back to its data.');
    const id = z.uuid().safeParse((await params).id);
    const out = id.success ? await inGroup(db, v.orgId, (tx) => traceWindow(tx, v.orgId, id.data, v.rooms)) : null;
    if (!out) return Response.json({ error: 'That test is not one of yours.' }, { status: 404 });
    // What was billed is for the books only.
    return Response.json(can(v.role, 'books.view') ? out : { ...out, billed: null }, { headers: { 'cache-control': 'no-store' } });
  } catch (err) {
    return errorResponse(err);
  }
}
