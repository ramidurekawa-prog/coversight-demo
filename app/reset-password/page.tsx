import { AuthLayout } from '../../components/auth/AuthLayout';
import { ResetFlow } from '../../components/auth/ResetFlow';
import { sampleTodayCard } from '../../components/auth/sample-card';

export const dynamic = 'force-dynamic';

export default function ResetPasswordPage() {
  return (
    <AuthLayout card={sampleTodayCard()}>
      <ResetFlow />
    </AuthLayout>
  );
}
