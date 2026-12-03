import { getDb, hasDatabase } from '../../../server/db/client';
import { peekInvite } from '../../../server/team';

export type Invite = { token: string; org: string; role: 'owner' | 'gm' | 'admin' | 'floor' | 'accountant' | 'regional'; rooms: string[] | null; email: string | null };
export type InviteProblem = { problem: string };

/** What an invite link is for, read on the server so the page draws it at once. */
export async function loadInvite(token: string): Promise<Invite | InviteProblem> {
  if (!hasDatabase()) return { problem: 'Invites need the Coversight server, and this copy runs in your browser only.' };
  if (typeof token !== 'string' || token.length < 20 || token.length > 200) return { problem: 'This invite link doesn’t work. Ask whoever invited you for a new one.' };
  try {
    const i = await peekInvite(getDb(), token);
    if (!i) return { problem: 'This invite link doesn’t work. Ask whoever invited you for a new one.' };
    if ('ended' in i) {
      const why = { revoked: 'was cancelled', used: 'was already used', expired: 'has expired' }[i.ended as 'revoked' | 'used' | 'expired'];
      return { problem: `This invite to ${i.org} ${why}. Ask whoever invited you for a new one.` };
    }
    return { token, org: i.org, role: i.role, rooms: i.rooms ?? null, email: i.email ?? null };
  } catch {
    return { problem: 'Coversight can’t check this invite right now. Try the link again in a minute.' };
  }
}
