import { useMemo, useState } from 'react'
import { Link } from 'react-router'
import { useLiveSessions } from '../../../api/activity'
import { useAuth } from '../../../auth/useAuth'
import { AlertIcon, InboxIcon, LogoutIcon } from '../../../components/icons'
import { SearchField } from '../../../components/SearchField'
import { Avatar } from '../../../components/ui/Avatar'
import { Button } from '../../../components/ui/Button'
import { Card } from '../../../components/ui/Card'
import { EmptyState } from '../../../components/ui/EmptyState'
import { Pill } from '../../../components/ui/Pill'
import { Skeleton } from '../../../components/ui/Skeleton'
import { Switch } from '../../../components/ui/Switch'
import { cn } from '../../../lib/cn'
import { formatDateTime, formatRelativeTime, plural } from '../../../lib/format'
import { METHOD_LABEL } from './activityFormat'
import { useSignOutFlow } from './useSignOutFlow'

/** One signed-in device: what it is, where from, how it signed in and when it was last used. */
export function DeviceRow({ session, onSignOut, busy }) {
  return (
    <li className="flex flex-wrap items-center gap-x-4 gap-y-2 py-2.5">
      <span className="flex min-w-0 flex-1 basis-56 items-center gap-2.5">
        <span
          aria-hidden="true"
          className={cn('size-2 flex-none rounded-full', session.online ? 'bg-mint-ink' : 'bg-line')}
          title={session.online ? 'Online now' : 'Not active lately'}
        />
        <span className="flex min-w-0 flex-col">
          <span className="truncate text-[0.8125rem] font-semibold" title={session.userAgent ?? undefined}>
            {session.device || 'Unknown device'}
          </span>
          <span className="truncate font-mono text-[0.71875rem] text-muted">{session.ip ?? 'No IP'}</span>
        </span>
      </span>
      <span className="flex flex-wrap items-center gap-1.5">
        <Pill tone={session.method === 'email_code' ? 'sky' : 'neutral'} size="sm" className="px-2 py-0.5">
          {METHOD_LABEL[session.method] ?? 'Password'}
        </Pill>
        {session.persistent && (
          <Pill tone="lavender" size="sm" className="px-2 py-0.5">
            Kept signed in
          </Pill>
        )}
      </span>
      <span className="flex basis-40 flex-col text-[0.75rem]">
        <span className={session.online ? 'font-semibold text-mint-ink' : 'text-ink-2'} title={formatDateTime(session.lastUsedAt)}>
          {session.online ? 'Online now' : `Active ${formatRelativeTime(session.lastUsedAt)}`}
        </span>
        <span className="text-muted" title={formatDateTime(session.signedInAt)}>
          Signed in {formatRelativeTime(session.signedInAt)}
        </span>
      </span>
      {onSignOut && (
        <Button variant="ghost" size="sm" onClick={onSignOut} disabled={busy} className="text-rose-ink hover:bg-rose">
          <LogoutIcon size={15} />
          Sign out
        </Button>
      )}
    </li>
  )
}

