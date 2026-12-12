import { useQueryClient } from '@tanstack/react-query'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Link, useSearchParams } from 'react-router'
import { useDistributionOverview, useUpdateDistributionSettings } from '../../api/distribution'
import { queryKeys } from '../../api/keys'
import {
  AlertIcon,
  BoltIcon,
  ChevronLeftIcon,
  ClockIcon,
  FlaskIcon,
  InboxIcon,
  LockIcon,
  UsersIcon,
} from '../../components/icons'
import { useToast } from '../../components/toast/useToast'
import { useConfirm } from '../../components/confirm/useConfirm'
import { Button } from '../../components/ui/Button'
import { Card } from '../../components/ui/Card'
import { ConfirmDialog } from '../../components/ui/ConfirmDialog'
import { Dialog } from '../../components/ui/Dialog'
import { EmptyState } from '../../components/ui/EmptyState'
import { Pill } from '../../components/ui/Pill'
import { Skeleton } from '../../components/ui/Skeleton'
import { Switch } from '../../components/ui/Switch'
import { cn } from '../../lib/cn'
import { CLOCK, formatMoment } from '../../lib/format'
import { focusRing } from '../../lib/styles'
import { useEventStream } from '../../lib/useEventStream'
import { LeadViewTabs } from '../leads/LeadViewTabs'
import { useLeadLookups } from '../leads/leadFormat'
import { ActivityLog } from './ActivityLog'
import { brandColor, formatAge, formatShift, formatStart, formatWait, reasonText } from './distributionFormat'
import { LiveFlow } from './LiveFlow'
import { AssignmentRules, ScheduleRules } from './RulesPanel'
import { StartDateDialog } from './StartDateDialog'
import { Kpi, StatusOrb } from './StudioParts'
import { TeamsPanel } from './TeamsPanel'

const TABS = [
  { key: 'live', label: 'Live flow' },
  { key: 'teams', label: 'Teams & agents' },
  { key: 'rules', label: 'Assignment rules' },
  { key: 'schedule', label: 'Start & schedule' },
]
const ACTIVITY_SIZE = 8
const LIVE_MEMORY = 40
const REFRESH_AFTER_EVENT_MS = 1200

const firstName = (name = '') => name.trim().split(/\s+/)[0] || 'someone'

// ---------------------------------------------------------------------------------------------
// Header and banner
// ---------------------------------------------------------------------------------------------

function autoSubtitle({ status, nextShiftAt }) {
  if (status === 'live') return 'On · routing new leads'
  if (status === 'outside_hours') return `On · paused until ${nextShiftAt ? formatShift(nextShiftAt) : 'the next shift'}`
  if (status === 'dry_run') return 'Off · dry run shows who would get leads'
  return 'Off · leads wait for manual assignment'
}

function HeaderControls({ overview, busy, onToggle, onDryRun }) {
  const { settings } = overview
  return (
    <div className="flex flex-wrap items-center gap-3">
      <label
        className={cn(
          'flex items-center gap-3 rounded-control border border-line bg-surface px-4 py-2.5 shadow-xs',
          settings.enabled && 'opacity-60',
        )}
        title={settings.enabled ? 'Dry run is only for while auto-distribution is off' : undefined}
      >
        <span className="flex flex-col">
          <span className="flex items-center gap-1.5 text-[0.84375rem] font-bold">
            <FlaskIcon size={15} className="text-sky-ink" /> Dry run
          </span>
          <span className="text-[0.71875rem] text-muted">Watch routing, assign nothing</span>
        </span>
        <Switch
          checked={settings.dryRun && !settings.enabled}
          disabled={busy || settings.enabled}
          onChange={onDryRun}
          label="Dry run"
        />
      </label>
      <label
        className={cn(
          'flex items-center gap-4 rounded-control border bg-surface px-4 py-2.5 shadow-xs',
          settings.enabled ? 'border-mint' : 'border-line',
        )}
      >
        <span className="flex flex-col">
          <span className="text-[0.875rem] font-bold">Auto-distribution</span>
          <span className="text-[0.71875rem] text-muted">{autoSubtitle(overview)}</span>
        </span>
        <Switch size="lg" checked={settings.enabled} disabled={busy} onChange={onToggle} label="Auto-distribution" />
      </label>
    </div>
  )
}

