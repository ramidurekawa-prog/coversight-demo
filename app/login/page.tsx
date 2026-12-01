import { supportEmail } from '../../server/account-mail';
import { authMethods } from '../../server/auth';
import { hasDatabase } from '../../server/db/client';
import { AuthLayout } from '../../components/auth/AuthLayout';
import { LoginFlow } from '../../components/auth/LoginFlow';
import { sampleTodayCard } from '../../components/auth/sample-card';
import { loadInvite } from '../join/[token]/invite';

/* Sign in. The server decides which ways in exist (mail for codes and resets,
   Google keys) and where a person may return to; the flow only draws them. */
export const dynamic = 'force-dynamic';

const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? null;
const NOTICES = new Set(['expired', 'shared', 'account_not_linked', 'google', 'reset']);

export default async function LoginPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const q = await searchParams;
  const error = one(q.error);
  const reason = one(q.reason);
  const notice = [reason, error === 'account_not_linked' ? error : error ? 'google' : null].find((n) => n && NOTICES.has(n)) ?? null;
  const inviteToken = one(q.invite);
  const invite = inviteToken ? await loadInvite(inviteToken) : null;
  return (
    <AuthLayout card={sampleTodayCard()}>
      <LoginFlow
        methods={authMethods()}
        database={hasDatabase()}
        next={one(q.next)}
        invite={invite && 'token' in invite ? invite : null}
        notice={notice}
        support={supportEmail()}
        initialStep={one(q.step) === 'forgot' ? 'forgot' : 'email'}
      />
    </AuthLayout>
  );
}
