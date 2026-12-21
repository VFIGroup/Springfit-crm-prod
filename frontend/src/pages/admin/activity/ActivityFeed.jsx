import { useState } from 'react'
import { Link } from 'react-router'
import { AlertIcon, ChevronDownIcon, ExternalLinkIcon, InboxIcon } from '../../../components/icons'
import { Avatar } from '../../../components/ui/Avatar'
import { Button } from '../../../components/ui/Button'
import { EmptyState } from '../../../components/ui/EmptyState'
import { Pill } from '../../../components/ui/Pill'
import { Skeleton } from '../../../components/ui/Skeleton'
import { TONE_CLASSES } from '../../../constants/tones'
import { cn } from '../../../lib/cn'
import { formatDateTime, formatTime } from '../../../lib/format'
import {
  CATEGORY_ICON,
  badgeTone,
  changeRows,
  groupByDay,
  humanizeKey,
  targetLink,
  targetNoun,
} from './activityFormat'

const SOURCE_LABEL = { audit: 'Audit log', lead: 'Lead timeline', service: 'Service timeline', visit: 'Field visit' }

function TargetChip({ target }) {
  if (!target) return null
  const link = targetLink(target)
  const text = target.label ?? (target.id ? 'Removed' : '')
  const content = (
    <>
      <span className="text-muted">{targetNoun(target.type)}</span>
      {text && <span className="truncate font-semibold text-ink-2">{text}</span>}
    </>
  )
  const base =
    'inline-flex max-w-full min-w-0 items-center gap-1.5 rounded-lg border border-line-soft bg-page px-2 py-0.5 text-[0.75rem]'
  return link ? (
    <Link to={link} onClick={(event) => event.stopPropagation()} className={cn(base, 'hover:border-accent hover:text-accent-ink')}>
      {content}
    </Link>
  ) : (
    <span className={base}>{content}</span>
  )
}

