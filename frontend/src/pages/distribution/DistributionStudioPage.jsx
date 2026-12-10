import { useQueryClient } from '@tanstack/react-query'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Link, useSearchParams } from 'react-router'
import { useDistributionOverview, useUpdateDistributionSettings } from '../../api/distribution'
import { queryKeys } from '../../api/keys'
import { AlertIcon, ChevronLeftIcon, ClockIcon, InboxIcon, UserPlusIcon } from '../../components/icons'
import { useToast } from '../../components/toast/useToast'
import { Button } from '../../components/ui/Button'
import { Card } from '../../components/ui/Card'
import { ConfirmDialog } from '../../components/ui/ConfirmDialog'
import { EmptyState } from '../../components/ui/EmptyState'
import { Skeleton } from '../../components/ui/Skeleton'
import { Switch } from '../../components/ui/Switch'
import { cn } from '../../lib/cn'
import { formatRelativeTime } from '../../lib/format'
import { focusRing } from '../../lib/styles'
import { useEventStream } from '../../lib/useEventStream'
import { LeadViewTabs } from '../leads/LeadViewTabs'
import { useLeadLookups } from '../leads/leadFormat'
import { ActivityLog } from './ActivityLog'
import {
  formatClock,
  formatDay,
  formatShift,
  formatWait,
  QUEUE_REASONS,
  sourceStyle,
  STATUS_INFO,
} from './distributionFormat'
import { EnableDistributionDialog } from './EnableDistributionDialog'
import { LiveFlow } from './LiveFlow'
import { RulesPanel } from './RulesPanel'
import { Stat, StatusOrb } from './StudioParts'
import { TeamsPanel } from './TeamsPanel'

const TABS = [
  { key: 'live', label: 'Live' },
  { key: 'teams', label: 'Teams' },
  { key: 'rules', label: 'Rules' },
  { key: 'activity', label: 'Activity log' },
]
const FEED_SIZE = 40
const REFRESH_AFTER_EVENT_MS = 1200

function statusDetail(overview) {
  const { settings, status, nextShiftAt } = overview
  if (status === 'off') {
    return settings.startFrom
      ? `Switched off. Last start date was ${formatDay(settings.startFrom)}.`
      : 'Switch on to share new leads with your teams automatically.'
  }
  const since = `Sharing leads from ${formatDay(settings.startFrom)}`
  const by = settings.enabledAt
    ? ` · switched on ${formatRelativeTime(settings.enabledAt)}${settings.enabledBy ? ` by ${settings.enabledBy.name}` : ''}`
    : ''
  if (status === 'outside_hours') {
    return `${since} · resumes ${nextShiftAt ? formatShift(nextShiftAt) : 'at the next shift'}`
  }
  return since + by
}

function StatusBar({ overview, onToggle, busy }) {
  const info = STATUS_INFO[overview.status] ?? STATUS_INFO.off
  const today = overview.today
  return (
    <Card
      className={cn(
        'relative gap-5 overflow-hidden px-5 py-5 lg:flex-row lg:items-center lg:gap-8',
        overview.status === 'live' && 'border-mint',
      )}
    >
      {overview.status === 'live' && (
        <span
          aria-hidden="true"
          className="pointer-events-none absolute -top-24 -left-24 size-64 rounded-full bg-mint/70 blur-3xl"
        />
      )}
      <div className="relative flex min-w-0 items-center gap-4 lg:w-[22rem] lg:flex-none">
        <span
          className={cn(
            'flex size-12 flex-none items-center justify-center rounded-2xl',
            overview.status === 'live' ? 'bg-mint' : overview.status === 'outside_hours' ? 'bg-sun' : 'bg-neutral',
          )}
        >
          <StatusOrb status={overview.status} size="lg" />
        </span>
        <div className="flex min-w-0 flex-col gap-0.5">
          <span className="text-[1.0625rem] font-bold">{info.long}</span>
          <span className="text-[0.8125rem] leading-snug text-muted">{statusDetail(overview)}</span>
        </div>
      </div>

      <div className="relative grid flex-1 grid-cols-2 gap-x-6 gap-y-4 sm:grid-cols-4">
        <Stat label="Received today" value={today.received} />
        <Stat label="Auto-assigned" value={today.assigned} hint="today" />
        <Stat
          label="Waiting"
          value={today.waiting}
          hint={`since ${formatDay(today.waitingSince)}`}
        />
        <Stat
          label="Avg time to assign"
          value={today.avgAssignMs ?? '—'}
          format={formatWait}
          hint="today"
        />
      </div>

      <label className="relative flex items-center gap-3 rounded-control border border-line bg-surface px-4 py-3 shadow-xs lg:flex-none">
        <span className="flex flex-col">
          <span className="text-[0.84375rem] font-bold">Lead distribution</span>
          <span className="text-xs text-muted">{overview.settings.enabled ? 'On' : 'Off'}</span>
        </span>
        <Switch
          size="lg"
          checked={overview.settings.enabled}
          disabled={busy}
          onChange={onToggle}
          label="Lead distribution"
        />
      </label>
    </Card>
  )
}

