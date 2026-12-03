// What an invite link is for, shown before signing in. No auth: the token is the secret.
import { getDb } from '../../../../server/db/client';
import { limit, RATE } from '../../../../server/http';
import { errorResponse } from '../../../../server/session';
import { peekInvite } from '../../../../server/team';

export const dynamic = 'force-dynamic';

export async function GET(req: Request, ctx: { params: Promise<{ token: string }> }) {
  try {
    const { token } = await ctx.params;
    const db = getDb();
    // No session here, so calls are counted by address: a link can't be guessed at speed.
    await limit(db, 'invite-peek', RATE.invite, req.headers);
    const invite = await peekInvite(db, token);
    if (!invite) return Response.json({ error: 'This invite link doesn’t work. Ask whoever invited you for a new one.', code: 'missing' }, { status: 404 });
    if ('ended' in invite) {
      const why = { revoked: 'was cancelled', used: 'was already used', expired: 'has expired' }[invite.ended as 'revoked' | 'used' | 'expired'];
      return Response.json({ error: `This invite to ${invite.org} ${why}. Ask whoever invited you for a new one.`, code: invite.ended }, { status: 404 });
    }
    return Response.json({ invite });
  } catch (err) {
    return errorResponse(err);
  }
}
