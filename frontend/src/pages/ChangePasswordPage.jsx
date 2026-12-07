import { useState } from 'react'
import { useNavigate } from 'react-router'
import { useAuth } from '../auth/useAuth'
import { Alert } from '../components/ui/Alert'
import { Button } from '../components/ui/Button'
import { ButtonLink } from '../components/ui/ButtonLink'
import { FormField } from '../components/ui/FormField'
import { PasswordInput } from '../components/ui/PasswordInput'
import { AuthLayout } from '../layouts/AuthLayout'
import { fieldA11y, formErrorsFrom } from '../lib/forms'

const PASSWORD_RULES = 'At least 8 characters, with at least one letter and one number.'

/**
 * Set your own password. Forced after signing in with a temporary password from an admin;
 * also reachable from the user menu to change it any time.
 */
export function ChangePasswordPage() {
  const { user, changePassword, logout } = useAuth()
  const navigate = useNavigate()
  const isTemporary = user.mustChangePassword

  const [values, setValues] = useState({ currentPassword: '', newPassword: '', confirmPassword: '' })
  const [errors, setErrors] = useState({ formError: '', fieldErrors: {} })
  const [submitting, setSubmitting] = useState(false)

  const update = (field) => (event) => setValues((current) => ({ ...current, [field]: event.target.value }))

  async function handleSubmit(event) {
    event.preventDefault()
    if (values.newPassword !== values.confirmPassword) {
      setErrors({ formError: '', fieldErrors: { confirmPassword: "The passwords don't match." } })
      return
    }

    setSubmitting(true)
    setErrors({ formError: '', fieldErrors: {} })
    try {
      await changePassword({ currentPassword: values.currentPassword, newPassword: values.newPassword })
      navigate('/dashboard', { replace: true })
    } catch (error) {
      setErrors(
        error.code === 'INVALID_CURRENT_PASSWORD'
          ? { formError: '', fieldErrors: { currentPassword: error.message } }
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
        isTemporary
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

        <Button type="submit" size="lg" loading={submitting} className="w-full font-bold">
          {submitting ? 'Saving…' : 'Save password'}
        </Button>

        {isTemporary ? (
          <Button variant="ghost" size="lg" className="w-full" onClick={logout}>
            Sign out
          </Button>
        ) : (
          <ButtonLink to="/dashboard" variant="ghost" size="lg" className="w-full">
            Cancel
          </ButtonLink>
        )}
      </form>
    </AuthLayout>
  )
}