/** Recent decisions from the server, as feed items. */
function fromRecent(event) {
  if (event.outcome === 'assigned') {
    return {
      key: `recent-${event.id}`,
      kind: 'assigned',
      lead: { label: event.lead?.label ?? 'Lead', source: event.source, brand: event.brand },
      assignee: event.assignee,
      team: event.team,
      waitedMs: event.waitedMs,
      at: event.at,
    }
  }
  return {
    key: `recent-${event.id}`,
    kind: 'queued',
    count: 1,
    brand: event.brand,
    reason: event.reason,
    lead: { label: event.lead?.label ?? 'Lead', source: event.source, brand: event.brand },
    at: event.at,
  }
}

function fromLive(event) {
  const at = event.at ?? new Date().toISOString()
  switch (event.type) {
    case 'lead_received':
      return { key: `in-${event.lead.id}-${at}`, kind: 'received', lead: event.lead, reEnquiry: event.reEnquiry, at }
    case 'lead_assigned':
      return {
        key: `as-${event.lead.id}-${at}`,
        kind: 'assigned',
        lead: event.lead,
        assignee: event.assignee,
        team: event.team,
        waitedMs: event.waitedMs,
        at,
      }
    case 'lead_queued':
      return {
        key: `q-${event.brand}-${event.reason}-${at}`,
        kind: 'queued',
        count: event.count,
        brand: event.brand,
        reason: event.reason,
        lead: event.leads?.[0],
        at,
      }
    case 'burst':
      return { key: `b-${at}`, kind: 'burst', count: event.count, at }
    default:
      return null
  }
}

function FeedItem({ item, lookups }) {
  const dot = sourceStyle(item.lead?.source).dot
  let body
  if (item.kind === 'received') {
    body = (
      <>
        <span className="font-semibold">{item.lead.label}</span>{' '}
        <span className="text-muted">
          {item.reEnquiry ? 'enquired again' : 'arrived'} from {lookups.source(item.lead.source).label} ·{' '}
          {lookups.brand(item.lead.brand)}
        </span>
      </>
    )
  } else if (item.kind === 'assigned') {
    body = (
      <>
        <span className="font-semibold">{item.lead.label}</span> <span className="text-muted">→</span>{' '}
        <span className="font-semibold text-accent">{item.assignee?.name ?? 'someone'}</span>
        <span className="text-muted">
          {item.team ? ` · ${item.team.name}` : ''}
          {item.waitedMs !== null && item.waitedMs !== undefined ? ` · waited ${formatWait(item.waitedMs)}` : ''}
        </span>
      </>
    )
  } else if (item.kind === 'queued') {
    body = (
      <>
        <span className="font-semibold">
          {item.count > 1 ? `${item.count} ${lookups.brand(item.brand)} leads` : (item.lead?.label ?? 'A lead')}
        </span>{' '}
        <span className="text-muted">waiting · {QUEUE_REASONS[item.reason]?.label ?? item.reason}</span>
      </>
    )
  } else {
    body = <span className="font-semibold">+{item.count} more leads shared out</span>
  }
  return (
    <li className="flex items-start gap-3 px-1 py-2.5 motion-safe:animate-rise">
      <span
        className={cn(
          'mt-1.5 size-2 flex-none rounded-full',
          item.kind === 'queued' ? 'bg-sun-ink' : item.kind === 'burst' ? 'bg-accent' : dot,
        )}
      />
      <p className="min-w-0 flex-1 text-[0.8125rem] leading-snug">{body}</p>
      <span className="flex-none pt-0.5 text-[0.71875rem] text-muted tabular-nums">{formatClock(item.at)}</span>
    </li>
  )
}

