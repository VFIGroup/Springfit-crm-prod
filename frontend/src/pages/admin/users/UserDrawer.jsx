import { Link } from 'react-router'
import { useId, useState } from 'react'
import { useAuditTrail } from '../../../api/audit'
import { useRegions, useTeams } from '../../../api/org'
import { useRoles } from '../../../api/roles'
import {
  useEmailEnabled,
  useRemoveUserPhoto,
  useSendWelcomeEmail,
  useUpdateUser,
  useUser,
  useUserPhotos,
} from '../../../api/users'
import { useAuth } from '../../../auth/useAuth'
import { KeyIcon, MailIcon, PencilIcon, TrashIcon, UserOffIcon, UsersIcon } from '../../../components/icons'
import { useToast } from '../../../components/toast/useToast'
import { Alert } from '../../../components/ui/Alert'
import { Avatar } from '../../../components/ui/Avatar'
import { Button } from '../../../components/ui/Button'
import { Eyebrow } from '../../../components/ui/Card'
import { useConfirm } from '../../../components/confirm/useConfirm'
import { ConfirmDialog } from '../../../components/ui/ConfirmDialog'
import { Dialog } from '../../../components/ui/Dialog'
import { EmptyState } from '../../../components/ui/EmptyState'
import { Pill } from '../../../components/ui/Pill'
import { Skeleton } from '../../../components/ui/Skeleton'
import { P, SCOPE_INFO } from '../../../constants/permissions'
import { formatDate, formatDateTime, formatRelativeTime } from '../../../lib/format'
import { ResetPasswordDialog } from './ResetPasswordDialog'
import { UserBadges } from './UserBadges'
import { UserFormFields } from './UserFormFields'
import { describeUserActivity } from './userActivity'
import { otherTeamsOf, updateUserPayload, userFormErrors, userFormValues, validateUserForm } from './userForm'

function DetailRow({ label, children }) {
  return (
    <div className="flex flex-col gap-1 border-t border-line-soft py-3 first:border-t-0 sm:flex-row sm:gap-4">
      <dt className="w-32 flex-none text-[0.8125rem] text-muted">{label}</dt>
      <dd className="min-w-0 text-sm font-medium wrap-break-word text-ink">{children}</dd>
    </div>
  )
}

const notSet = <span className="font-normal text-muted">Not set</span>

function DrawerSkeleton() {
  return (
    <div className="flex flex-col gap-6" aria-busy="true" aria-label="Loading user">
      <div className="flex items-center gap-4">
        <Skeleton className="size-14 rounded-full" />
        <div className="flex flex-1 flex-col gap-2">
          <Skeleton className="h-5 w-40" />
          <Skeleton className="h-4 w-56" />
        </div>
      </div>
      <div className="flex flex-col gap-3">
        {Array.from({ length: 5 }, (_, index) => (
          <Skeleton key={index} className="h-9 w-full" />
        ))}
      </div>
    </div>
  )
}

function ActivityList({ userId }) {
  const trail = useAuditTrail(userId)
  const roles = useRoles()
  const roleName = (id) => roles.data?.find((role) => role.id === id)?.name ?? 'another role'

  if (trail.isPending) {
    return (
      <div className="flex flex-col gap-2.5">
        <Skeleton className="h-10 w-full" />
        <Skeleton className="h-10 w-full" />
      </div>
    )
  }
  if (trail.isError) return <p className="text-[0.8125rem] text-muted">Couldn't load activity.</p>
  if (trail.data.length === 0) return <p className="text-[0.8125rem] text-muted">No activity yet.</p>

  return (
    <ol className="flex flex-col">
      {trail.data.map((entry) => (
        <li key={entry.id} className="relative flex gap-3 pb-4 last:pb-0">
          <span aria-hidden="true" className="relative mt-1.5 flex flex-none flex-col items-center">
            <span className="size-2 rounded-full bg-focus ring-3 ring-lavender" />
          </span>
          <div className="flex min-w-0 flex-col gap-0.5">
            <span className="text-[0.84375rem] font-medium text-ink">{describeUserActivity(entry, { roleName })}</span>
            <span className="text-xs text-muted" title={formatDateTime(entry.createdAt)}>
              {entry.actor?.id === userId ? 'By themselves' : `By ${entry.actor?.name ?? 'the system'}`} ·{' '}
              {formatRelativeTime(entry.createdAt)}
            </span>
          </div>
        </li>
      ))}
    </ol>
  )
}

