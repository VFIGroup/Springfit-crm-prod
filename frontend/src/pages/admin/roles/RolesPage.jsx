import { useState } from 'react'
import { usePermissionCatalog, useRoles } from '../../../api/roles'
import { useAuth } from '../../../auth/useAuth'
import { AlertIcon, LockIcon, PlusIcon, ShieldIcon, UsersIcon } from '../../../components/icons'
import { Button } from '../../../components/ui/Button'
import { Card } from '../../../components/ui/Card'
import { EmptyState } from '../../../components/ui/EmptyState'
import { Pill } from '../../../components/ui/Pill'
import { Skeleton } from '../../../components/ui/Skeleton'
import { P, SCOPE_INFO } from '../../../constants/permissions'
import { cn } from '../../../lib/cn'
import { plural } from '../../../lib/format'
import { focusRing } from '../../../lib/styles'
import { RoleEditorDialog } from './RoleEditorDialog'

function RoleCard({ role, isMine, onOpen }) {
  const scope = SCOPE_INFO[role.scope]
  return (
    <button
      type="button"
      onClick={onOpen}
      className={cn(
        'group flex min-h-44 cursor-pointer flex-col gap-4 rounded-card border border-line bg-surface p-5 text-left shadow-card transition',
        'hover:-translate-y-0.5 hover:border-accent/30',
        focusRing,
      )}
    >
      <div className="flex items-start justify-between gap-3">
        <span className="flex size-10 flex-none items-center justify-center rounded-xl bg-lavender text-lavender-ink">
          {role.isSystem ? <LockIcon size={19} /> : <ShieldIcon size={19} />}
        </span>
        <span className="flex flex-wrap justify-end gap-1.5">
          {isMine && <Pill tone="lavender">Your role</Pill>}
          {role.isSystem && <Pill tone="neutral">Built-in</Pill>}
        </span>
      </div>

      <div className="flex flex-1 flex-col gap-1">
        <span className="text-base font-bold transition-colors group-hover:text-accent-ink">{role.name}</span>
        <span className="line-clamp-2 text-[0.8125rem] leading-relaxed text-muted">
          {role.description || 'No description'}
        </span>
      </div>

      <div className="flex flex-wrap items-center gap-x-3 gap-y-2 border-t border-line-soft pt-3.5 text-[0.78125rem] text-ink-3">
        <Pill tone={scope.tone} size="sm" title={`Sees: ${scope.sees.toLowerCase()}`}>
          {scope.label} scope
        </Pill>
        <span>{plural(role.permissions.length, 'permission')}</span>
        <span className="flex items-center gap-1.5">
          <UsersIcon size={15} />
          {plural(role.userCount, 'person', 'people')}
        </span>
      </div>
    </button>
  )
}

function RolesSkeleton() {
  return Array.from({ length: 6 }, (_, index) => (
    <div key={index} className="flex min-h-44 flex-col gap-4 rounded-card border border-line bg-surface p-5">
      <Skeleton className="size-10 rounded-xl" />
      <Skeleton className="h-4 w-36" />
      <Skeleton className="h-3 w-full" />
      <Skeleton className="mt-auto h-5 w-48" />
    </div>
  ))
}

export function RolesPage() {
  const { user: me, can } = useAuth()
  const roles = useRoles()
  const catalog = usePermissionCatalog()
  // { role } to view/edit, { template } to duplicate, {} for a blank new role
  const [editor, setEditor] = useState(null)

  const failed = roles.isError || catalog.isError
  const loading = roles.isPending || catalog.isPending

  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="max-w-2xl text-[0.84375rem] leading-relaxed text-muted">
          A role bundles permissions with a <span className="font-semibold text-ink-2">data scope</span>: own, team,
          region or all records. Changes apply to everyone with the role within a minute.
        </p>
        {can(P.ROLE_MANAGE) && (
          <Button onClick={() => setEditor({})} className="gap-2" disabled={loading || failed}>
            <PlusIcon size={18} />
            New role
          </Button>
        )}
      </div>

      {failed ? (
        <Card className="p-0">
          <EmptyState
            icon={AlertIcon}
            tone="rose"
            title="Couldn't load roles"
            description={(roles.error ?? catalog.error)?.message}
            action={
              <Button
                variant="secondary"
                onClick={() => {
                  roles.refetch()
                  catalog.refetch()
                }}
              >
                Try again
              </Button>
            }
          />
        </Card>
      ) : (
        <div className="grid gap-4 sm:grid-cols-2 2xl:grid-cols-3">
          {loading ? (
            <RolesSkeleton />
          ) : (
            roles.data.map((role) => (
              <RoleCard
                key={role.id}
                role={role}
                isMine={role.id === me.role?.id}
                onOpen={() => setEditor({ role })}
              />
            ))
          )}
        </div>
      )}

      {editor && catalog.data && (
        <RoleEditorDialog
          // A new key resets the form when switching from "edit" to "duplicate".
          key={editor.role?.id ?? `new-${editor.template?.id ?? 'blank'}`}
          role={editor.role}
          template={editor.template}
          catalog={catalog.data}
          onClose={() => setEditor(null)}
          onDuplicate={(role) => setEditor({ template: role })}
        />
      )}
    </>
  )
}
