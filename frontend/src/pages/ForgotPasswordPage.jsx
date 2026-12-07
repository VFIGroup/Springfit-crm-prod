import { ButtonLink } from '../components/ui/ButtonLink'
import { AuthLayout } from '../layouts/AuthLayout'

/** Passwords are reset by an admin (there's no email reset until SMTP is set up). */
export function ForgotPasswordPage() {
  return (
    <AuthLayout
      title="VFI CRM · Forgot password"
      headline="Locked out? We'll get you back in."
      description="Accounts are managed by your CRM admins, so they can reset your password in a minute."
    >
      <div className="flex w-full max-w-100 flex-col gap-5.5">
        <div className="flex flex-col gap-2">
          <h1 className="text-3xl font-bold tracking-tight">Forgot your password?</h1>
          <p className="text-[0.90625rem] leading-[1.55] text-muted">
            Ask your Super Admin or CRM Manager to reset it. They'll give you a new temporary
            password, and you'll choose your own the next time you sign in.
          </p>
        </div>
        <ButtonLink to="/login" size="lg" className="w-full font-bold">
          Back to sign in
        </ButtonLink>
      </div>
    </AuthLayout>
  )
}