/** Edit name, email, phone, role, team and region. Saves only what changed. */
function EditUserForm({ user, onDone }) {
  const formId = useId()
  const toast = useToast()
  const confirm = useConfirm()
  const { canGrant } = useAuth()
  const roles = useRoles()
  const teams = useTeams()
  const regions = useRegions()
  const updateUser = useUpdateUser()

  const original = userFormValues(user)
  const [values, setValues] = useState(original)
  const [errors, setErrors] = useState({ formError: '', fieldErrors: {} })

  const assignableRoles = (roles.data ?? []).filter(canGrant)
  const changes = updateUserPayload(original, values)
  const hasChanges = Object.keys(changes).length > 0

  function update(patch) {
    setValues((current) => ({ ...current, ...patch }))
    setErrors((current) => {
      const fieldErrors = { ...current.fieldErrors }
      for (const field of Object.keys(patch)) delete fieldErrors[field]
      return { ...current, fieldErrors }
    })
  }

  async function handleSubmit(event) {
    event.preventDefault()
    if (!hasChanges) {
      onDone()
      return
    }

    const role = assignableRoles.find((candidate) => candidate.id === values.roleId)
    const fieldErrors = validateUserForm(values, role)
    if (Object.keys(fieldErrors).length > 0) {
      setErrors({ formError: '', fieldErrors })
      return
    }

    // Role, team, region and sign-in email change what they can do and see: ask first.
    const nameOf = (list, id, none) => (id ? (list.find((item) => item.id === id)?.name ?? 'another one') : none)
    const details = []
    if (values.roleId !== original.roleId) {
      details.push(`Role: ${user.role?.name ?? 'none'} → ${role?.name ?? 'another role'}`)
    }
    if (values.teamId !== original.teamId) {
      details.push(
        `Team: ${nameOf(teams.data ?? [], original.teamId, 'no team')} → ${nameOf(teams.data ?? [], values.teamId, 'no team')}`,
      )
    }
    const otherNames = (ids) => ids.map((id) => nameOf(teams.data ?? [], id)).join(', ') || 'none'
    if (otherNames(values.otherTeamIds) !== otherNames(original.otherTeamIds)) {
      details.push(`Also takes leads for: ${otherNames(original.otherTeamIds)} → ${otherNames(values.otherTeamIds)}`)
    }
    if (values.regionId !== original.regionId) {
      details.push(
        `Region: ${nameOf(regions.data ?? [], original.regionId, 'no region')} → ${nameOf(regions.data ?? [], values.regionId, 'no region')}`,
      )
    }
    if (changes.email) details.push(`Sign-in email: ${original.email} → ${changes.email}`)
    if (details.length > 0) {
      const ok = await confirm({
        title: `Save these changes for ${user.name}?`,
        body: 'This changes what they can see and do. It applies within a minute.',
        details,
        confirmLabel: 'Save changes',
      })
      if (!ok) return
    }

    try {
      const updated = await updateUser.mutateAsync({ id: user.id, ...changes })
      toast.success('Changes saved', updated.name)
      onDone()
    } catch (error) {
      setErrors(userFormErrors(error))
    }
  }

  return (
    <form id={formId} onSubmit={handleSubmit} noValidate className="flex flex-col gap-5">
      {errors.formError && <Alert>{errors.formError}</Alert>}
      <UserFormFields
        idPrefix={formId}
        values={values}
        onChange={update}
        errors={errors.fieldErrors}
        roles={assignableRoles}
        teams={teams.data ?? []}
        regions={regions.data ?? []}
        loading={roles.isPending || teams.isPending || regions.isPending}
      />
      <div className="sticky -bottom-5 -mx-6 -mb-5 flex justify-end gap-2.5 border-t border-line-soft bg-surface px-6 py-4">
        <Button variant="secondary" onClick={onDone} disabled={updateUser.isPending}>
          Cancel
        </Button>
        <Button type="submit" loading={updateUser.isPending} disabled={!hasChanges}>
          Save changes
        </Button>
      </div>
    </form>
  )
}

/**
 * Side panel for one user: details, actions and recent activity.
 * Actions only appear if you may manage this person (not yourself, not someone with more access).
 */