const BANNER_LOOK = {
  off: { icon: LockIcon, box: 'border-peach-ink/15 bg-peach', tile: 'bg-surface/70 text-peach-ink' },
  dry_run: { icon: FlaskIcon, box: 'border-sky-ink/15 bg-sky', tile: 'bg-surface/70 text-sky-ink' },
  live: { icon: BoltIcon, box: 'border-mint-ink/15 bg-mint', tile: 'bg-surface/70 text-mint-ink' },
  outside_hours: { icon: ClockIcon, box: 'border-sun-ink/15 bg-sun', tile: 'bg-surface/70 text-sun-ink' },
}

function bannerText({ status, settings, nextShiftAt }) {
  const start = settings.startFrom ? <strong className="font-bold">{formatStart(settings.startFrom)}</strong> : null
  const onlineNote = settings.onlineOnly ? ', to people who are online' : ''
  switch (status) {
    case 'live':
      return (
        <>
          <strong className="font-bold">Auto-distribution is on.</strong> Leads received after {start} go to their
          brand team as they arrive{onlineNote}. Older leads stay in Unassigned.
        </>
      )
    case 'outside_hours':
      return (
        <>
          <strong className="font-bold">Outside office hours.</strong> New leads wait and are routed when the next
          shift starts
          {nextShiftAt && (
            <>
              , <strong className="font-bold">{formatShift(nextShiftAt)}</strong>
            </>
          )}
          . Only leads received after {start} are routed.
        </>
      )
    case 'dry_run':
      return (
        <>
          <strong className="font-bold">Dry run.</strong> Each new lead shows who would get it, but nothing is
          assigned: leads still wait in Unassigned. Switch on auto-distribution when the routing looks right.
        </>
      )
    default:
      return (
        <>
          <strong className="font-bold">Distribution is off.</strong> Every incoming lead waits in Unassigned for
          manual assignment.{' '}
          {start ? (
            <>When you switch it on, only leads received after {start} are routed.</>
          ) : (
            <>When you switch it on, you pick a start date, so older leads are never swept in.</>
          )}
        </>
      )
  }
}

function StatusBanner({ overview, onChangeStart }) {
  const look = BANNER_LOOK[overview.status] ?? BANNER_LOOK.off
  const Icon = look.icon
  return (
    <div className={cn('flex flex-wrap items-center gap-4 rounded-card border px-5 py-4 sm:flex-nowrap', look.box)}>
      <span className={cn('flex size-10 flex-none items-center justify-center rounded-xl', look.tile)}>
        <Icon size={19} />
      </span>
      <p className="min-w-0 flex-1 text-[0.875rem] leading-relaxed text-ink-2">{bannerText(overview)}</p>
      <Button variant="secondary" size="sm" className="flex-none" onClick={onChangeStart}>
        {overview.settings.startFrom ? 'Change start date' : 'Set start date'}
      </Button>
    </div>
  )
}

// ---------------------------------------------------------------------------------------------
// KPIs, live activity, team load
// ---------------------------------------------------------------------------------------------

function KpiRow({ overview }) {
  const { today, waiting, agents } = overview
  const share = today.received > 0 ? Math.round((today.assigned / today.received) * 100) : null
  return (
    <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-5">
      <Kpi label="Incoming today" value={today.received} hint="All sources" />
      <Kpi
        label="Auto-assigned"
        value={today.assigned}
        hint={share === null ? 'Today' : `${share}% of today’s leads`}
        tone="accent"
      />
      <Kpi
        label="Waiting for an owner"
        value={waiting.total}
        hint={waiting.oldestAt ? `Oldest ${formatAge(waiting.oldestAt)}` : 'Nobody waiting'}
        tone="peach"
      />
      <Kpi label="Time to assign" value={today.avgAssignMs ?? '—'} format={formatWait} hint="Average today" />
      <Kpi
        label="Agents online"
        value={`${agents.online} / ${agents.total}`}
        hint={agents.total === 0 ? 'Nobody in a rotation yet' : 'In brand rotations'}
      />
    </div>
  )
}

/** "2:05 PM", or "9 Dec" for an earlier day (IST). */
function activityTime(iso) {
  const date = new Date(iso)
  const day = (value) => value.toLocaleDateString('en-IN', { day: 'numeric', month: 'short', timeZone: 'Asia/Kolkata' })
  if (day(date) !== day(new Date())) return day(date)
  return formatMoment(date, { ...CLOCK, timeZone: 'Asia/Kolkata' })
}

