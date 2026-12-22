// The original of one supplier invoice, as it was photographed or sent.
import { billDoc } from '../../../../server/bills';
import { getDb } from '../../../../server/db/client';
import { errorResponse, viewerFor } from '../../../../server/session';

export const dynamic = 'force-dynamic';

export async function GET(req: Request) {
  try {
    const db = getDb();
    const v = await viewerFor(req.headers, db);
    const doc = await billDoc(db, v, new URL(req.url).searchParams.get('id'));
    // A stranger may have emailed this file: it is only ever a picture or a PDF, never a page that can run.
    return new Response(new Uint8Array(doc.bytes), { headers: { 'content-type': doc.type, 'content-disposition': 'inline', 'cache-control': 'private, max-age=3600', 'x-content-type-options': 'nosniff', ...(doc.type === 'application/pdf' ? {} : { 'content-security-policy': "default-src 'none'; sandbox" }) } });
  } catch (err) {
    return errorResponse(err);
  }
}
