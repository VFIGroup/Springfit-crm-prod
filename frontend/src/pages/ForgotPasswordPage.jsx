import { useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import { Alert } from '../components/ui/Alert'
import { Button } from '../components/ui/Button'
import { ButtonLink } from '../components/ui/ButtonLink'
import { FormField } from '../components/ui/FormField'
import { Input } from '../components/ui/Input'
import { Skeleton } from '../components/ui/Skeleton'
import { AuthLayout } from '../layouts/AuthLayout'
import { queryKeys } from '../api/keys'
import { api } from '../lib/api'
import { fieldA11y, formErrorsFrom } from '../lib/forms'

/**
 * Forgot password. With email set up (AWS SES), they get a reset link; without it, an admin
 * resets their password from the Users screen.
 */
export function ForgotPasswordPage() {
  const options = useQuery({
    queryKey: queryKeys.authOptions,
    queryFn: ({ signal }) => api.get('/auth/options', { signal }).then((res) => res.data),
    staleTime: 5 * 60 * 1000,
  })
  const [email, setEmail] = useState('')
  const [errors, setErrors] = useState({ formError: '', fieldErrors: {} })
  const [submitting, setSubmitting] = useState(false)
  const [sentTo, setSentTo] = useState('')

  async function handleSubmit(event) {
    event.preventDefault()
    setSubmitting(true)
    setErrors({ formError: '', fieldErrors: {} })
    try {
      await api.post('/auth/forgot-password', { email: email.trim() })
      setSentTo(email.trim())
    } catch (error) {
      setErrors(formErrorsFrom(error))
    } finally {
      setSubmitting(false)
    }
  }

  const byEmail = options.data?.passwordResetByEmail === true
  const { formError, fieldErrors } = errors

  return (
    <AuthLayout
      title="VFI CRM · Forgot password"
      headline="Locked out? We'll get you back in."
      description={
        byEmail
          ? "Enter your work email and we'll send you a link to choose a new password."
          : 'Accounts are managed by your CRM admins, so they can reset your password in a minute.'
      }
    >
      <div className="flex w-full max-w-100 flex-col gap-5.5">
        {options.isPending ? (
          <div className="flex flex-col gap-3">
            <Skeleton className="h-9 w-3/4" />
            <Skeleton className="h-11 w-full" />
            <Skeleton className="h-12 w-full" />
          </div>
        ) : sentTo ? (
          <>
            <div className="flex flex-col gap-2">
              <h1 className="text-3xl font-bold tracking-tight">Check your email</h1>
              <p className="text-[0.90625rem] leading-[1.55] text-muted">
                If <span className="font-semibold text-ink-2">{sentTo}</span> has an account, a link to reset the
                password is on its way. It works once, for a short time. Nothing there? Check spam, or ask your admin.
              </p>
            </div>
            <ButtonLink to="/login" size="lg" className="w-full font-bold">
              Back to sign in
            </ButtonLink>
          </>
        ) : byEmail ? (
          <form onSubmit={handleSubmit} noValidate className="flex flex-col gap-5.5">
            <div className="flex flex-col gap-2">
              <h1 className="text-3xl font-bold tracking-tight">Forgot your password?</h1>
              <p className="text-[0.90625rem] leading-[1.55] text-muted">
                We'll email you a link to choose a new one.
              </p>
            </div>
            {formError && <Alert>{formError}</Alert>}
            <FormField id="email" label="Work email" error={fieldErrors.email}>
              <Input
                id="email"
                type="email"
                autoComplete="email"
                value={email}
                onChange={(event) => setEmail(event.target.value)}
                required
                autoFocus
                {...fieldA11y('email', fieldErrors.email)}
              />
            </FormField>
            <Button type="submit" size="lg" loading={submitting} disabled={!email.trim()} className="w-full font-bold">
              {submitting ? 'Sending…' : 'Send reset link'}
            </Button>
            <ButtonLink to="/login" variant="ghost" size="lg" className="w-full">
              Back to sign in
            </ButtonLink>
          </form>
        ) : (
          <>
            <div className="flex flex-col gap-2">
              <h1 className="text-3xl font-bold tracking-tight">Forgot your password?</h1>
              <p className="text-[0.90625rem] leading-[1.55] text-muted">
                Ask your Super Admin or CRM Manager to reset it. They'll give you a new temporary password, and
                you'll choose your own the next time you sign in.
              </p>
            </div>
            <ButtonLink to="/login" size="lg" className="w-full font-bold">
              Back to sign in
            </ButtonLink>
          </>
        )}
      </div>
    </AuthLayout>
  )
}