function LiveFeed({ items, connected, lookups }) {
  return (
    <Card className="gap-3 px-5 py-5">
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-[1rem] font-bold">Live feed</h2>
        <span className={cn('flex items-center gap-2 text-xs font-semibold', connected ? 'text-mint-ink' : 'text-muted')}>
          <StatusOrb status={connected ? 'live' : 'off'} />
          {connected ? 'Connected' : 'Reconnecting…'}
        </span>
      </div>
      {items.length === 0 ? (
        <EmptyState
          icon={InboxIcon}
          title="Waiting for the next lead"
          description="New leads, assignments and leads that have to wait appear here as they happen."
          className="py-8"
        />
      ) : (
        <ul className="-mr-2 flex max-h-96 flex-col divide-y divide-line-soft overflow-y-auto pr-2 scrollbar-thin">
          {items.map((item) => (
            <FeedItem key={item.key} item={item} lookups={lookups} />
          ))}
        </ul>
      )}
    </Card>
  )
}

function StudioSkeleton() {
  return (
    <div className="flex flex-col gap-5" aria-hidden="true">
      <Skeleton className="h-28 w-full rounded-section" />
      <Skeleton className="h-12 w-96 rounded-control" />
      <Skeleton className="h-[28rem] w-full rounded-section" />
    </div>
  )
}

/**
 * Distribution Studio (Super Admin): switch automatic lead distribution on or off, watch leads
 * being shared out live, and tune teams and rules.
 */
