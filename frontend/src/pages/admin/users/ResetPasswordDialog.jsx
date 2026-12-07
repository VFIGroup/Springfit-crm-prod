import { useId, useRef, useState } from 'react'
import { useResetUserPassword } from '../../../api/users'
import { useAuth } from '../../../auth/useAuth'
import { useToast } from '../../../components/toast/useToast'
import { Alert } from '../../../components/ui/Alert'
import { Button } from '../../../components/ui/Button'
import { Dialog } from '../../../components/ui/Dialog'
import { FormField } from '../../../components/ui/FormField'
import { PasswordInput } from '../../../components/ui/PasswordInput'
import { fieldA11y, formErrorsFrom } from '../../../lib/forms'
import { generateTemporaryPassword } from '../../../lib/password'
import { CredentialsPanel } from './CredentialsPanel'
import { TemporaryPasswordField } from './TemporaryPasswordField'

const NO_ERRORS = { formError: '', fieldErrors: {} }

/**
 * Give someone a new temporary password (e.g. they forgot theirs).
 * The admin first confirms it's really them by entering their own password.
 */
export function ResetPasswordDialog({ user, onClose }) {
  const formId = useId()
  const toast = useToast()
  const { user: me } = useAuth()
  const resetPassword = useResetUserPassword()
  const adminPasswordRef = useRef(null)

  const [adminPassword, setAdminPassword] = useState('')
  const [password, setPassword] = useState(() => generateTemporaryPassword())
  const [errors, setErrors] = useState(NO_ERRORS)
  const [done, setDone] = useState(false)

  const firstName = user.name.split(' ')[0]
  const adminPasswordId = `${formId}-admin-password`

  async function handleSubmit(event) {
    event.preventDefault()
    if (!adminPassword) {
      setErrors({ formError: '', fieldErrors: { adminPassword: 'Enter your password to confirm it’s you.' } })
      adminPasswordRef.current?.focus()
      return
    }

    setErrors(NO_ERRORS)
    try {
      await resetPassword.mutateAsync({ id: user.id, adminPassword, password })
      setDone(true)
      toast.success('Password reset', `${user.name} has been signed out everywhere`)
    } catch (error) {
      if (error.code === 'INVALID_ADMIN_PASSWORD') {
        // Wrong password: clear it and let them try again. Nothing was changed.
        setAdminPassword('')
        setErrors({ formError: '', fieldErrors: { adminPassword: 'That’s not your password. Try again.' } })
        adminPasswordRef.current?.focus()
      } else {
        setErrors(formErrorsFrom(error))
      }
    }
  }

  return (
    <Dialog
      open
      onClose={onClose}
      title={done ? 'Password reset' : `Reset ${firstName}'s password`}
      description={
        done
          ? undefined
          : `${firstName} will be signed out on every device and must choose a new password at their next sign-in.`
      }
      size="md"
      dismissOnBackdrop={done}
      busy={resetPassword.isPending}
      footer={
        done ? (
          <Button onClick={onClose}>Done</Button>
        ) : (
          <>
            <Button variant="secondary" onClick={onClose} disabled={resetPassword.isPending}>
              Cancel
            </Button>
            <Button type="submit" form={formId} loading={resetPassword.isPending}>
              Reset password
            </Button>
          </>
        )
      }
    >
      {done ? (
        <CredentialsPanel
          heading={`${user.name} has a new temporary password`}
          name={user.name}
          email={user.email}
          password={password}
        />
      ) : (
        <form id={formId} onSubmit={handleSubmit} noValidate className="flex flex-col gap-5">
          {errors.formError && <Alert>{errors.formError}</Alert>}

          <div className="flex flex-col gap-3 rounded-control bg-page p-4">
            <div className="flex flex-col gap-0.5">
              <span className="text-sm font-semibold">Confirm it’s you</span>
              <span className="text-[0.78125rem] leading-snug text-muted">
                Enter the password you sign in with ({me.email}).
              </span>
            </div>
            <FormField id={adminPasswordId} label="Your password" error={errors.fieldErrors.adminPassword}>
              <PasswordInput
                ref={adminPasswordRef}
                id={adminPasswordId}
                autoComplete="current-password"
                value={adminPassword}
                onChange={(event) => {
                  setAdminPassword(event.target.value)
                  setErrors((current) => ({ ...current, fieldErrors: { ...current.fieldErrors, adminPassword: undefined } }))
                }}
                className="bg-surface"
                data-autofocus
                {...fieldA11y(adminPasswordId, errors.fieldErrors.adminPassword)}
              />
            </FormField>
          </div>

          <TemporaryPasswordField
            id={`${formId}-password`}
            value={password}
            onChange={setPassword}
            error={errors.fieldErrors.password}
          />
        </form>
      )}
    </Dialog>
  )
}
