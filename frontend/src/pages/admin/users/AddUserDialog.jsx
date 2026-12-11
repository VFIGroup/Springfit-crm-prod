import { useId, useState } from 'react'
import { useRegions, useTeams } from '../../../api/org'
import { useRoles } from '../../../api/roles'
import { useCreateUser, useEmailEnabled } from '../../../api/users'
import { useAuth } from '../../../auth/useAuth'
import { useToast } from '../../../components/toast/useToast'
import { Alert } from '../../../components/ui/Alert'
import { Button } from '../../../components/ui/Button'
import { Checkbox } from '../../../components/ui/Checkbox'
import { Dialog } from '../../../components/ui/Dialog'
import { generateTemporaryPassword } from '../../../lib/password'
import { CredentialsPanel } from './CredentialsPanel'
import { TemporaryPasswordField } from './TemporaryPasswordField'
import { UserFormFields } from './UserFormFields'
import { createUserPayload, userFormErrors, userFormValues, validateUserForm } from './userForm'

const NO_ERRORS = { formError: '', fieldErrors: {} }

/** Create an account with a temporary password, then show the details to share. */
export function AddUserDialog({ onClose }) {
  const formId = useId()
  const toast = useToast()
  const { canGrant } = useAuth()
  const roles = useRoles()
  const teams = useTeams()
  const regions = useRegions()
  const createUser = useCreateUser()
  const emailEnabled = useEmailEnabled()
  const [sendWelcome, setSendWelcome] = useState(true)

  const [values, setValues] = useState(() => userFormValues())
  const [password, setPassword] = useState(() => generateTemporaryPassword())
  const [errors, setErrors] = useState(NO_ERRORS)
  const [created, setCreated] = useState(null)

  // Only roles this admin is allowed to hand out.
  const assignableRoles = (roles.data ?? []).filter(canGrant)
  const lookupsLoading = roles.isPending || teams.isPending || regions.isPending
  const lookupsFailed = roles.isError || teams.isError || regions.isError

  // A field's error disappears as soon as it's edited.
  function clearFieldErrors(fields) {
    setErrors((current) => {
      const fieldErrors = { ...current.fieldErrors }
      for (const field of fields) delete fieldErrors[field]
      return { ...current, fieldErrors }
    })
  }

  function update(patch) {
    setValues((current) => ({ ...current, ...patch }))
    clearFieldErrors(Object.keys(patch))
  }

  async function handleSubmit(event) {
    event.preventDefault()
    const role = assignableRoles.find((candidate) => candidate.id === values.roleId)
    const fieldErrors = validateUserForm(values, role)
    if (password.length < 8 || !/[A-Za-z]/.test(password) || !/\d/.test(password)) {
      fieldErrors.password = 'Use at least 8 characters with a letter and a number.'
    }
    if (Object.keys(fieldErrors).length > 0) {
      setErrors({ formError: '', fieldErrors })
      return
    }

    setErrors(NO_ERRORS)
    try {
      const { user, welcomeEmail } = await createUser.mutateAsync({
        ...createUserPayload(values, password),
        sendWelcome: emailEnabled && sendWelcome,
      })
      setCreated({ user, password, welcomeEmail })
      toast.success(
        `${user.name} added`,
        welcomeEmail === 'sent' ? 'Welcome email sent' : `${user.role.name} · can sign in now`,
      )
    } catch (error) {
      setErrors(userFormErrors(error))
    }
  }

  function addAnother() {
    setValues(userFormValues())
    setPassword(generateTemporaryPassword())
    setErrors(NO_ERRORS)
    setCreated(null)
    createUser.reset()
  }

  const footer = created ? (
    <>
      <Button variant="secondary" onClick={addAnother}>
        Add another
      </Button>
      <Button onClick={onClose}>Done</Button>
    </>
  ) : (
    <>
      <Button variant="secondary" onClick={onClose} disabled={createUser.isPending}>
        Cancel
      </Button>
      <Button type="submit" form={formId} loading={createUser.isPending} disabled={lookupsLoading}>
        Add user
      </Button>
    </>
  )

  return (
    <Dialog
      open
      onClose={onClose}
      title={created ? 'User added' : 'Add user'}
      description={
        created ? undefined : "They'll sign in with this email and a temporary password, then choose their own."
      }
      size={created ? 'md' : 'lg'}
      dismissOnBackdrop={Boolean(created)}
      busy={createUser.isPending}
      footer={footer}
    >
      {created ? (
        <CredentialsPanel
          heading={`${created.user.name} can now sign in`}
          name={created.user.name}
          email={created.user.email}
          password={created.password}
          welcomeEmail={created.welcomeEmail}
        />
      ) : (
        <form id={formId} onSubmit={handleSubmit} noValidate className="flex flex-col gap-5">
          {lookupsFailed && <Alert>Couldn't load roles or teams. Close this and try again.</Alert>}
          {!lookupsLoading && !lookupsFailed && assignableRoles.length === 0 && (
            <Alert tone="warning">There are no roles you're allowed to assign.</Alert>
          )}
          {errors.formError && <Alert>{errors.formError}</Alert>}

          <UserFormFields
            idPrefix={formId}
            values={values}
            onChange={update}
            errors={errors.fieldErrors}
            roles={assignableRoles}
            teams={teams.data ?? []}
            regions={regions.data ?? []}
            loading={lookupsLoading}
          />

          <TemporaryPasswordField
            id={`${formId}-password`}
            value={password}
            onChange={(next) => {
              setPassword(next)
              clearFieldErrors(['password'])
            }}
            error={errors.fieldErrors.password}
          />

          {emailEnabled && (
            <label className="flex cursor-pointer items-start gap-3 rounded-control border border-line px-4 py-3">
              <Checkbox
                checked={sendWelcome}
                onChange={(event) => setSendWelcome(event.target.checked)}
                className="mt-0.5"
              />
              <span className="flex flex-col gap-0.5">
                <span className="text-[0.875rem] font-semibold">Email them a welcome link</span>
                <span className="text-[0.78125rem] leading-snug text-muted">
                  A one-time link to set their own password (no password is emailed). The temporary password still works.
                </span>
              </span>
            </label>
          )}
        </form>
      )}
    </Dialog>
  )
}
