// Square or Clover sends the owner back here after they sign in on its site. The signed state says who started it
// and for which group (server/pos-feeds.ts finishOAuth); the answer is always a trip back to Connect your POS.
import { getDb } from '../../../../../server/db/client';
import { limit, RATE } from '../../../../../server/http';
import { finishOAuth } from '../../../../../server/pos-feeds';
import { AuthError, can, errorResponse, viewerFor } from '../../../../../server/session';

export const dynamic = 'force-dynamic';

const back = (req: Request, q: Record<string, string>) => Response.redirect(new URL(`/connect/?${new URLSearchParams(q)}`, req.url), 303);

export async function GET(req: Request, { params }: { params: Promise<{ provider: string }> }) {
  const { provider } = await params;
  if (provider !== 'square' && provider !== 'clover') return Response.json({ error: 'Not a POS this site connects.' }, { status: 404 });
  const url = new URL(req.url);
  try {
    const db = getDb();
    const v = await viewerFor(req.headers, db);
    if (!can(v.role, 'group.own')) throw new AuthError(403, 'Only an owner can connect the POS.');
    await limit(db, 'pos-connect', RATE.toast, v);
    // The person said no on the POS's own page.
    if (url.searchParams.get('error')) return back(req, { pos: provider, error: 'You didn’t give access, so nothing was connected.' });
    const r = await finishOAuth(db, v, provider, { code: url.searchParams.get('code'), state: url.searchParams.get('state'), merchantId: url.searchParams.get('merchant_id') });
    return back(req, { pos: provider, connected: '1', matched: String(r.matched), locations: String(r.locations) });
  } catch (err) {
    // Not signed in, or not the owner: refused like every other route (nothing is stored).
    if (err instanceof AuthError) return errorResponse(err);
    const e = err as { name?: string; message?: string };
    const said = e?.name === 'InputError' || e?.name === 'RateLimitError' ? String(e.message) : 'Something went wrong on our side. Tap Connect again.';
    if (e?.name !== 'InputError' && e?.name !== 'RateLimitError') console.error('[pos callback]', e?.name);
    return back(req, { pos: provider, error: said.slice(0, 200) });
  }
}