/** Pill text, tone and the line under it, for where a lead stands. */
function activityState(item) {
  switch (item.state) {
    case 'assigned':
      return {
        pill: item.auto === false ? 'Assigned' : 'Auto-assigned',
        tone: 'mint',
        sub: [item.assignee?.name, item.team?.name].filter(Boolean).join(' · '),
      }
    case 'simulated':
      return item.assignee
        ? { pill: `Would go to ${firstName(item.assignee.name)}`, tone: 'sky', sub: `Dry run · ${item.team?.name ?? ''}` }
        : { pill: `Dry run · ${reasonText(item.reason).short}`, tone: 'sky', sub: 'Would wait in Unassigned' }
    case 'held':
      return { pill: `Held · ${reasonText(item.reason).short}`, tone: 'neutral', sub: 'Unassigned queue' }
    case 'waiting':
      return {
        pill: `Waiting · ${reasonText(item.reason).short}`,
        tone: 'sun',
        sub: item.team ? `${item.team.name} queue` : 'Unassigned queue',
      }
    case 'reenquiry':
      return { pill: 'Enquired again', tone: 'lavender', sub: 'Already has an owner' }
    default:
      return { pill: 'Routing…', tone: 'lavender', sub: item.team?.name ?? 'Finding an owner' }
  }
}

/** What a live event says about a lead, as changes to its activity row. */
function activityChange(event) {
  switch (event.type) {
    case 'lead_received':
      if (event.assigned) return { state: 'reenquiry' }
      if (event.status === 'live') return { state: 'routing' }
      return { state: 'held', reason: event.status === 'outside_hours' ? 'outside_hours' : 'off' }
    case 'lead_assigned':
      return { state: 'assigned', assignee: event.assignee, team: event.team, auto: true }
    case 'lead_simulated':
      return { state: 'simulated', assignee: event.assignee ?? null, team: event.team ?? null, reason: event.reason }
    default:
      return null
  }
}

function LiveActivity({ items, connected, lookups, onOpenLog }) {
  return (
    <Card className="gap-3 px-0 pt-5 pb-2">
      <div className="flex flex-wrap items-center justify-between gap-2 px-5">
        <div className="flex items-center gap-3">
          <h2 className="text-[1.0625rem] font-bold">Live activity</h2>
          <span
            className={cn('flex items-center gap-1.5 text-xs font-semibold', connected ? 'text-mint-ink' : 'text-muted')}
          >
            <StatusOrb status={connected ? 'live' : 'off'} />
            {connected ? 'Live' : 'Reconnecting…'}
          </span>
        </div>
        <Button variant="ghost" size="sm" onClick={onOpenLog}>
          View full log
        </Button>
      </div>
      {items.length === 0 ? (
        <EmptyState
          icon={InboxIcon}
          title="Waiting for the next lead"
          description="New leads and where they went appear here as they happen."
          className="py-8"
        />
      ) : (
        <ul className="flex flex-col divide-y divide-line-soft">
          {items.map((item) => {
            const state = activityState(item)
            const meta = [lookups.brand(item.brand), item.source && lookups.source(item.source).label, item.city]
              .filter(Boolean)
              .join(' · ')
            return (
              <li
                key={item.id}
                className="grid grid-cols-[3.25rem_minmax(0,1fr)_auto] items-center gap-3 px-5 py-2.5 motion-safe:animate-rise"
              >
                <span className="text-xs font-semibold text-muted tabular-nums">{activityTime(item.at)}</span>
                <span className="flex min-w-0 items-center gap-2.5">
                  <span className="size-2 flex-none rounded-full" style={{ background: brandColor(item.brand) }} />
                  <span className="flex min-w-0 flex-col">
                    <span className="truncate text-[0.84375rem] font-semibold">{item.name || item.label}</span>
                    <span className="truncate text-xs text-muted">{meta}</span>
                  </span>
                </span>
                <span className="flex min-w-0 flex-col items-end gap-0.5">
                  <Pill tone={state.tone} size="sm" className="max-w-56 truncate px-2 py-0.5">
                    {state.pill}
                  </Pill>
                  {state.sub && <span className="max-w-56 truncate text-[0.71875rem] text-muted">{state.sub}</span>}
                </span>
              </li>
            )
          })}
        </ul>
      )}
    </Card>
  )
}

