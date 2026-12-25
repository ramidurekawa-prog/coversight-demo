// Billing: pricing, invoices, and this month so far (owner, admin, and the accountant who approves the period).
import { getDb } from '../../../server/db/client';
import { inGroup } from '../../../server/db/tenant';
import { previewInvoices, pricingFor } from '../../../server/billing';
import { periodOf } from '../../../lib/data/billing.js';
import { AuthError, can, errorResponse, viewerFor } from '../../../server/session';

export const dynamic = 'force-dynamic';

export async function GET(req: Request) {
  try {
    const db = getDb();
    const v = await viewerFor(req.headers, db);
    if (!can(v.role, 'books.view')) throw new AuthError(403, 'Only an owner, admin or accountant can see billing.');
    const current = periodOf(new Date());
    // This month so far is worked out on every look and stored by none of them (F33): a read never changes a row.
    return Response.json({ ...(await inGroup(db, v.orgId, async (tx) => ({ pricing: await pricingFor(tx, v.orgId), invoices: await previewInvoices(tx, v.orgId, current) }))), current, stripe: !!process.env.STRIPE_SECRET_KEY });
  } catch (err) {
    return errorResponse(err);
  }
}
