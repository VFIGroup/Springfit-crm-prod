import { useEffect, useState } from 'react'
import { useSearchParams } from 'react-router'
import { useTeams } from '../../../api/org'
import { useRoles } from '../../../api/roles'
import { useUsers } from '../../../api/users'
import { useAuth } from '../../../auth/useAuth'
import { AlertIcon, ChevronRightIcon, PlusIcon, SearchIcon } from '../../../components/icons'
import { SearchField } from '../../../components/SearchField'
import { Avatar } from '../../../components/ui/Avatar'
import { Button } from '../../../components/ui/Button'
import { Card } from '../../../components/ui/Card'
import { EmptyState } from '../../../components/ui/EmptyState'
import { Pagination } from '../../../components/ui/Pagination'
import { Pill } from '../../../components/ui/Pill'
import { Select } from '../../../components/ui/Select'
import { Skeleton } from '../../../components/ui/Skeleton'
import { Spinner } from '../../../components/ui/Spinner'
import { AVATAR_TONES } from '../../../constants/tones'
import { P, SCOPE_INFO } from '../../../constants/permissions'
import { useDebouncedValue } from '../../../hooks/useDebouncedValue'
import { cn } from '../../../lib/cn'
import { formatDateTime, formatRelativeTime, plural } from '../../../lib/format'
import { focusRing } from '../../../lib/styles'
import { AddUserDialog } from './AddUserDialog'
import { UserStatusPill } from './UserBadges'
import { UserDrawer } from './UserDrawer'

const PAGE_SIZE = 20
const COLUMNS = ['User', 'Role', 'Team / region', 'Status', 'Last sign-in', '']
const ROW_GRID =
  'grid grid-cols-[minmax(230px,2.2fr)_minmax(150px,1.3fr)_minmax(150px,1.3fr)_minmax(150px,1.2fr)_minmax(110px,0.9fr)_28px] items-center gap-4 px-4'

/** Stable colour per person, so the same user always gets the same avatar tone. */
function toneFor(id) {
  const sum = [...id].reduce((total, char) => total + char.charCodeAt(0), 0)
  return AVATAR_TONES[sum % AVATAR_TONES.length]
}

/** Filters live in the URL (?q=&role=&team=&status=&page=&user=) so refresh and Back keep them. */
function useUserFilters() {
  const [params, setParams] = useSearchParams()

  const filters = {
    page: Math.max(1, Number(params.get('page')) || 1),
    limit: PAGE_SIZE,
    search: params.get('q') ?? '',
    roleId: params.get('role') ?? '',
    teamId: params.get('team') ?? '',
    status: params.get('status') ?? '',
  }

  /** Change some params. Filters reset to page 1 unless `page` itself is being set. */
  function update(changes) {
    setParams(
      (current) => {
        const next = new URLSearchParams(current)
        for (const [key, value] of Object.entries(changes)) {
          if (value) next.set(key, value)
          else next.delete(key)
        }
        if (!('page' in changes)) next.delete('page')
        return next
      },
      { replace: true },
    )
  }

  return { filters, openUserId: params.get('user'), update }
}

function TableSkeleton() {
  return Array.from({ length: 6 }, (_, index) => (
    <div key={index} className={cn(ROW_GRID, 'border-b border-line-soft py-3.5')}>
      <div className="flex items-center gap-3">
        <Skeleton className="size-9 rounded-full" />
        <div className="flex flex-col gap-1.5">
          <Skeleton className="h-3.5 w-32" />
          <Skeleton className="h-3 w-44" />
        </div>
      </div>
      <Skeleton className="h-6 w-24 rounded-full" />
      <Skeleton className="h-3.5 w-28" />
      <Skeleton className="h-6 w-16 rounded-full" />
      <Skeleton className="h-3.5 w-20" />
      <span />
    </div>
  ))
}