function Details({ entry }) {
  const rows = changeRows(entry.changes)
  return (
    <div className="grid gap-3 rounded-xl border border-line-soft bg-page/70 px-4 py-3 text-[0.78125rem] sm:grid-cols-2">
      <dl className="grid grid-cols-[7rem_minmax(0,1fr)] gap-x-3 gap-y-1.5">
        <dt className="text-muted">When</dt>
        <dd className="tabular-nums">{formatDateTime(entry.at)}</dd>
        <dt className="text-muted">Person</dt>
        <dd>
          {entry.actor ? (
            <>
              {entry.actor.name}
              {entry.actor.email && <span className="text-muted"> · {entry.actor.email}</span>}
            </>
          ) : entry.source === 'audit' ? (
            'Not signed in'
          ) : (
            'The system'
          )}
        </dd>
        {entry.actor?.role && (
          <>
            <dt className="text-muted">Role</dt>
            <dd>{entry.actor.role}</dd>
          </>
        )}
        <dt className="text-muted">From</dt>
        <dd>{SOURCE_LABEL[entry.source]}</dd>
        <dt className="text-muted">Action</dt>
        <dd className="font-mono text-[0.71875rem] text-ink-3">{entry.action}</dd>
        {entry.ip && (
          <>
            <dt className="text-muted">IP address</dt>
            <dd className="font-mono text-[0.71875rem]">{entry.ip}</dd>
          </>
        )}
        {entry.device && (
          <>
            <dt className="text-muted">Device</dt>
            <dd title={entry.userAgent ?? undefined}>{entry.device}</dd>
          </>
        )}
        {entry.customer?.id && (
          <>
            <dt className="text-muted">Customer</dt>
            <dd>
              <Link to={`/customers/${entry.customer.id}`} className="font-semibold text-accent-ink hover:underline">
                {entry.customer.name ?? 'Open'}
              </Link>
            </dd>
          </>
        )}
        {entry.location && (
          <>
            <dt className="text-muted">Location</dt>
            <dd>
              <a
                href={`https://www.google.com/maps?q=${entry.location.lat},${entry.location.lng}`}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1 font-semibold text-accent-ink hover:underline"
              >
                Open in Maps <ExternalLinkIcon size={13} />
              </a>
            </dd>
          </>
        )}
      </dl>
      {rows.length > 0 && (
        <div className="flex min-w-0 flex-col gap-1.5">
          <span className="text-[0.6875rem] font-bold tracking-wide text-muted uppercase">What changed</span>
          <ul className="flex flex-col gap-1">
            {rows.map((row) => (
              <li key={row.field} className="flex min-w-0 flex-wrap gap-x-2">
                <span className="text-muted">{humanizeKey(row.field)}</span>
                {'value' in row ? (
                  <span className="min-w-0 break-words">{row.value}</span>
                ) : (
                  <span className="min-w-0 break-words">
                    <span className="text-ink-3 line-through decoration-line">{row.from}</span>
                    <span aria-hidden="true" className="px-1 text-muted">
                      →
                    </span>
                    <span className="font-semibold">{row.to}</span>
                  </span>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  )
}

function EntryRow({ entry, open, onToggle, onPickPerson }) {
  const Icon = CATEGORY_ICON[entry.category] ?? InboxIcon
  const tone = badgeTone(entry)
  return (
    <li className={cn('flex flex-col gap-2 px-4 py-3 transition-colors sm:px-5', open ? 'bg-page/60' : 'hover:bg-page/40')}>
      <div className="flex items-start gap-3">
        <span className="w-15 flex-none pt-1.5 text-right text-[0.75rem] text-muted tabular-nums" title={formatDateTime(entry.at)}>
          {formatTime(entry.at)}
        </span>
        <span className={cn('mt-0.5 flex size-8 flex-none items-center justify-center rounded-full', TONE_CLASSES[tone])}>
          <Icon size={15} />
        </span>
        <button
          type="button"
          onClick={onToggle}
          aria-expanded={open}
          className="flex min-w-0 flex-1 cursor-pointer flex-col gap-1 rounded-md text-left"
        >
          <span className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
            <span className="text-[0.84375rem] font-semibold text-ink">{entry.label}</span>
            {entry.tone === 'rose' && (
              <Pill tone="rose" size="sm" className="px-1.5 py-0">
                Check
              </Pill>
            )}
          </span>
          {entry.detail && <span className="text-[0.78125rem] leading-snug break-words text-ink-3">{entry.detail}</span>}
          <span className="flex min-w-0 flex-wrap items-center gap-1.5">
            {/* Their own account (signing in, changing their password) needs no second mention. */}
            {!(entry.target?.type === 'user' && entry.target.id === entry.actor?.id) && <TargetChip target={entry.target} />}
            {(entry.device || entry.ip) && (
              <span className="text-[0.71875rem] text-muted">{[entry.device, entry.ip].filter(Boolean).join(' · ')}</span>
            )}
          </span>
        </button>
        <span className="hidden flex-none items-center gap-2 sm:flex">
          {entry.actor ? (
            <button
              type="button"
              onClick={() => onPickPerson(entry.actor.id)}
              title={`Show only ${entry.actor.name}`}
              className="flex max-w-48 cursor-pointer items-center gap-2 rounded-full py-0.5 pr-2.5 pl-0.5 text-[0.78125rem] font-semibold text-ink-2 hover:bg-accent-tint hover:text-accent-ink"
            >
              <Avatar name={entry.actor.name} userId={entry.actor.id} size="sm" className="size-7 text-[0.625rem]" />
              <span className="truncate">{entry.actor.name}</span>
            </button>
          ) : (
            <span className="text-[0.75rem] text-muted">{entry.source === 'audit' ? 'Not signed in' : 'System'}</span>
          )}
        </span>
        <ChevronDownIcon
          size={16}
          aria-hidden="true"
          className={cn('mt-1.5 flex-none text-muted transition-transform', open && 'rotate-180')}
        />
      </div>
      {entry.actor && (
        <button
          type="button"
          onClick={() => onPickPerson(entry.actor.id)}
          className="ml-[6.5rem] flex w-fit items-center gap-1.5 text-[0.75rem] font-semibold text-ink-3 sm:hidden"
        >
          <Avatar name={entry.actor.name} userId={entry.actor.id} size="sm" className="size-5.5 text-[0.5625rem]" />
          {entry.actor.name}
        </button>
      )}
      {open && (
        <div className="sm:ml-[6.5rem]">
          <Details entry={entry} />
        </div>
      )}
    </li>
  )
}

/** The feed, grouped by day. */
export function ActivityFeed({ query, onPickPerson, hasFilters, onClear }) {
  const [openId, setOpenId] = useState(null)
  const entries = query.data?.pages.flatMap((page) => page.entries) ?? []
  const total = query.data?.pages[0]?.total ?? 0

  if (query.isPending) {
    return (
      <div className="flex flex-col gap-2 p-5">
        {Array.from({ length: 8 }, (_, index) => (
          <Skeleton key={index} className="h-14 w-full rounded-xl" />
        ))}
      </div>
    )
  }
  if (query.isError) {
    return (
      <EmptyState
        icon={AlertIcon}
        tone="rose"
        title="Couldn’t load the activity"
        description={query.error.message}
        action={
          <Button variant="secondary" onClick={() => query.refetch()}>
            Try again
          </Button>
        }
      />
    )
  }
  if (entries.length === 0) {
    return (
      <EmptyState
        icon={InboxIcon}
        title="No activity here"
        description={
          hasFilters ? 'Nothing matches these filters. Try a longer period or fewer filters.' : 'Nothing has happened in this period.'
        }
        action={
          hasFilters && (
            <Button variant="secondary" onClick={onClear}>
              Clear filters
            </Button>
          )
        }
      />
    )
  }

  return (
    <div className="flex flex-col lg:min-h-0 lg:flex-1">
      {/* Only this list scrolls on desktop; the count and Load more stay in view below it. */}
      <div className="scrollbar-thin lg:min-h-0 lg:flex-1 lg:overflow-y-auto">
      {groupByDay(entries).map((group) => (
        <section key={group.day} aria-label={group.heading}>
          <h3 className="sticky top-0 z-[1] border-y border-line-soft bg-surface/95 px-5 py-2 text-[0.71875rem] font-bold tracking-wide text-muted uppercase backdrop-blur">
            {group.heading}
            <span className="ml-2 font-semibold normal-case">· {group.entries.length}</span>
          </h3>
          <ol className="divide-y divide-line-soft">
            {group.entries.map((entry) => (
              <EntryRow
                key={entry.id}
                entry={entry}
                open={openId === entry.id}
                onToggle={() => setOpenId((current) => (current === entry.id ? null : entry.id))}
                onPickPerson={onPickPerson}
              />
            ))}
          </ol>
        </section>
      ))}
      </div>
      <div className="flex flex-none flex-wrap items-center justify-between gap-3 border-t border-line-soft px-5 py-3.5 text-[0.78125rem] text-muted">
        <span>
          Showing {entries.length.toLocaleString('en-IN')} of {total.toLocaleString('en-IN')}
        </span>
        {query.hasNextPage && (
          <Button variant="secondary" size="sm" onClick={() => query.fetchNextPage()} loading={query.isFetchingNextPage}>
            Load more
          </Button>
        )}
      </div>
    </div>
  )
}
