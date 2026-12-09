import { getDb } from '../../../../server/db/client';
import { draftInvoice, listInvoices, shown } from '../../../../server/billing';
import { limit, RATE, readJson } from '../../../../server/http';
import { AuthError, can, errorResponse, viewerFor } from '../../../../server/session';

export async function POST(req: Request) {
  try {
    const db = getDb();
    const v = await viewerFor(req.headers, db);
    await limit(db, 'billing-draft', RATE.billing, v);
    if (!can(v.role, 'group.manage')) throw new AuthError(403, 'Only an owner or admin can recalculate an invoice.');
    const { period } = ((await readJson(req)) ?? {}) as { period?: string };
    const invoice = await draftInvoice(db, v.orgId, String(period));
    return Response.json({ invoice: shown(invoice), invoices: await listInvoices(db, v.orgId) });
  } catch (err) {
    return errorResponse(err);
  }
}
