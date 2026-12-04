import { useId, useState } from 'react'
import { useResetUserPassword } from '../../../api/users'
import { useToast } from '../../../components/toast/useToast'
import { Alert } from '../../../components/ui/Alert'
import { Button } from '../../../components/ui/Button'
import { Dialog } from '../../../components/ui/Dialog'
import { formErrorsFrom } from '../../../lib/forms'
import { generateTemporaryPassword } from '../../../lib/password'
import { CredentialsPanel } from './CredentialsPanel'
import { TemporaryPasswordField } from './TemporaryPasswordField'

/** Give someone a new temporary password (e.g. they forgot theirs). */
export function ResetPasswordDialog({ user, onClose }) {
  const formId = useId()
  const toast = useToast()
  const resetPassword = useResetUserPassword()
  const [password, setPassword] = useState(() => generateTemporaryPassword())
  const [errors, setErrors] = useState({ formError: '', fieldErrors: {} })
  const [done, setDone] = useState(false)

  async function handleSubmit(event) {
    event.preventDefault()
    setErrors({ formError: '', fieldErrors: {} })
    try {
      await resetPassword.mutateAsync({ id: user.id, password })
      setDone(true)
      toast.success('Password reset', `${user.name} has been signed out everywhere`)
    } catch (error) {
      setErrors(formErrorsFrom(error))
    }
  }

  return (
    <Dialog
      open
      onClose={onClose}
      title={done ? 'Password reset' : `Reset ${user.name.split(' ')[0]}'s password`}
      description={
        done
          ? undefined
          : "They'll be signed out on every device and must choose a new password when they next sign in."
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
