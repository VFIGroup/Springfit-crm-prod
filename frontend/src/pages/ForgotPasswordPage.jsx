import { useQuery } from '@tanstack/react-query'
import { useEffect, useState } from 'react'
import { Alert } from '../components/ui/Alert'
import { Button } from '../components/ui/Button'
import { ButtonLink } from '../components/ui/ButtonLink'
import { FormField } from '../components/ui/FormField'
import { Input } from '../components/ui/Input'
import { PasswordInput } from '../components/ui/PasswordInput'
import { Skeleton } from '../components/ui/Skeleton'
import { AuthLayout } from '../layouts/AuthLayout'
import { queryKeys } from '../api/keys'
import { api } from '../lib/api'
import { cn } from '../lib/cn'
import { fieldA11y, formErrorsFrom } from '../lib/forms'

const PASSWORD_RULES = 'At least 8 characters, with at least one letter and one number.'
const RESEND_AFTER_SECONDS = 30
const NO_ERRORS = { formError: '', fieldErrors: {} }

/**
 * Forgot password. With email set up (AWS SES): email → a 6-digit code by email → the code and a
 * new password. Without it, an admin resets the password from the Users screen.
 */
export function ForgotPasswordPage() {
  const options = useQuery({
    queryKey: queryKeys.authOptions,
    queryFn: ({ signal }) => api.get('/auth/options', { signal }).then((res) => res.data),
    staleTime: 5 * 60 * 1000,
  })
  const [step, setStep] = useState('email') // 'email' | 'code' | 'done'
  const [email, setEmail] = useState('')
  const [values, setValues] = useState({ code: '', password: '', confirm: '' })
  const [errors, setErrors] = useState(NO_ERRORS)
  const [busy, setBusy] = useState(false)
  const [resendIn, setResendIn] = useState(0)
  const [notice, setNotice] = useState('')

  useEffect(() => {
    if (resendIn <= 0) return undefined
    const timer = setTimeout(() => setResendIn((left) => left - 1), 1000)
    return () => clearTimeout(timer)
  }, [resendIn])

  const update = (field) => (event) => {
    const value = field === 'code' ? event.target.value.replace(/\D/g, '').slice(0, 6) : event.target.value
    setValues((current) => ({ ...current, [field]: value }))
    if (errors.fieldErrors[field]) setErrors(NO_ERRORS)
  }

  async function sendCode({ again = false } = {}) {
    setBusy(true)
    setErrors(NO_ERRORS)
    try {
      await api.post('/auth/forgot-password/code', { email: email.trim() })
      setStep('code')
      setValues((current) => ({ ...current, code: '' }))
      setResendIn(RESEND_AFTER_SECONDS)
      setNotice(again ? 'We sent a new code. Only the newest one works.' : '')
    } catch (error) {
      setErrors(formErrorsFrom(error))
    } finally {
      setBusy(false)
    }
  }

  async function saveNewPassword(event) {
    event.preventDefault()
    if (!/^\d{6}$/.test(values.code)) {
      setErrors({ formError: '', fieldErrors: { code: 'Enter the 6-digit code from the email.' } })
      return
    }
    if (values.password !== values.confirm) {
      setErrors({ formError: '', fieldErrors: { confirm: "The passwords don't match." } })
      return
    }
    setBusy(true)
    setErrors(NO_ERRORS)
    try {
      await api.post('/auth/reset-password/code', {
        email: email.trim(),
        code: values.code,
        password: values.password,
      })
      setStep('done')
    } catch (error) {
      setErrors(
        error.code === 'INVALID_RESET_CODE'
          ? { formError: '', fieldErrors: { code: error.message } }
          : formErrorsFrom(error),
      )
    } finally {
      setBusy(false)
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
          ? "Enter your work email and we'll send you a 6-digit code to choose a new password."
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
        ) : !byEmail ? (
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
        ) : step === 'done' ? (
          <>
            <div className="flex flex-col gap-2">
              <h1 className="text-3xl font-bold tracking-tight">Password saved</h1>
              <p className="text-[0.90625rem] leading-[1.55] text-muted">
                You can now sign in with your email and the password you just chose. Every device that was signed
                in to your account has been signed out.
              </p>
            </div>
            <ButtonLink to="/login" size="lg" className="w-full font-bold">
              Sign in
            </ButtonLink>
          </>
        ) : step === 'code' ? (
          <form onSubmit={saveNewPassword} noValidate className="flex flex-col gap-5.5">
            <div className="flex flex-col gap-2">
              <h1 className="text-3xl font-bold tracking-tight">Check your email</h1>
              <p className="text-[0.90625rem] leading-[1.55] text-muted">
                If <span className="font-semibold text-ink-2">{email.trim()}</span> has an account, a 6-digit code is
                on its way. It works once, for 10 minutes. Nothing there? Check spam, or ask your admin.
              </p>
            </div>
            {notice && !formError && <Alert tone="info">{notice}</Alert>}
            {formError && <Alert>{formError}</Alert>}
            <FormField id="reset-code" label="6-digit code" error={fieldErrors.code}>
              <Input
                id="reset-code"
                inputMode="numeric"
                autoComplete="one-time-code"
                placeholder="6-digit code"
                value={values.code}
                onChange={update('code')}
                maxLength={6}
                autoFocus
                className={cn('font-semibold tracking-[0.4em] tabular-nums placeholder:font-normal placeholder:tracking-normal')}
                {...fieldA11y('reset-code', fieldErrors.code)}
              />
            </FormField>
            <FormField id="new-password" label="New password" error={fieldErrors.password} hint={PASSWORD_RULES}>
              <PasswordInput
                id="new-password"
                autoComplete="new-password"
                value={values.password}
                onChange={update('password')}
                required
                {...fieldA11y('new-password', fieldErrors.password, { hasHint: true })}
              />
            </FormField>
            <FormField id="confirm-password" label="Confirm password" error={fieldErrors.confirm}>
              <PasswordInput
                id="confirm-password"
                autoComplete="new-password"
                value={values.confirm}
                onChange={update('confirm')}
                required
                {...fieldA11y('confirm-password', fieldErrors.confirm)}
              />
            </FormField>
            <Button type="submit" size="lg" loading={busy} className="w-full font-bold">
              {busy ? 'Saving…' : 'Save new password'}
            </Button>
            <div className="flex flex-wrap items-center justify-center gap-x-4 gap-y-1 text-sm">
              <button
                type="button"
                onClick={() => sendCode({ again: true })}
                disabled={resendIn > 0 || busy}
                className="rounded-md px-2 py-1 text-muted transition-colors enabled:hover:text-accent-ink disabled:cursor-not-allowed disabled:opacity-60"
              >
                {resendIn > 0 ? `Send a new code in ${resendIn}s` : 'Send a new code'}
              </button>
              <button
                type="button"
                onClick={() => {
                  setStep('email')
                  setErrors(NO_ERRORS)
                  setNotice('')
                }}
                className="rounded-md px-2 py-1 text-muted transition-colors hover:text-accent-ink"
              >
                Use a different email
              </button>
            </div>
          </form>
        ) : (
          <form
            onSubmit={(event) => {
              event.preventDefault()
              sendCode()
            }}
            noValidate
            className="flex flex-col gap-5.5"
          >
            <div className="flex flex-col gap-2">
              <h1 className="text-3xl font-bold tracking-tight">Forgot your password?</h1>
              <p className="text-[0.90625rem] leading-[1.55] text-muted">
                We'll email you a 6-digit code to choose a new one.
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
            <Button type="submit" size="lg" loading={busy} disabled={!email.trim()} className="w-full font-bold">
              {busy ? 'Sending…' : 'Email me a code'}
            </Button>
            <ButtonLink to="/login" variant="ghost" size="lg" className="w-full">
              Back to sign in
            </ButtonLink>
          </form>
        )}
      </div>
    </AuthLayout>
  )
}
