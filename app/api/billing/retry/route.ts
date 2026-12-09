// Retry Stripe delivery of a final invoice whose delivery stopped (owner).
import { getDb } from '../../../../server/db/client';
import { listInvoices, retryDelivery, shown } from '../../../../server/billing';
import { limit, RATE, readJson } from '../../../../server/http';
import { errorResponse, viewerFor } from '../../../../server/session';

export async function POST(req: Request) {
  try {
    const db = getDb();
    const v = await viewerFor(req.headers, db);
    await limit(db, 'billing-retry', RATE.billing, v);
    const { period } = ((await readJson(req)) ?? {}) as { period?: unknown };
    const invoice = await retryDelivery(db, v, period);
    return Response.json({ invoice: shown(invoice), invoices: await listInvoices(db, v.orgId) });
  } catch (err) {
    return errorResponse(err);
  }
}
