import { AuthLayout } from '../../components/auth/AuthLayout';
import { ResetFlow } from '../../components/auth/ResetFlow';

export const dynamic = 'force-dynamic';

export default function ResetPasswordPage() {
  return (
    <AuthLayout>
      <ResetFlow />
    </AuthLayout>
  );
}
