
import AuthShell from "@/components/AuthShell";
import { ForgotPasswordForm } from "@/components/AuthForms";

export default function ForgotPasswordPage() {
  return (
    <AuthShell mode="forgot">
      <ForgotPasswordForm />
    </AuthShell>
  );
}