function UserRow({ user, isSelf, onOpen }) {
  const scope = user.role ? SCOPE_INFO[user.role.scope] : null
  return (
    <div
      role="row"
      onClick={onOpen}
      className={cn(
        ROW_GRID,
        'group cursor-pointer rounded-xl border-b border-line-soft py-3 text-[13.5px] transition-colors hover:bg-page/70',
        !user.isActive && 'text-muted',
      )}
    >
      <div role="cell" className="flex min-w-0 items-center gap-3">
        <Avatar name={user.name} tone={toneFor(user.id)} className={cn(!user.isActive && 'opacity-60')} />
        <div className="flex min-w-0 flex-col gap-0.5">
          {/* The name is the keyboard-accessible way to open the row */}
          <span className="flex min-w-0 items-center gap-2">
            <button
              type="button"
              className={cn('min-w-0 cursor-pointer truncate text-left font-semibold text-ink', focusRing)}
            >
              {user.name}
            </button>
            {isSelf && (
              <Pill tone="lavender" size="sm" className="flex-none">
                You
              </Pill>
            )}
          </span>
          <span className="truncate text-xs text-muted">{user.email}</span>
        </div>
      </div>
      <div role="cell" className="flex min-w-0 flex-col items-start gap-1">
        {user.role ? (
          <Pill tone={scope.tone} className="max-w-full truncate" title={`Sees: ${scope.sees.toLowerCase()}`}>
            {user.role.name}
          </Pill>
        ) : (
          <span className="text-muted">No role</span>
        )}
      </div>
      <div role="cell" className="flex min-w-0 flex-col gap-0.5">
        <span className="truncate font-medium text-ink-2">{user.team?.name ?? '—'}</span>
        <span className="truncate text-xs text-muted">{user.region?.name ?? 'No region'}</span>
      </div>
      <div role="cell">
        <UserStatusPill user={user} />
      </div>
      <div role="cell" className="text-muted" title={formatDateTime(user.lastLoginAt) ?? undefined}>
        {formatRelativeTime(user.lastLoginAt) ?? 'Never'}
      </div>
      <div role="cell" className="flex justify-end text-muted transition-colors group-hover:text-accent">
        <ChevronRightIcon size={18} />
      </div>
    </div>
  )
}

