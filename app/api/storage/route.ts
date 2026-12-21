// What a location's stored data shows (GET ?room=): supplier prices over time
// and the ones that rose, hours scheduled beside hours worked, days a source
// corrected later, and whether each feed is landing. Managers of that room.
import { z } from 'zod';

import { can } from '../../../lib/auth/roles.js';
import { getDb } from '../../../server/db/client';
import { inGroup } from '../../../server/db/tenant';
import { InputError } from '../../../server/org';
import { AuthError, errorResponse, viewerFor } from '../../../server/session';
import { storageReads } from '../../../server/storage-reads';

export const dynamic = 'force-dynamic';

const roomId = z.string().min(1).max(60);

export async function GET(req: Request) {
  try {
    const db = getDb();
    const v = await viewerFor(req.headers, db);
    if (!can(v.role, 'data.history')) throw new AuthError(403, 'Only a manager of this location can see its data history.');
    const p = roomId.safeParse(new URL(req.url).searchParams.get('room'));
    if (!p.success) throw new InputError('room is required');
    if (v.rooms && !v.rooms.includes(p.data)) throw new AuthError(403, 'That room is not one of yours.');
    return Response.json(await inGroup(db, v.orgId, (tx) => storageReads(tx, v.orgId, p.data)), { headers: { 'cache-control': 'no-store' } });
  } catch (err) {
    return errorResponse(err);
  }
}