function TeamLoad({ overview }) {
  const routingIds = new Set(overview.brands.flatMap((brand) => [brand.teamId, brand.hotelTeamId]).filter(Boolean))
  const teams = [...overview.teams].sort((a, b) => Number(routingIds.has(b.id)) - Number(routingIds.has(a.id)))
  const most = Math.max(1, ...teams.map((team) => team.openOnline))
  const cap = overview.settings.maxOpenPerPerson
  return (
    <Card className="gap-4 px-5 py-5">
      <div className="flex flex-col gap-0.5">
        <h2 className="text-[1.0625rem] font-bold">Team load</h2>
        <span className="text-xs text-muted">
          Open leads held by people online now{cap ? `, against their limit of ${cap} each` : ''}
        </span>
      </div>
      {teams.length === 0 ? (
        <EmptyState icon={UsersIcon} title="No brand teams yet" className="py-6" />
      ) : (
        <ul className="flex flex-col gap-3.5">
          {teams.map((team) => {
            const color = brandColor(team.brand)
            const share = team.capacity ? team.openOnline / team.capacity : team.openOnline / most
            return (
              <li key={team.id} className={cn('flex flex-col gap-1.5', !routingIds.has(team.id) && 'opacity-55')}>
                <div className="flex items-center justify-between gap-2 text-[0.8125rem]">
                  <span className="flex min-w-0 items-center gap-2">
                    <span className="size-2 flex-none rounded-full" style={{ background: color }} />
                    <span className="truncate font-semibold">{team.name}</span>
                    <span className="flex-none text-xs text-muted">
                      {team.online}/{team.rotationSize} online
                    </span>
                  </span>
                  <span className="flex-none font-bold tabular-nums">
                    {team.capacity ? `${team.openOnline}/${team.capacity}` : `${team.openOnline} open`}
                  </span>
                </div>
                <span className="h-2 overflow-hidden rounded-full bg-line-soft">
                  <span
                    className="block h-full rounded-full transition-[width] duration-700"
                    style={{ width: `${Math.min(100, Math.max(team.openOnline > 0 ? 3 : 0, share * 100))}%`, background: color }}
                  />
                </span>
              </li>
            )
          })}
        </ul>
      )}
    </Card>
  )
}

function StudioSkeleton() {
  return (
    <div className="flex flex-col gap-5" aria-hidden="true">
      <Skeleton className="h-18 w-full rounded-card" />
      <Skeleton className="h-12 w-[32rem] max-w-full rounded-control" />
      <div className="grid grid-cols-2 gap-3 md:grid-cols-5">
        {Array.from({ length: 5 }, (_, index) => (
          <Skeleton key={index} className="h-24 rounded-card" />
        ))}
      </div>
      <Skeleton className="h-[30rem] w-full rounded-section" />
    </div>
  )
}

// ---------------------------------------------------------------------------------------------
// Page
// ---------------------------------------------------------------------------------------------

/**
 * Lead distribution console (Super Admin): switch automatic distribution on or off from a start
 * date, practise with a dry run, watch leads being routed live, and tune teams and rules.
 */