export function UsersPage() {
  const { user: me, can } = useAuth()
  const { filters, openUserId, update } = useUserFilters()
  const [searchText, setSearchText] = useState(filters.search)
  const debouncedSearch = useDebouncedValue(searchText.trim(), 300)
  const [addOpen, setAddOpen] = useState(false)

  // Typing in the search box updates the URL once the user pauses. Deliberately runs only when
  // the debounced text changes, not when other filters do.
  useEffect(() => {
    if (debouncedSearch !== filters.search) update({ q: debouncedSearch })
  }, [debouncedSearch]) // eslint-disable-line react-hooks/exhaustive-deps

  const usersQuery = useUsers(filters)
  const roles = useRoles()
  const teams = useTeams()

  const hasFilters = Boolean(filters.search || filters.roleId || filters.teamId || filters.status)
  const { users = [], pagination } = usersQuery.data ?? {}
  const updating = usersQuery.isFetching && !usersQuery.isPending

  function clearFilters() {
    setSearchText('')
    update({ q: '', role: '', team: '', status: '' })
  }

  return (
    <>
      <Card className="gap-4 px-0 pt-5 pb-3">
        {/* Toolbar */}
        <div className="flex flex-wrap items-center gap-2.5 px-5">
          <SearchField
            label="Search users"
            placeholder="Search name, email or phone"
            value={searchText}
            onChange={(event) => setSearchText(event.target.value)}
            className="max-w-80 basis-60"
          />
          <Select
            variant="filter"
            aria-label="Filter by role"
            value={filters.roleId}
            onChange={(event) => update({ role: event.target.value })}
            wrapperClassName="grow basis-40 sm:grow-0"
          >
            <option value="">All roles</option>
            {roles.data?.map((role) => (
              <option key={role.id} value={role.id}>
                {role.name}
              </option>
            ))}
          </Select>
          <Select
            variant="filter"
            aria-label="Filter by team"
            value={filters.teamId}
            onChange={(event) => update({ team: event.target.value })}
            wrapperClassName="grow basis-40 sm:grow-0"
          >
            <option value="">All teams</option>
            {teams.data?.map((team) => (
              <option key={team.id} value={team.id}>
                {team.name} · {team.region?.name}
              </option>
            ))}
          </Select>
          <Select
            variant="filter"
            aria-label="Filter by status"
            value={filters.status}
            onChange={(event) => update({ status: event.target.value })}
            wrapperClassName="grow basis-36 sm:grow-0"
          >
            <option value="">All statuses</option>
            <option value="active">Active</option>
            <option value="deactivated">Deactivated</option>
          </Select>
          {hasFilters && (
            <Button variant="ghost" size="sm" onClick={clearFilters}>
              Clear filters
            </Button>
          )}

          <div className="ml-auto flex items-center gap-3">
            {updating && <Spinner size={18} className="text-accent" />}
            {can(P.USER_MANAGE) && (
              <Button onClick={() => setAddOpen(true)} className="gap-2">
                <PlusIcon size={18} />
                Add user
              </Button>
            )}
          </div>
        </div>

        {/* Table */}
        {usersQuery.isError ? (
          <EmptyState
            icon={AlertIcon}
            tone="rose"
            title="Couldn't load users"
            description={usersQuery.error.message}
            action={
              <Button variant="secondary" onClick={() => usersQuery.refetch()}>
                Try again
              </Button>
            }
          />
        ) : (
          <div className="overflow-x-auto px-2 scrollbar-thin">
            <div
              role="table"
              aria-label="Users"
              aria-busy={usersQuery.isFetching}
              className={cn('min-w-235 transition-opacity', updating && 'opacity-60')}
            >
              <div
                role="row"
                className={cn(
                  ROW_GRID,
                  'rounded-xl bg-page py-2.75 text-[11.5px] font-bold tracking-[0.08em] text-muted uppercase',
                )}
              >
                {COLUMNS.map((column, index) => (
                  <span key={index} role="columnheader">
                    {column}
                  </span>
                ))}
              </div>

              {usersQuery.isPending ? (
                <TableSkeleton />
              ) : users.length === 0 ? (
                <EmptyState
                  icon={SearchIcon}
                  title={hasFilters ? 'No users match these filters' : 'No users yet'}
                  description={
                    hasFilters ? 'Try a different search or clear the filters.' : 'Add the first person to your team.'
                  }
                  action={
                    hasFilters && (
                      <Button variant="secondary" onClick={clearFilters}>
                        Clear filters
                      </Button>
                    )
                  }
                />
              ) : (
                users.map((user) => (
                  <UserRow
                    key={user.id}
                    user={user}
                    isSelf={user.id === me.id}
                    onOpen={() => update({ user: user.id, page: filters.page > 1 ? String(filters.page) : '' })}
                  />
                ))
              )}
            </div>
          </div>
        )}

        {pagination && pagination.total > 0 && (
          <div className="border-t border-line-soft px-5 pt-3">
            <Pagination
              {...pagination}
              itemLabel={pagination.total === 1 ? 'user' : 'users'}
              onPageChange={(page) => update({ page: page > 1 ? String(page) : '' })}
            />
          </div>
        )}
      </Card>

      {pagination && (
        <p className="text-xs text-muted">
          {plural(pagination.total, hasFilters ? 'matching user' : 'user')}. Only people inside your own scope are
          listed.
        </p>
      )}

      {addOpen && <AddUserDialog onClose={() => setAddOpen(false)} />}
      {openUserId && (
        <UserDrawer
          key={openUserId}
          userId={openUserId}
          onClose={() => update({ user: '', page: filters.page > 1 ? String(filters.page) : '' })}
        />
      )}
    </>
  )
}