export function DistributionStudioPage() {
  const [params, setParams] = useSearchParams()
  const tab = TABS.some((item) => item.key === params.get('tab')) ? params.get('tab') : 'live'
  const overview = useDistributionOverview()
  const lookups = useLeadLookups()
  const update = useUpdateDistributionSettings()
  const toast = useToast()
  const queryClient = useQueryClient()
  const flowRef = useRef(null)
  const [dialog, setDialog] = useState(null) // 'enable' | 'disable'
  const [feed, setFeed] = useState([])
  const [connected, setConnected] = useState(false)
  const refreshTimer = useRef(null)

  const refreshSoon = useCallback(() => {
    clearTimeout(refreshTimer.current)
    refreshTimer.current = setTimeout(
      () => queryClient.invalidateQueries({ queryKey: queryKeys.distributionOverview }),
      REFRESH_AFTER_EVENT_MS,
    )
  }, [queryClient])
  useEffect(() => () => clearTimeout(refreshTimer.current), [])

  const onEvent = useCallback(
    (event, { reconnected }) => {
      if (event.type === 'ready') {
        setConnected(true)
        if (reconnected) queryClient.invalidateQueries({ queryKey: queryKeys.distribution })
        return
      }
      if (event.type === 'settings_changed') {
        queryClient.invalidateQueries({ queryKey: queryKeys.distributionOverview })
        return
      }
      flowRef.current?.push(event)
      const item = fromLive(event)
      if (item) setFeed((current) => [item, ...current].slice(0, FEED_SIZE))
      refreshSoon()
    },
    [queryClient, refreshSoon],
  )
  useEventStream('/distribution/stream', onEvent)

  // The stream is down while offline; show it.
  useEffect(() => {
    const offline = () => setConnected(false)
    window.addEventListener('offline', offline)
    return () => window.removeEventListener('offline', offline)
  }, [])

  const feedItems = useMemo(() => {
    const recent = (overview.data?.recent ?? []).map(fromRecent)
    const liveKeys = new Set(feed.map((item) => item.key))
    // Live items first; recent history fills the rest (older than anything live).
    const oldestLive = feed.length > 0 ? new Date(feed.at(-1).at).getTime() : Infinity
    return [...feed, ...recent.filter((item) => !liveKeys.has(item.key) && new Date(item.at).getTime() < oldestLive)].slice(
      0,
      FEED_SIZE,
    )
  }, [feed, overview.data?.recent])

  function toggle(next) {
    setDialog(next ? 'enable' : 'disable')
  }

  async function turnOff() {
    try {
      await update.mutateAsync({ enabled: false })
      toast.success('Lead distribution is off', 'New leads wait in the queue for manual assignment.')
      setDialog(null)
    } catch (error) {
      toast.error('Couldn’t switch off', error.message)
    }
  }

  const data = overview.data

  return (
    <div className="flex flex-col gap-5">
      <title>VFI CRM · Lead distribution</title>
      <header className="flex flex-wrap items-end justify-between gap-4">
        <div className="flex flex-col gap-1.5">
          <Link
            to="/leads"
            className={cn('flex w-fit items-center gap-1 text-[0.8125rem] font-semibold text-muted hover:text-ink', focusRing)}
          >
            <ChevronLeftIcon size={16} /> Leads
          </Link>
          <h1 className="text-3xl font-bold tracking-tight">Lead distribution</h1>
          <p className="text-[0.84375rem] text-muted">
            Share new leads with your brand teams automatically, and watch it happen live.
          </p>
        </div>
        <Link
          to="/admin/teams"
          className={cn('flex items-center gap-1.5 text-[0.84375rem] font-semibold text-accent hover:underline', focusRing)}
        >
          <UserPlusIcon size={16} /> Manage team members
        </Link>
      </header>

      {overview.isPending ? (
        <StudioSkeleton />
      ) : overview.isError ? (
        <Card>
          <EmptyState
            icon={AlertIcon}
            tone="rose"
            title="Couldn’t load distribution"
            description={overview.error.message}
            action={<Button variant="secondary" onClick={() => overview.refetch()}>Try again</Button>}
          />
        </Card>
      ) : (
        <>
          <StatusBar overview={data} onToggle={toggle} busy={update.isPending} />

          {data.status === 'outside_hours' && (
            <p className="-mt-1 flex items-center gap-2 px-1 text-[0.8125rem] text-sun-ink">
              <ClockIcon size={15} />
              Outside office hours. New leads wait and go out {data.nextShiftAt ? formatShift(data.nextShiftAt) : 'at the next shift'}.
            </p>
          )}

          <LeadViewTabs
            label="Distribution sections"
            views={TABS}
            value={tab}
            onChange={(key) => setParams(key === 'live' ? {} : { tab: key }, { replace: true })}
          />

          {tab === 'live' && (
            <div className="flex flex-col gap-5">
              <Card className="overflow-visible px-5 py-6 lg:px-7">
                <LiveFlow overview={data} ref={flowRef} />
              </Card>
              <LiveFeed items={feedItems} connected={connected} lookups={lookups} />
            </div>
          )}
          {tab === 'teams' && <TeamsPanel overview={data} brandLabel={lookups.brand} />}
          {tab === 'rules' && <RulesPanel key={data.settings.updatedAt ?? 'new'} settings={data.settings} />}
          {tab === 'activity' && <ActivityLog overview={data} lookups={lookups} />}
        </>
      )}

      {dialog === 'enable' && (
        <EnableDistributionDialog currentStartFrom={data?.settings.startFrom} onClose={() => setDialog(null)} />
      )}
      <ConfirmDialog
        open={dialog === 'disable'}
        onClose={() => setDialog(null)}
        onConfirm={turnOff}
        busy={update.isPending}
        title="Switch off lead distribution?"
        confirmLabel="Switch off"
        tone="danger"
      >
        New leads will wait in the queue until someone assigns them by hand. Leads already given to people stay
        with them.
      </ConfirmDialog>
    </div>
  )
}
