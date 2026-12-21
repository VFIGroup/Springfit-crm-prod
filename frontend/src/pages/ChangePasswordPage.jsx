import { useQuery } from '@tanstack/react-query'
import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router'
import { useAuth } from '../auth/useAuth'
import { Alert } from '../components/ui/Alert'
import { Button } from '../components/ui/Button'
import { ButtonLink } from '../components/ui/ButtonLink'
import { FormField } from '../components/ui/FormField'
import { PasswordInput } from '../components/ui/PasswordInput'
import { Input } from '../components/ui/Input'
import { queryKeys } from '../api/keys'
import { AuthLayout } from '../layouts/AuthLayout'
import { api } from '../lib/api'
import { fieldA11y, formErrorsFrom } from '../lib/forms'

const PASSWORD_RULES = 'At least 8 characters, with at least one letter and one number.'

/**
 * Set your own password. Forced after signing in with a temporary password from an admin;
 * also reachable from the user menu to change it any time.
 */
export function ChangePasswordPage() {
  const { user, signedInWith, changePassword, logout } = useAuth()
  const navigate = useNavigate()
  const isTemporary = user.mustChangePassword
  // The email code already proved who they are, and they may not know the temporary password.
  const skipCurrent = isTemporary && signedInWith === 'email_code'

  const [values, setValues] = useState({ currentPassword: '', newPassword: '', confirmPassword: '', code: '' })
  const [errors, setErrors] = useState({ formError: '', fieldErrors: {} })
  const [submitting, setSubmitting] = useState(false)
  // When switched on (Developer → Integrations → Email), the change also needs a code sent by email.
  const options = useQuery({
    queryKey: queryKeys.authOptions,
    queryFn: ({ signal }) => api.get('/auth/options', { signal }).then((res) => res.data),
    staleTime: 60 * 1000,
  })
  const needsCode = options.data?.passwordChangeCode === true
  const [codeSent, setCodeSent] = useState(null) // { sentTo }
  const [resendIn, setResendIn] = useState(0)
  const [sending, setSending] = useState(false)

  useEffect(() => {
    if (resendIn <= 0) return undefined
    const timer = setTimeout(() => setResendIn((left) => left - 1), 1000)
    return () => clearTimeout(timer)
  }, [resendIn])

  async function sendCode() {
    setSending(true)
    try {
      const { data } = await api.post('/auth/change-password/code')
      setCodeSent({ sentTo: data.sentTo })
      setResendIn(30)
      setErrors({ formError: '', fieldErrors: {} })
    } catch (error) {
      setErrors({ formError: error.message, fieldErrors: {} })
    } finally {
      setSending(false)
    }
  }

  const update = (field) => (event) => setValues((current) => ({ ...current, [field]: event.target.value }))

  async function handleSubmit(event) {
    event.preventDefault()
    if (values.newPassword !== values.confirmPassword) {
      setErrors({ formError: '', fieldErrors: { confirmPassword: "The passwords don't match." } })
      return
    }

    // First step when a code is needed: check the fields, then email the code.
    if (needsCode && !codeSent) {
      await sendCode()
      return
    }
    if (needsCode && !/^\d{6}$/.test(values.code.trim())) {
      setErrors({ formError: '', fieldErrors: { code: 'Enter the 6-digit code from the email.' } })
      return
    }

    setSubmitting(true)
    setErrors({ formError: '', fieldErrors: {} })
    try {
      await changePassword({
        currentPassword: skipCurrent ? undefined : values.currentPassword,
        newPassword: values.newPassword,
        code: needsCode ? values.code.trim() : undefined,
      })
      navigate('/', { replace: true }) // each person's own start page (My day for field staff)
    } catch (error) {
      setErrors(
        error.code === 'INVALID_CURRENT_PASSWORD'
          ? { formError: '', fieldErrors: { currentPassword: error.message } }
          : ['CODE_WRONG', 'CODE_EXPIRED', 'CODE_REQUIRED'].includes(error.code)
            ? { formError: '', fieldErrors: { code: error.message } }
            : formErrorsFrom(error),
      )
      setSubmitting(false)
    }
  }

  const { formError, fieldErrors } = errors
  const currentLabel = isTemporary ? 'Temporary password' : 'Current password'

  return (
    <AuthLayout
      title="VFI CRM · Set your password"
      headline={isTemporary ? 'Make this account yours.' : 'Change your password.'}
      description={
        skipCurrent
          ? 'You signed in with a code from your email. Choose a password that only you know, for the next time. Nobody at VFI will ever ask you for it.'
          : isTemporary
          ? "You signed in with a temporary password from your admin. Choose a new one that only you know. Nobody at VFI will ever ask you for it."
          : "Choose a strong password you don't use anywhere else. You'll stay signed in here, and other devices will be signed out."
      }
    >
      <form onSubmit={handleSubmit} noValidate className="flex w-full max-w-100 flex-col gap-5.5">
        <div className="flex flex-col gap-2">
          <h1 className="text-3xl font-bold tracking-tight">
            {isTemporary ? 'Set your password' : 'Change password'}
          </h1>
          <p className="text-[0.90625rem] leading-[1.55] text-muted">
            Signed in as <span className="font-semibold text-ink-2">{user.email}</span>
          </p>
        </div>

        {formError && <Alert>{formError}</Alert>}

        {!skipCurrent && (
          <FormField id="current-password" label={currentLabel} error={fieldErrors.currentPassword}>
            <PasswordInput
              id="current-password"
              autoComplete="current-password"
              value={values.currentPassword}
              onChange={update('currentPassword')}
              required
              {...fieldA11y('current-password', fieldErrors.currentPassword)}
            />
          </FormField>
        )}

        <FormField id="new-password" label="New password" error={fieldErrors.newPassword} hint={PASSWORD_RULES}>
          <PasswordInput
            id="new-password"
            autoComplete="new-password"
            value={values.newPassword}
            onChange={update('newPassword')}
            required
            {...fieldA11y('new-password', fieldErrors.newPassword, { hasHint: true })}
          />
        </FormField>

        <FormField id="confirm-password" label="Confirm new password" error={fieldErrors.confirmPassword}>
          <PasswordInput
            id="confirm-password"
            autoComplete="new-password"
            value={values.confirmPassword}
            onChange={update('confirmPassword')}
            required
            {...fieldA11y('confirm-password', fieldErrors.confirmPassword)}
          />
        </FormField>

        {needsCode && codeSent && (
          <FormField
            id="code"
            label="Code from your email"
            error={fieldErrors.code}
            hint={`We sent a 6-digit code to ${codeSent.sentTo}. It works for 10 minutes.`}
          >
            <div className="flex gap-2">
              <Input
                id="code"
                inputMode="numeric"
                autoComplete="one-time-code"
                maxLength={6}
                placeholder="••••••"
                value={values.code}
                onChange={(event) =>
                  setValues((current) => ({ ...current, code: event.target.value.replace(/\D/g, '') }))
                }
                autoFocus
                className="font-mono text-lg tracking-[0.4em]"
                {...fieldA11y('code', fieldErrors.code, { hasHint: true })}
              />
              <Button
                variant="secondary"
                onClick={sendCode}
                loading={sending}
                disabled={resendIn > 0}
                className="flex-none whitespace-nowrap"
              >
                {resendIn > 0 ? `Resend in ${resendIn}s` : 'Resend'}
              </Button>
            </div>
          </FormField>
        )}

        <Button type="submit" size="lg" loading={submitting || sending} className="w-full font-bold">
          {submitting
            ? 'Saving…'
            : sending
              ? 'Sending code…'
              : needsCode && !codeSent
                ? 'Email me a code'
                : 'Save password'}
        </Button>

        {isTemporary ? (
          <Button variant="ghost" size="lg" className="w-full" onClick={logout}>
            Sign out
          </Button>
        ) : (
          <ButtonLink to="/" variant="ghost" size="lg" className="w-full">
            Cancel
          </ButtonLink>
        )}
      </form>
    </AuthLayout>
  )
}
