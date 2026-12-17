import { useId, useState } from 'react'
import { useCreateRole, useDeleteRole, useUpdateRole } from '../../../api/roles'
import { useAuth } from '../../../auth/useAuth'
import { CopyPlusIcon, LockIcon, TrashIcon } from '../../../components/icons'
import { useToast } from '../../../components/toast/useToast'
import { useConfirm } from '../../../components/confirm/useConfirm'
import { Alert } from '../../../components/ui/Alert'
import { Button } from '../../../components/ui/Button'
import { ConfirmDialog } from '../../../components/ui/ConfirmDialog'
import { Dialog } from '../../../components/ui/Dialog'
import { FormField } from '../../../components/ui/FormField'
import { Input } from '../../../components/ui/Input'
import { Textarea } from '../../../components/ui/Textarea'
import { P, SCOPE_INFO, SCOPE_RANK } from '../../../constants/permissions'
import { cn } from '../../../lib/cn'
import { fieldA11y, formErrorsFrom } from '../../../lib/forms'
import { plural } from '../../../lib/format'

const SCOPES = ['own', 'team', 'region', 'all']

/** Why this role can't be edited by the current user (null = editable). */
function readOnlyReason({ role, can, canGrant, myRoleId }) {
  if (!role) return null
  if (role.isSystem) return `${role.name} is a built-in role. Its permissions are set by the CRM and can’t be changed.`
  if (!can(P.ROLE_MANAGE)) return 'You can view roles, but changing them needs the “Create and edit roles” permission.'
  if (role.id === myRoleId) return 'This is your own role. Ask another admin to change it.'
  if (!canGrant(role)) return 'This role has access you don’t have, so you can’t change it.'
  return null
}

function initialValues(role, template, myPermissions, myScope) {
  if (role) {
    return {
      name: role.name,
      description: role.description ?? '',
      scope: role.scope,
      permissions: new Set(role.permissions),
    }
  }
  if (template) {
    // Duplicating: keep only what this admin is allowed to grant.
    return {
      name: `Copy of ${template.name}`.slice(0, 50),
      description: template.description ?? '',
      scope: SCOPE_RANK[template.scope] <= SCOPE_RANK[myScope] ? template.scope : myScope,
      permissions: new Set(template.permissions.filter((permission) => myPermissions.has(permission))),
    }
  }
  return { name: '', description: '', scope: 'own', permissions: new Set() }
}

const sameSet = (a, b) => a.size === b.size && [...a].every((item) => b.has(item))

/** "Select all" checkbox for a permission group, with the half-checked state. */
function GroupCheckbox({ checked, indeterminate, disabled, onChange, label }) {
  return (
    <label className={cn('flex items-center gap-2 text-xs font-semibold text-ink-3', !disabled && 'cursor-pointer')}>
      <input
        type="checkbox"
        ref={(element) => {
          if (element) element.indeterminate = indeterminate
        }}
        checked={checked}
        disabled={disabled}
        onChange={onChange}
        aria-label={label}
        className="size-4 accent-accent"
      />
      Select all
    </label>
  )
}

/**
 * Create, view, edit, duplicate or delete a role.
 *  - role:     edit/view this role
 *  - template: create a new role pre-filled from this one ("Duplicate")
 *  - neither:  create a blank role
 */
