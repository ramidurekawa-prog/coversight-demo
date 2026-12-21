// The verified record: GET /api/brain/verified?format=json|csv|text → every
// result a test verified for the viewer's group, reversed ones listed and no
// longer counted, for a lender, landlord or buyer. A sample group's is stamped
// 'Sample data'. Owner, admin or accountant (server/brain.ts).
import { verifiedFor } from '../../../../server/brain';
import { getDb } from '../../../../server/db/client';
import { inGroup } from '../../../../server/db/tenant';
import { errorResponse, viewerFor } from '../../../../server/session';

export const dynamic = 'force-dynamic';

export async function GET(req: Request) {
  try {
    const db = getDb();
    const v = await viewerFor(req.headers, db);
    const out = await inGroup(db, v.orgId, (tx) => verifiedFor(tx, v, { format: new URL(req.url).searchParams.get('format') || 'json' }));
    if (out.kind === 'json') return Response.json(out.body);
    const csv = out.kind === 'csv';
    return new Response(out.body, { headers: { 'content-type': csv ? 'text/csv; charset=utf-8' : 'text/plain; charset=utf-8', 'content-disposition': `attachment; filename="verified-record.${csv ? 'csv' : 'txt'}"`, 'cache-control': 'no-store' } });
  } catch (err) {
    return errorResponse(err);
  }
}
