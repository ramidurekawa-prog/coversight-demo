import { eq } from 'drizzle-orm';
import { legalTerms } from '../../lib/legal.js';
import { headers } from 'next/headers';

import { supportEmail } from '../../server/account-mail';
import { authMethods, getAuth } from '../../server/auth';
import { getDb, hasDatabase } from '../../server/db/client';
import { memberships } from '../../server/db/schema';
import { twoStepPending } from '../../server/security';
import { viewerAndGate } from '../../server/session';
import { AuthLayout } from '../../components/auth/AuthLayout';
import { LoginFlow } from '../../components/auth/LoginFlow';
import { loadInvite } from '../join/[token]/invite';

/* Sign in. The server decides which ways in exist (mail for codes and resets,
   Google keys) and where a person may return to; the flow only draws them. */
export const dynamic = 'force-dynamic';

const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? null;
const NOTICES = new Set(['expired', 'shared', 'account_not_linked', 'google', 'company', 'reset']);
const STEP = { two_step: 'two-step', enroll: 'enroll', sso: 'company-required' } as const;

/**
 * Someone already signed in who still owes a step (the second step, setting it
 * up, or the group's company sign-in) lands straight on that step. Read on the
 * server: the browser can't choose to skip it.
 */
async function owed(): Promise<{ step: string; who: { email: string; name: string; emailVerified: boolean } } | null> {
  if (!hasDatabase()) return null;
  try {
    const h = await headers();
    const s = await getAuth().api.getSession({ headers: h });
    if (!s || (s.user as { isAnonymous?: boolean }).isAnonymous) return null;
    const who = { email: s.user.email, name: s.user.name, emailVerified: s.user.emailVerified };
    if (twoStepPending(s.user as { twoFactorEnabled?: boolean | null }, s.session as never)) return { step: 'two-step', who };
    // Group rules apply once the person is in a group; never make a workspace from the sign-in screen.
    const [m] = await getDb().select({ orgId: memberships.orgId }).from(memberships).where(eq(memberships.userId, s.user.id)).limit(1);
    if (!m) return null;
    const { gate } = await viewerAndGate(h);
    return gate && gate !== 'expired' ? { step: STEP[gate], who } : null;
  } catch { return null; }
}

export default async function LoginPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const q = await searchParams;
  const error = one(q.error);
  const reason = one(q.reason);
  const notice = [reason, error === 'account_not_linked' || error === 'company' ? error : error ? 'google' : null].find((n) => n && NOTICES.has(n)) ?? null;
  const inviteToken = one(q.invite);
  const invite = inviteToken ? await loadInvite(inviteToken) : null;
  const pending = await owed();
  return (
    <AuthLayout>
      <LoginFlow
        legal={legalTerms(process.env)}
        methods={authMethods()}
        database={hasDatabase()}
        next={one(q.next)}
        invite={invite && 'token' in invite ? invite : null}
        notice={notice}
        support={supportEmail()}
        initialStep={pending ? pending.step : one(q.step) === 'forgot' ? 'forgot' : 'email'}
        signedIn={pending?.who ?? null}
        ownGroups={process.env.OWN_DATA_GROUPS === '1'}
      />
    </AuthLayout>
  );
}