export function DistributionStudioPage() {
  const [params, setParams] = useSearchParams()
  const tab = TABS.some((item) => item.key === params.get('tab')) ? params.get('tab') : 'live'
  const overview = useDistributionOverview()
  const lookups = useLeadLookups()
  const update = useUpdateDistributionSettings()
  const toast = useToast()
  const confirm = useConfirm()
  const queryClient = useQueryClient()
  const flowRef = useRef(null)
  const [dialog, setDialog] = useState(null) // 'enable' | 'change' | 'disable' | 'log'
  const [live, setLive] = useState(() => new Map()) // leadId -> latest live state of its row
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

  const remember = useCallback((lead, changes, at) => {
    setLive((current) => {
      const next = new Map(current)
      const previous = next.get(lead.id)
      next.delete(lead.id)
      next.set(lead.id, { ...lead, at: previous?.at ?? at, ...previous, ...changes })
      while (next.size > LIVE_MEMORY) next.delete(next.keys().next().value)
      return next
    })
  }, [])

  const onEvent = useCallback(
    (event, { reconnected }) => {
      if (event.type === 'ready') {
        setConnected(true)
        if (reconnected) queryClient.invalidateQueries({ queryKey: queryKeys.distribution })
        return
      }
      if (event.type === 'settings_changed') {
        queryClient.invalidateQueries({ queryKey: queryKeys.distribution })
        return
      }
      flowRef.current?.push(event)
      const at = event.at ?? new Date().toISOString()
      const change = activityChange(event)
      if (change && event.lead) remember(event.lead, change, at)
      if (event.type === 'lead_queued') {
        for (const lead of event.leads ?? []) {
          setLive((current) => {
            if (!current.has(lead.id)) return current
            const next = new Map(current)
            next.set(lead.id, { ...current.get(lead.id), state: 'waiting', reason: event.reason, team: event.team })
            return next
          })
        }
      }
      refreshSoon()
    },
    [queryClient, refreshSoon, remember],
  )
  useEventStream('/distribution/stream', onEvent)

  // The stream is down while offline; show it.
  useEffect(() => {
    const offline = () => setConnected(false)
    window.addEventListener('offline', offline)
    return () => window.removeEventListener('offline', offline)
  }, [])

  const latest = overview.data?.latest
  const activity = useMemo(() => {
    const rows = new Map((latest ?? []).map((lead) => [lead.id, lead]))
    for (const [id, item] of live) {
      const server = rows.get(id)
      // The server knows best once a lead has an owner (a dry run's guess is only shown live).
      if (server?.state === 'assigned' && item.state !== 'assigned') continue
      rows.set(id, server ? { ...server, ...item, at: server.at } : item)
    }
    return [...rows.values()].sort((a, b) => new Date(b.at) - new Date(a.at)).slice(0, ACTIVITY_SIZE)
  }, [latest, live])

  function toggle(next) {
    setDialog(next ? 'enable' : 'disable')
  }

  async function setDryRun(dryRun) {
    const ok = await confirm({
      title: dryRun ? 'Start a dry run?' : 'Stop the dry run?',
      body: dryRun
        ? 'New leads show who would get them, but nothing is assigned: they wait in Unassigned until the dry run stops.'
        : 'Distribution goes back to assigning new leads for real.',
      confirmLabel: dryRun ? 'Start dry run' : 'Stop dry run',
    })
    if (!ok) return
    try {
      await update.mutateAsync({ dryRun })
      toast.success(
        dryRun ? 'Dry run started' : 'Dry run stopped',
        dryRun ? 'New leads show who would get them. Nothing is assigned.' : undefined,
      )
    } catch (error) {
      toast.error('Couldn’t change dry run', error.message)
    }
  }

  async function turnOff() {
    try {
      await update.mutateAsync({ enabled: false })
      toast.success('Auto-distribution is off', 'New leads wait in Unassigned for manual assignment.')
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
          <span className="text-[0.6875rem] font-bold tracking-[0.14em] text-accent-ink uppercase">Super admin only</span>
          <h1 className="text-3xl font-bold tracking-tight">Lead distribution</h1>
        </div>
        {data && <HeaderControls overview={data} busy={update.isPending} onToggle={toggle} onDryRun={setDryRun} />}
      </header>

      {!data && overview.isError ? (
        <Card>
          <EmptyState
            icon={AlertIcon}
            tone="rose"
            title="Couldn’t load distribution"
            description={overview.error.message}
            action={<Button variant="secondary" onClick={() => overview.refetch()}>Try again</Button>}
          />
        </Card>
      ) : !data ? (
        <StudioSkeleton />
      ) : (
        <>
          <StatusBanner overview={data} onChangeStart={() => setDialog('change')} />

          <LeadViewTabs
            label="Distribution sections"
            views={TABS}
            value={tab}
            onChange={(key) => setParams(key === 'live' ? {} : { tab: key }, { replace: true })}
          />

          {tab === 'live' && (
            <div className="flex flex-col gap-5">
              <KpiRow overview={data} />
              <LiveFlow overview={data} ref={flowRef} />
              <div className="grid items-start gap-5 lg:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)]">
                <LiveActivity
                  items={activity}
                  connected={connected}
                  lookups={lookups}
                  onOpenLog={() => setDialog('log')}
                />
                <TeamLoad overview={data} />
              </div>
            </div>
          )}
          {tab === 'teams' && <TeamsPanel overview={data} brandLabel={lookups.brand} />}
          {tab === 'rules' && <AssignmentRules key={data.settings.updatedAt ?? 'new'} settings={data.settings} />}
          {tab === 'schedule' && (
            <ScheduleRules
              key={data.settings.updatedAt ?? 'new'}
              settings={data.settings}
              onChangeStart={() => setDialog('change')}
            />
          )}
        </>
      )}

      {(dialog === 'enable' || dialog === 'change') && data && (
        <StartDateDialog mode={dialog} settings={data.settings} onClose={() => setDialog(null)} />
      )}
      <ConfirmDialog
        open={dialog === 'disable'}
        onClose={() => setDialog(null)}
        onConfirm={turnOff}
        busy={update.isPending}
        title="Switch off auto-distribution?"
        confirmLabel="Switch off"
        tone="danger"
      >
        New leads will wait in Unassigned until someone assigns them by hand. Leads already given to people stay with
        them.
      </ConfirmDialog>
      {dialog === 'log' && data && (
        <Dialog
          open
          onClose={() => setDialog(null)}
          size="xl"
          title="Distribution log"
          description="Every automatic decision from the last 30 days: who got which lead, and why others waited."
        >
          <ActivityLog overview={data} lookups={lookups} embedded />
        </Dialog>
      )}
    </div>
  )
}
