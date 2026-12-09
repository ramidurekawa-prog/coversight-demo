import { getDb } from '../../../../server/db/client';
import { finalizeInvoice, listInvoices, shown } from '../../../../server/billing';
import { limit, RATE, readJson } from '../../../../server/http';
import { errorResponse, viewerFor } from '../../../../server/session';
import { stepUp } from '../../../../server/step-up';

export async function POST(req: Request) {
  try {
    const db = getDb();
    const v = await viewerFor(req.headers, db);
    await limit(db, 'billing-finalize', RATE.billing, v);
    const done = await stepUp(db, v, req.headers, 'billing.finalize');
    const { period } = ((await readJson(req)) ?? {}) as { period?: unknown };
    const invoice = await finalizeInvoice(db, v, period);
    await done({ period: typeof period === 'string' ? period : null });
    return Response.json({ invoice: shown(invoice), invoices: await listInvoices(db, v.orgId) });
  } catch (err) {
    return errorResponse(err);
  }
}