/** Every device signed in right now, grouped by person. */
export function SessionsView() {
  const { user: me } = useAuth()
  const query = useLiveSessions()
  const flow = useSignOutFlow()
  const [search, setSearch] = useState('')
  const [onlineOnly, setOnlineOnly] = useState(false)

  const people = useMemo(() => {
    const needle = search.trim().toLowerCase()
    const groups = new Map()
    for (const session of query.data?.sessions ?? []) {
      if (onlineOnly && !session.online) continue
      if (
        needle &&
        ![session.user.name, session.user.email, session.ip, session.device, session.user.role].some((text) =>
          text?.toLowerCase().includes(needle),
        )
      ) {
        continue
      }
      const group = groups.get(session.user.id) ?? { user: session.user, sessions: [] }
      group.sessions.push(session)
      groups.set(session.user.id, group)
    }
    return [...groups.values()]
  }, [query.data, search, onlineOnly])

  if (query.isPending) return <Skeleton className="h-96 rounded-section" />
  if (query.isError) {
    return (
      <EmptyState
        icon={AlertIcon}
        tone="rose"
        title="Couldn’t load the devices"
        description={query.error.message}
        action={
          <Button variant="secondary" onClick={() => query.refetch()}>
            Try again
          </Button>
        }
      />
    )
  }

  const { sessions, onlineNow, canManage, onlineWindowMinutes } = query.data
  const byCode = sessions.filter((session) => session.method === 'email_code').length

  return (
    <div className="flex flex-col gap-4 lg:min-h-0 lg:flex-1">
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        {[
          ['Devices signed in', sessions.length],
          ['People signed in', new Set(sessions.map((session) => session.user.id)).size],
          [`Online now (${onlineWindowMinutes} min)`, onlineNow],
          ['Signed in with a code', byCode],
        ].map(([label, value]) => (
          <div key={label} className="flex flex-col gap-1.5 rounded-section border border-line bg-surface px-4 py-3.5 shadow-xs">
            <span className="text-[0.75rem] font-semibold text-muted">{label}</span>
            <span className="text-[1.5rem] leading-none font-bold tabular-nums">{value.toLocaleString('en-IN')}</span>
          </div>
        ))}
      </div>

      <Card className="gap-0 overflow-hidden px-0 py-0 lg:min-h-0 lg:flex-1">
        <div className="flex flex-wrap items-center gap-3 border-b border-line-soft px-5 py-3.5">
          <SearchField
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder="Search name, email, IP or device"
            label="Search devices"
            className="w-full sm:w-80"
          />
          <label className="flex items-center gap-2 text-[0.8125rem] text-ink-2">
            <Switch checked={onlineOnly} onChange={setOnlineOnly} label="Online now only" />
            Online now only
          </label>
          <span className="ml-auto text-[0.75rem] text-muted">Updates every minute</span>
        </div>
        {people.length === 0 ? (
          <EmptyState icon={InboxIcon} title="No devices" description="Nobody matches, or nobody is signed in." />
        ) : (
          <ul className="divide-y divide-line-soft scrollbar-thin lg:min-h-0 lg:flex-1 lg:overflow-y-auto">
            {people.map(({ user, sessions: devices }) => {
              const isMe = user.id === me.id
              const mayManage = canManage && !isMe
              return (
                <li key={user.id} className="flex flex-col gap-1 px-5 py-3.5">
                  <div className="flex flex-wrap items-center gap-3">
                    <Avatar name={user.name} userId={user.id} size="md" />
                    <span className="flex min-w-0 flex-1 flex-col">
                      <span className="flex flex-wrap items-center gap-2">
                        <Link
                          to={`/admin/activity?user=${user.id}`}
                          className="truncate text-[0.875rem] font-semibold hover:text-accent-ink hover:underline"
                        >
                          {user.name}
                        </Link>
                        {isMe && (
                          <Pill tone="neutral" size="sm" className="px-2 py-0">
                            You
                          </Pill>
                        )}
                      </span>
                      <span className="truncate text-[0.75rem] text-muted">
                        {[user.role, user.email].filter(Boolean).join(' · ')}
                      </span>
                    </span>
                    <span className="text-[0.75rem] text-muted">{plural(devices.length, 'device')}</span>
                    {mayManage && devices.length > 1 && (
                      <Button
                        variant="secondary"
                        size="sm"
                        onClick={() => flow.everywhere(user.id, user.name, devices.length)}
                        disabled={flow.pending}
                      >
                        Sign out everywhere
                      </Button>
                    )}
                  </div>
                  <ul className="divide-y divide-line-soft pl-12">
                    {devices.map((session) => (
                      <DeviceRow
                        key={session.id}
                        session={session}
                        busy={flow.pending}
                        onSignOut={mayManage ? () => flow.device(session, user.name) : null}
                      />
                    ))}
                  </ul>
                </li>
              )
            })}
          </ul>
        )}
      </Card>
    </div>
  )
}
