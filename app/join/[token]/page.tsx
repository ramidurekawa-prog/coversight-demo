import { headers } from 'next/headers';

import { AuthLayout } from '../../../components/auth/AuthLayout';
import { InviteProblemView } from '../../../components/auth/InviteProblem';
import { LoginFlow } from '../../../components/auth/LoginFlow';
import { sampleTodayCard } from '../../../components/auth/sample-card';
import { supportEmail } from '../../../server/account-mail';
import { authMethods, getAuth } from '../../../server/auth';
import { loadInvite } from './invite';

/* An invite link: who it's for and what it gives, then the same sign-in as /login.
   Signed in already: one button to join. As someone else: switch accounts, same link. */
export const dynamic = 'force-dynamic';

export default async function JoinPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const invite = await loadInvite(token);
  if ('problem' in invite) return <AuthLayout card={sampleTodayCard()}><InviteProblemView text={invite.problem} /></AuthLayout>;
  let signedIn: { email: string; name: string; anonymous: boolean; emailVerified: boolean } | null = null;
  try {
    const s = await getAuth().api.getSession({ headers: await headers() });
    if (s) signedIn = { email: s.user.email, name: s.user.name, anonymous: !!(s.user as { isAnonymous?: boolean }).isAnonymous, emailVerified: s.user.emailVerified };
  } catch { /* treated as signed out */ }
  const member = signedIn && !signedIn.anonymous ? signedIn : null;
  return (
    <AuthLayout card={sampleTodayCard()}>
      <LoginFlow
        methods={authMethods()}
        invite={invite}
        support={supportEmail()}
        signedIn={member}
        initialStep={member ? (invite.email && member.email.toLowerCase() !== invite.email.toLowerCase() ? 'wrong' : 'join') : 'email'}
        guest={!!signedIn?.anonymous}
      />
    </AuthLayout>
  );
}