export function RoleEditorDialog({ role, template, catalog, onClose, onDuplicate }) {
  const formId = useId()
  const toast = useToast()
  const confirm = useConfirm()
  const { user: me, permissions: myPermissions, can, canGrant } = useAuth()
  const myScope = me.role?.scope ?? 'own'

  const createRole = useCreateRole()
  const updateRole = useUpdateRole()
  const deleteRole = useDeleteRole()

  const [values, setValues] = useState(() => initialValues(role, template, myPermissions, myScope))
  const [errors, setErrors] = useState({ formError: '', fieldErrors: {} })
  const [confirmDelete, setConfirmDelete] = useState(false)
  const [deleteError, setDeleteError] = useState('')

  const isNew = !role
  const lockedReason = readOnlyReason({ role, can, canGrant, myRoleId: me.role?.id })
  const readOnly = Boolean(lockedReason)
  const saving = createRole.isPending || updateRole.isPending

  const dirty =
    isNew ||
    values.name.trim() !== role.name ||
    values.description.trim() !== (role.description ?? '') ||
    values.scope !== role.scope ||
    !sameSet(values.permissions, new Set(role.permissions))

  function togglePermission(key, enabled) {
    setValues((current) => {
      const permissions = new Set(current.permissions)
      if (enabled) permissions.add(key)
      else permissions.delete(key)
      return { ...current, permissions }
    })
  }

  function toggleGroup(keys, enabled) {
    setValues((current) => {
      const permissions = new Set(current.permissions)
      for (const key of keys) {
        if (enabled) permissions.add(key)
        else permissions.delete(key)
      }
      return { ...current, permissions }
    })
  }

  async function handleSubmit(event) {
    event.preventDefault()
    if (values.name.trim().length < 2) {
      setErrors({ formError: '', fieldErrors: { name: 'Give the role a name (at least 2 characters).' } })
      return
    }

    const body = {
      name: values.name.trim(),
      description: values.description.trim(),
      scope: values.scope,
      permissions: [...values.permissions],
    }
    setErrors({ formError: '', fieldErrors: {} })
    if (!isNew && (role.userCount ?? 0) > 0) {
      const ok = await confirm({
        title: `Save changes to ${role.name}?`,
        body: `This changes what ${plural(role.userCount, 'person', 'people')} with this role can see and do, within a minute.`,
        confirmLabel: 'Save role',
      })
      if (!ok) return
    }
    try {
      if (isNew) {
        const created = await createRole.mutateAsync(body)
        toast.success(`${created.name} created`, plural(created.permissions.length, 'permission'))
      } else {
        await updateRole.mutateAsync({ id: role.id, ...body })
        toast.success('Role saved', `Changes apply to everyone with this role within a minute.`)
      }
      onClose()
    } catch (error) {
      if (error.code === 'ROLE_EXISTS' || error.code === 'DUPLICATE_KEY') {
        setErrors({ formError: '', fieldErrors: { name: 'A role with this name already exists.' } })
      } else {
        setErrors(formErrorsFrom(error))
      }
    }
  }

  async function handleDelete() {
    setDeleteError('')
    try {
      await deleteRole.mutateAsync(role.id)
      toast.success(`${role.name} deleted`)
      setConfirmDelete(false)
      onClose()
    } catch (error) {
      setDeleteError(error.message)
    }
  }

  const title = isNew ? (template ? 'Duplicate role' : 'New role') : readOnly ? role.name : 'Edit role'
  const canDelete = !isNew && !readOnly
  const inUse = (role?.userCount ?? 0) > 0

  return (
    <>
      <Dialog
        open
        onClose={onClose}
        title={title}
        description={
          isNew
            ? 'A role is a set of permissions plus a data scope. You can only grant what you have yourself.'
            : `${plural(role.userCount ?? 0, 'person', 'people')} ${role.userCount === 1 ? 'has' : 'have'} this role.`
        }
        size="xl"
        dismissOnBackdrop={readOnly}
        busy={saving}
        footer={
          <>
            {canDelete && (
              <Button
                variant="ghost"
                className="mr-auto text-rose-ink hover:bg-rose hover:text-rose-ink"
                disabled={inUse || saving}
                title={inUse ? 'Move everyone to another role before deleting this one.' : undefined}
                onClick={() => {
                  setDeleteError('')
                  setConfirmDelete(true)
                }}
              >
                <TrashIcon size={18} />
                Delete
              </Button>
            )}
            {!isNew && can(P.ROLE_MANAGE) && (
              <Button variant="secondary" onClick={() => onDuplicate(role)} disabled={saving}>
                <CopyPlusIcon size={18} />
                Duplicate
              </Button>
            )}
            <Button variant="secondary" onClick={onClose} disabled={saving}>
              {readOnly ? 'Close' : 'Cancel'}
            </Button>
            {!readOnly && (
              <Button type="submit" form={formId} loading={saving} disabled={!dirty}>
                {isNew ? 'Create role' : 'Save changes'}
              </Button>
            )}
          </>
        }
      >
        <form id={formId} onSubmit={handleSubmit} noValidate className="flex flex-col gap-6">
          {lockedReason && (
            <Alert tone="info" className="flex items-start gap-2.5">
              <LockIcon size={18} className="mt-px flex-none" />
              <span>{lockedReason}</span>
            </Alert>
          )}
          {errors.formError && <Alert>{errors.formError}</Alert>}
          {!isNew && inUse && !readOnly && (
            <p className="-mt-2 text-[0.78125rem] text-muted">
              Can’t be deleted while people have it. Move them to another role first.
            </p>
          )}

          <div className="grid gap-x-4 gap-y-5 sm:grid-cols-2">
            <FormField id={`${formId}-name`} label="Role name" error={errors.fieldErrors.name}>
              <Input
                id={`${formId}-name`}
                value={values.name}
                onChange={(event) => {
                  setValues((current) => ({ ...current, name: event.target.value }))
                  setErrors((current) => ({ ...current, fieldErrors: {} }))
                }}
                maxLength={50}
                disabled={readOnly}
                placeholder="e.g. Quality Analyst"
                data-autofocus={isNew || undefined}
                {...fieldA11y(`${formId}-name`, errors.fieldErrors.name)}
              />
            </FormField>
            <FormField id={`${formId}-description`} label="Description (optional)">
              <Textarea
                id={`${formId}-description`}
                value={values.description}
                onChange={(event) => setValues((current) => ({ ...current, description: event.target.value }))}
                maxLength={300}
                rows={2}
                disabled={readOnly}
                className="min-h-12.5"
                placeholder="What is this role for?"
              />
            </FormField>
          </div>

          <fieldset className="flex flex-col gap-3" disabled={readOnly}>
            <legend className="mb-3 text-[0.8125rem] font-semibold text-ink-2">Data scope: which records they see</legend>
            <div className="grid gap-2.5 sm:grid-cols-2">
              {SCOPES.map((scope) => {
                const tooWide = SCOPE_RANK[scope] > SCOPE_RANK[myScope]
                const disabled = readOnly || tooWide
                const checked = values.scope === scope
                return (
                  <label
                    key={scope}
                    title={tooWide ? 'Wider than your own scope, so you can’t grant it' : undefined}
                    className={cn(
                      'flex items-start gap-3 rounded-control border p-3.5 transition-colors',
                      checked ? 'border-accent/40 bg-accent-tint' : 'border-line',
                      disabled ? 'cursor-not-allowed opacity-60' : 'cursor-pointer hover:border-accent/30',
                    )}
                  >
                    <input
                      type="radio"
                      name={`${formId}-scope`}
                      value={scope}
                      checked={checked}
                      disabled={disabled}
                      onChange={() => setValues((current) => ({ ...current, scope }))}
                      className="mt-0.5 size-4 accent-accent"
                    />
                    <span className="flex flex-col gap-0.5">
                      <span className="text-sm font-semibold">{SCOPE_INFO[scope].label}</span>
                      <span className="text-[0.78125rem] text-muted">{SCOPE_INFO[scope].sees}</span>
                    </span>
                  </label>
                )
              })}
            </div>
          </fieldset>

          <fieldset className="flex flex-col gap-3" disabled={readOnly}>
            <legend className="mb-3 flex w-full items-center justify-between text-[0.8125rem] font-semibold text-ink-2">
              Permissions
              <span className="font-medium text-muted">{plural(values.permissions.size, 'selected', 'selected')}</span>
            </legend>
            {catalog.groups.map((group) => {
              const keys = group.permissions.map((permission) => permission.key)
              const grantable = keys.filter((key) => myPermissions.has(key))
              const selectedCount = grantable.filter((key) => values.permissions.has(key)).length
              return (
                <div key={group.group} className="overflow-hidden rounded-2xl border border-line">
                  <div className="flex items-center justify-between gap-3 bg-page px-4 py-2.5">
                    <span className="text-[0.71875rem] font-bold tracking-widest text-muted uppercase">{group.group}</span>
                    {!readOnly && grantable.length > 0 && (
                      <GroupCheckbox
                        label={`Select all ${group.group} permissions`}
                        checked={selectedCount === grantable.length}
                        indeterminate={selectedCount > 0 && selectedCount < grantable.length}
                        onChange={(event) => toggleGroup(grantable, event.target.checked)}
                      />
                    )}
                  </div>
                  {group.permissions.map((permission) => {
                    const locked = !myPermissions.has(permission.key)
                    const disabled = readOnly || locked
                    return (
                      <label
                        key={permission.key}
                        title={locked && !readOnly ? 'You don’t have this permission, so you can’t grant it' : undefined}
                        className={cn(
                          'flex items-start gap-3 border-t border-line-soft px-4 py-3 transition-colors',
                          disabled ? 'cursor-not-allowed' : 'cursor-pointer hover:bg-page/60',
                        )}
                      >
                        <input
                          type="checkbox"
                          checked={values.permissions.has(permission.key)}
                          disabled={disabled}
                          onChange={(event) => togglePermission(permission.key, event.target.checked)}
                          className="mt-0.5 size-4 flex-none accent-accent"
                        />
                        <span className={cn('flex min-w-0 flex-1 flex-col gap-0.5', disabled && !readOnly && 'opacity-60')}>
                          <span className="text-sm text-ink">{permission.description}</span>
                          <code className="font-mono text-[0.71875rem] text-muted">{permission.key}</code>
                        </span>
                        {locked && !readOnly && <LockIcon size={16} className="mt-0.5 flex-none text-muted" />}
                      </label>
                    )
                  })}
                </div>
              )
            })}
          </fieldset>
        </form>
      </Dialog>

      {confirmDelete && (
        <ConfirmDialog
          open
          onClose={() => setConfirmDelete(false)}
          onConfirm={handleDelete}
          busy={deleteRole.isPending}
          error={deleteError}
          tone="danger"
          title={`Delete ${role.name}?`}
          confirmLabel="Delete role"
        >
          This can’t be undone. Nobody has this role right now, so no one loses access.
        </ConfirmDialog>
      )}
    </>
  )
}
