import { Link } from 'react-router'
import { usePersonActivity } from '../../../api/activity'
import { CloseIcon, ExternalLinkIcon } from '../../../components/icons'
import { Avatar } from '../../../components/ui/Avatar'
import { Button } from '../../../components/ui/Button'
import { Card, Eyebrow } from '../../../components/ui/Card'
import { Pill } from '../../../components/ui/Pill'
import { Skeleton } from '../../../components/ui/Skeleton'
import { formatDateTime, formatRelativeTime, plural } from '../../../lib/format'
import { METHOD_LABEL } from './activityFormat'
import { DeviceRow } from './SessionsView'
import { useSignOutFlow } from './useSignOutFlow'

function Fact({ label, children }) {
  return (
    <div className="flex min-w-0 flex-col gap-0.5">
      <span className="text-[0.6875rem] font-bold tracking-wide text-muted uppercase">{label}</span>
      <span className="text-[0.8125rem] text-ink-2">{children}</span>
    </div>
  )
}

/** The picked person: account, last sign-in, failed tries and the devices they're signed in on. */
export function PersonPanel({ userId, onClose }) {
  const query = usePersonActivity(userId)
  const flow = useSignOutFlow()

  if (query.isPending) return <Skeleton className="h-44 rounded-section" />
  if (query.isError) {
    return (
      <Card className="flex-row items-center justify-between gap-3 px-5 py-4">
        <span className="text-[0.8125rem] text-rose-ink">Couldn’t load this person: {query.error.message}</span>
        <Button variant="ghost" size="sm" onClick={onClose}>
          Show everyone
        </Button>
      </Card>
    )
  }

  const { user, sessions, lastSignIn, failedSignInsWeek, canManage } = query.data
  return (
    <Card className="gap-4 px-5 py-4.5">
      <div className="flex flex-wrap items-start gap-3">
        <Avatar name={user.name} size="xl" />
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="flex flex-wrap items-center gap-2">
            <h2 className="text-[1.0625rem] font-bold">{user.name}</h2>
            {!user.isActive && (
              <Pill tone="rose" size="sm" className="px-2 py-0">
                Deactivated
              </Pill>
            )}
            {user.mustChangePassword && (
              <Pill tone="sun" size="sm" className="px-2 py-0">
                Temporary password
              </Pill>
            )}
          </span>
          <span className="truncate text-[0.8125rem] text-muted">
            {[user.role, user.team ?? user.region, user.email].filter(Boolean).join(' · ')}
          </span>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Link
            to={`/admin/users?user=${user.id}`}
            className="inline-flex h-9 items-center gap-1.5 rounded-xl px-3 text-[0.8125rem] font-semibold text-ink-2 hover:bg-page"
          >
            Open in Users <ExternalLinkIcon size={14} />
          </Link>
          <Button variant="secondary" size="sm" onClick={onClose} aria-label="Show everyone">
            <CloseIcon size={15} />
            Everyone
          </Button>
        </div>
      </div>

      <div className="grid grid-cols-2 gap-4 rounded-xl bg-page px-4 py-3 md:grid-cols-4">
        <Fact label="Last sign-in">
          {lastSignIn ? (
            <span title={formatDateTime(lastSignIn.at)}>
              {formatRelativeTime(lastSignIn.at)}
              <span className="block text-[0.75rem] text-muted">
                {[METHOD_LABEL[lastSignIn.method], lastSignIn.device, lastSignIn.ip].filter(Boolean).join(' · ')}
              </span>
            </span>
          ) : user.lastLoginAt ? (
            <span title={formatDateTime(user.lastLoginAt)}>{formatRelativeTime(user.lastLoginAt)}</span>
          ) : (
            'Never'
          )}
        </Fact>
        <Fact label="Failed sign-ins (7 days)">
          <span className={failedSignInsWeek ? 'font-semibold text-rose-ink' : undefined}>{failedSignInsWeek}</span>
        </Fact>
        <Fact label="Signed in on">{plural(sessions.length, 'device')}</Fact>
        <Fact label="Account since">{formatDateTime(user.createdAt)}</Fact>
      </div>

      {sessions.length > 0 && (
        <div className="flex flex-col gap-1">
          <div className="flex items-center justify-between gap-3">
            <Eyebrow>Signed-in devices</Eyebrow>
            {canManage && (
              <Button
                variant="ghost"
                size="sm"
                onClick={() => flow.everywhere(user.id, user.name, sessions.length)}
                disabled={flow.pending}
                className="text-rose-ink hover:bg-rose"
              >
                Sign out everywhere
              </Button>
            )}
          </div>
          <ul className="divide-y divide-line-soft">
            {sessions.map((session) => (
              <DeviceRow
                key={session.id}
                session={session}
                busy={flow.pending}
                onSignOut={canManage ? () => flow.device(session, user.name) : null}
              />
            ))}
          </ul>
        </div>
      )}
    </Card>
  )
}