export function UserDrawer({ userId, onClose }) {
  const toast = useToast()
  const confirm = useConfirm()
  const { user: me, can, canGrant } = useAuth()
  const userQuery = useUser(userId)
  const roles = useRoles()
  const updateUser = useUpdateUser()
  const emailEnabled = useEmailEnabled()
  const sendWelcome = useSendWelcomeEmail()
  const photos = useUserPhotos()
  const removePhoto = useRemoveUserPhoto()

  const [mode, setMode] = useState('view')
  const [dialog, setDialog] = useState(null) // 'reset' | 'status'
  const [statusError, setStatusError] = useState('')

  const user = userQuery.data
  const role = roles.data?.find((candidate) => candidate.id === user?.role?.id)
  const isSelf = user?.id === me.id
  const canManage = can(P.USER_MANAGE) && !isSelf && Boolean(role) && canGrant(role)

  async function sendWelcomeEmail() {
    const done = await confirm({
      title: `Email ${user.name} a set-password link?`,
      body: `A link to set their password goes to ${user.email}. It works for 72 hours.`,
      confirmLabel: 'Send email',
      action: () => sendWelcome.mutateAsync(user.id),
    })
    if (done) toast.success('Welcome email sent', done.result?.message ?? `To ${user.email}`)
  }

  async function removeTheirPhoto() {
    const done = await confirm({
      title: `Remove ${user.name}’s photo?`,
      body: 'Their initials show instead. They can add a photo again from their Account.',
      confirmLabel: 'Remove photo',
      tone: 'danger',
      action: () => removePhoto.mutateAsync(user.id),
    })
    if (done) toast.success('Photo removed')
  }

  async function toggleActive() {
    setStatusError('')
    try {
      await updateUser.mutateAsync({ id: user.id, isActive: !user.isActive })
      toast.success(user.isActive ? `${user.name} deactivated` : `${user.name} reactivated`)
      setDialog(null)
    } catch (error) {
      setStatusError(error.message)
    }
  }

  const editing = mode === 'edit' && user

  return (
    <>
      <Dialog
        open
        onClose={onClose}
        placement="right"
        size="md"
        title={editing ? 'Edit user' : 'User details'}
        dismissOnBackdrop={!editing}
      >
        {userQuery.isPending && <DrawerSkeleton />}

        {userQuery.isError && (
          <EmptyState
            icon={UsersIcon}
            tone="rose"
            title={userQuery.error.status === 404 ? 'User not found' : "Couldn't load this user"}
            description={
              userQuery.error.status === 404
                ? "They may have been removed, or they're outside the part of the organisation you can see."
                : userQuery.error.message
            }
            action={
              <Button variant="secondary" onClick={onClose}>
                Close
              </Button>
            }
          />
        )}

        {editing && <EditUserForm user={user} onDone={() => setMode('view')} />}

        {user && !editing && (
          <div className="flex flex-col gap-6">
            <div className="flex items-start gap-4">
              <Avatar name={user.name} userId={user.id} size="xl" className="size-14 text-base" />
              <div className="flex min-w-0 flex-col gap-1.5">
                <p className="text-lg leading-tight font-bold wrap-break-word">{user.name}</p>
                <p className="text-[0.84375rem] break-all text-muted">{user.email}</p>
                <UserBadges user={user} isSelf={isSelf} />
                {canManage && photos.data?.[user.id] && (
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={removeTheirPhoto}
                    className="-ml-2 self-start text-rose-ink hover:bg-rose hover:text-rose-ink"
                  >
                    <TrashIcon size={15} />
                    Remove photo
                  </Button>
                )}
              </div>
            </div>

            {user.isActive && user.mustChangePassword && (
              <Alert tone="warning">
                Hasn't chosen their own password yet. They'll be asked to the next time they sign in.
              </Alert>
            )}

            <dl className="flex flex-col rounded-control border border-line px-4">
              <DetailRow label="Role">
                <span className="flex flex-wrap items-center gap-2">
                  {user.role?.name ?? notSet}
                  {user.role && (
                    <Pill tone={SCOPE_INFO[user.role.scope].tone} size="sm">
                      {SCOPE_INFO[user.role.scope].label} scope
                    </Pill>
                  )}
                </span>
              </DetailRow>
              <DetailRow label="Team">{user.team?.name ?? notSet}</DetailRow>
              {otherTeamsOf(user).length > 0 && (
                <DetailRow label="Also takes leads for">
                  {otherTeamsOf(user)
                    .map((team) => team.name)
                    .join(', ')}
                </DetailRow>
              )}
              {user.region && <DetailRow label="Region">{user.region.name}</DetailRow>}
              <DetailRow label="Job title">{user.title || notSet}</DetailRow>
              <DetailRow label="Mobile">{user.phone || notSet}</DetailRow>
              <DetailRow label="Last sign-in">
                {user.lastLoginAt ? (
                  <span title={formatDateTime(user.lastLoginAt)}>{formatRelativeTime(user.lastLoginAt)}</span>
                ) : (
                  <span className="font-normal text-muted">Never</span>
                )}
              </DetailRow>
              <DetailRow label="Added">
                {formatDate(user.createdAt)}
                {user.createdBy?.name && <span className="font-normal text-muted"> by {user.createdBy.name}</span>}
              </DetailRow>
            </dl>

            {canManage ? (
              <section className="flex flex-col gap-2.5">
                <Eyebrow>Actions</Eyebrow>
                <div className="grid gap-2 sm:grid-cols-2">
                  <Button variant="secondary" onClick={() => setMode('edit')} className="justify-start">
                    <PencilIcon size={18} />
                    Edit details
                  </Button>
                  <Button variant="secondary" onClick={() => setDialog('reset')} className="justify-start">
                    <KeyIcon size={18} />
                    Reset password
                  </Button>
                  {emailEnabled && user.isActive && (
                    <Button
                      variant="secondary"
                      onClick={sendWelcomeEmail}
                      loading={sendWelcome.isPending}
                      className="justify-start sm:col-span-2"
                    >
                      <MailIcon size={18} />
                      Send welcome email
                      <span className="ml-auto text-[0.75rem] font-normal text-muted">Link to set their password</span>
                    </Button>
                  )}
                  <Button
                    variant="secondary"
                    onClick={() => {
                      setStatusError('')
                      setDialog('status')
                    }}
                    className={
                      user.isActive
                        ? 'justify-start text-rose-ink hover:bg-rose sm:col-span-2'
                        : 'justify-start sm:col-span-2'
                    }
                  >
                    <UserOffIcon size={18} />
                    {user.isActive ? 'Deactivate account' : 'Reactivate account'}
                  </Button>
                </div>
              </section>
            ) : (
              <p className="rounded-xl bg-page px-4 py-3 text-[0.8125rem] leading-relaxed text-ink-3">
                {isSelf
                  ? 'This is your account. Change your password from the menu at the bottom of the sidebar; another admin can change your role or team.'
                  : can(P.USER_MANAGE)
                    ? "This person's role has access you don't have, so you can't change their account."
                    : 'You can view users but not change them.'}
              </p>
            )}

            {can(P.AUDIT_VIEW) && (
              <section className="flex flex-col gap-3">
                <div className="flex items-center justify-between gap-3">
                  <Eyebrow>Recent activity</Eyebrow>
                  <Link
                    to={`/admin/activity?user=${user.id}`}
                    className="text-[0.78125rem] font-semibold text-accent-ink hover:underline"
                  >
                    All activity and devices
                  </Link>
                </div>
                <ActivityList userId={user.id} />
              </section>
            )}
          </div>
        )}
      </Dialog>

      {dialog === 'reset' && user && <ResetPasswordDialog user={user} onClose={() => setDialog(null)} />}

      {dialog === 'status' && user && (
        <ConfirmDialog
          open
          onClose={() => setDialog(null)}
          onConfirm={toggleActive}
          busy={updateUser.isPending}
          error={statusError}
          tone={user.isActive ? 'danger' : 'primary'}
          title={user.isActive ? `Deactivate ${user.name}?` : `Reactivate ${user.name}?`}
          confirmLabel={user.isActive ? 'Deactivate' : 'Reactivate'}
        >
          {user.isActive
            ? "They'll be signed out on every device straight away and won't be able to sign in. Their history stays, and you can reactivate them at any time."
            : 'They’ll be able to sign in again with their existing password.'}
        </ConfirmDialog>
      )}
    </>
  )
}
