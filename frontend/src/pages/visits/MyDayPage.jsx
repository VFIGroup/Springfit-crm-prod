import { useEffect, useMemo, useState } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router'
import { useEndDay, useMyDay, useStartDay, useTicketVisits } from '../../api/visits'
import { useAuth } from '../../auth/useAuth'
import { useConfirm } from '../../components/confirm/useConfirm'
import {
  AlertIcon,
  ChevronRightIcon,
  ClockIcon,
  FlagIcon,
  MapPinIcon,
  NavigationIcon,
  PhoneIcon,
  PlusIcon,
  RouteIcon,
  StoreIcon,
  SunriseIcon,
  TimerIcon,
} from '../../components/icons'
import { useToast } from '../../components/toast/useToast'
import { Alert } from '../../components/ui/Alert'
import { Button } from '../../components/ui/Button'
import { ButtonLink } from '../../components/ui/ButtonLink'
import { EmptyState } from '../../components/ui/EmptyState'
import { Skeleton } from '../../components/ui/Skeleton'
import { cn } from '../../lib/cn'
import { focusRing } from '../../lib/styles'
import { LeadViewTabs } from '../leads/LeadViewTabs'
import { AddVisitDialog } from './AddVisitDialog'
import { TicketVisitSections } from './TicketVisitsPage'
import { MapView } from './MapView'
import { getPosition, useDayTracking, useWatchPosition } from './useLocation'
import { CheckInDistance, NewStoreTag, ProgressRing, StopBubble, VisitStatusPill } from './VisitBits'
import {
  clockTime,
  directionsUrl,
  distanceM,
  elapsed,
  formatDistance,
  formatMinutes,
  hasLocation,
  longDay,
  placeLine,
  searchUrl,
  showPurpose,
  telUrl,
  useVisitLookups,
} from './visitFormat'

const panel = 'rounded-2xl border border-line bg-surface shadow-card'

function greeting() {
  const hour = Number(new Intl.DateTimeFormat('en-IN', { hour: 'numeric', hour12: false, timeZone: 'Asia/Kolkata' }).format(new Date()))
  return hour < 12 ? 'Good morning' : hour < 17 ? 'Good afternoon' : 'Good evening'
}

/** Ticks every `ms` so live timers move. */
function useNow(ms = 1000, enabled = true) {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (!enabled) return undefined
    const timer = setInterval(() => setNow(Date.now()), ms)
    return () => clearInterval(timer)
  }, [ms, enabled])
  return now
}

/** The field app's home: today's shops, the next one to visit, and the working day. */
export function MyDayPage() {
  const { user } = useAuth()
  const myDay = useMyDay()
  const data = myDay.data
  const running = Boolean(data?.workDay && !data.workDay.end)
  const { position, error: locationError } = useWatchPosition(true)
  useDayTracking(running, position)
  const [adding, setAdding] = useState(false)
  const navigate = useNavigate()
  const [params, setParams] = useSearchParams()
  const tab = params.get('tab') === 'tickets' ? 'tickets' : 'shops'
  const ticketVisits = useTicketVisits()

  // Shops on this tab; customer visits for tickets on the Ticket visits tab.
  const allVisits = useMemo(() => data?.visits ?? [], [data])
  const visits = useMemo(() => allVisits.filter((visit) => visit.kind !== 'ticket'), [allVisits])
  const ticketCount = (ticketVisits.data?.today.filter((visit) => ['planned', 'in_progress'].includes(visit.status)).length ?? 0) + (ticketVisits.data?.upcoming.length ?? 0)
  const active = visits.filter((visit) => visit.status !== 'cancelled')
  const numbered = useMemo(() => {
    const map = new Map()
    visits.filter((visit) => visit.status !== 'cancelled').forEach((visit, index) => map.set(visit.id, index + 1))
    return map
  }, [visits])
  const atShop = allVisits.find((visit) => visit.status === 'in_progress')

  // Next stop: the nearest shop still to visit (or the next in plan order without GPS).
  const next = useMemo(() => {
    const remaining = visits.filter((visit) => visit.status === 'planned')
    if (!position) return remaining[0] ?? null
    return (
      [...remaining].sort(
        (a, b) => (distanceM(position, a.dealer) ?? Infinity) - (distanceM(position, b.dealer) ?? Infinity),
      )[0] ?? null
    )
  }, [visits, position])

  if (myDay.isError) {
    return (
      <div className={panel}>
        <EmptyState icon={AlertIcon} tone="rose" title="Can’t load your day" description={myDay.error.message} />
      </div>
    )
  }

  return (
    <div className="mx-auto flex w-full max-w-6xl flex-col gap-4">
      <title>VFI CRM · My day</title>
      <DayHero data={data} name={user?.name} running={running} position={position} />

      {locationError && running && (
        <Alert tone="warning" className="flex items-start gap-2">
          <AlertIcon size={18} className="mt-0.5 flex-none" />
          <span>{locationError.message} Check-ins need your location.</span>
        </Alert>
      )}

      {atShop && <AtShopBanner visit={atShop} number={numbered.get(atShop.id)} />}

      <LeadViewTabs
        label="My day sections"
        small
        value={tab}
        onChange={(key) => setParams(key === 'tickets' ? { tab: 'tickets' } : {}, { replace: true })}
        views={[
          { key: 'shops', label: 'Shops' },
          { key: 'tickets', label: 'Ticket visits' },
        ]}
        counts={{ shops: { count: visits.filter((visit) => visit.status !== 'cancelled').length }, ...(ticketCount ? { tickets: { count: ticketCount } } : {}) }}
      />

      {tab === 'tickets' ? (
        <TicketVisitSections list={ticketVisits} showDone={false} />
      ) : !data ? (
        <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.1fr)]">
          <Skeleton className="h-64 rounded-2xl" />
          <Skeleton className="h-64 rounded-2xl" />
        </div>
      ) : active.length === 0 ? (
        <div className={panel}>
          <EmptyState
            icon={RouteIcon}
            title="No shops planned for today"
            description={
              data.hasPlan
                ? 'Your beat plan has no shops on this weekday. Add a visit if you’re going out.'
                : 'Make your weekly beat plan so your shops show up here every day, or add a visit for today.'
            }
            action={
              <div className="flex flex-wrap justify-center gap-2">
                <Button onClick={() => setAdding(true)}>
                  <PlusIcon size={18} /> Add a visit
                </Button>
                {!data.hasPlan && (
                  <ButtonLink to="/beat-plans" variant="secondary">
                    Make my beat plan
                  </ButtonLink>
                )}
              </div>
            }
          />
        </div>
      ) : (
        <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.1fr)]">
          <div className="flex min-w-0 flex-col gap-4">
            {next && !atShop && <NextStop visit={next} number={numbered.get(next.id)} position={position} />}
            <section className={cn(panel, 'flex flex-col p-2')}>
              <div className="flex items-center justify-between gap-3 px-3 pt-2.5 pb-2">
                <h2 className="text-[1.0625rem] font-bold">Today’s shops</h2>
                <Button variant="ghost" size="sm" onClick={() => setAdding(true)}>
                  <PlusIcon size={16} /> Add
                </Button>
              </div>
              <ol className="flex flex-col">
                {visits.map((visit) => (
                  <VisitRow key={visit.id} visit={visit} number={numbered.get(visit.id)} position={position} />
                ))}
              </ol>
            </section>
          </div>
          <div className="flex min-w-0 flex-col gap-4 lg:sticky lg:top-4">
            <TodayMap visits={visits} numbered={numbered} position={position} onOpen={(id) => navigate(`/field/visits/${id}`)} />
            {data.upcoming > 0 && (
              <p className="px-1 text-[0.8125rem] text-muted">
                {data.upcoming} more shop{data.upcoming === 1 ? '' : 's'} planned this week.{' '}
                <Link to="/beat-plans" className={cn('font-semibold text-accent-ink hover:underline', focusRing)}>
                  See my beat plan
                </Link>
              </p>
            )}
          </div>
        </div>
      )}

      {adding && <AddVisitDialog open onClose={() => setAdding(false)} position={position} />}
    </div>
  )
}

// The hero sits on the accent gradient (a fill made for white text in every theme),
// so its glass overlays are white too.
const HERO = {
  glow: 'bg-white/10', // theme-ok
  faint: 'bg-white/5', // theme-ok
  chip: 'bg-white/15', // theme-ok
  panel: 'bg-white/12', // theme-ok
  dot: 'bg-white', // theme-ok
  dotOff: 'bg-white/50', // theme-ok
  outline: 'border-white/40 hover:bg-white/10', // theme-ok
}

function DayHero({ data, name, running, position }) {
  const start = useStartDay()
  const end = useEndDay()
  const toast = useToast()
  const confirm = useConfirm()
  const now = useNow(30_000, running)
  const stats = data?.stats ?? { total: 0, completed: 0 }
  const workDay = data?.workDay
  const ended = Boolean(workDay?.end)

  const withPosition = async () => {
    try {
      return await getPosition({ timeout: 12_000 })
    } catch (error) {
      toast.error('No location', error.message)
      return position ?? null
    }
  }

  const startDay = async () => {
    const fix = await withPosition()
    start.mutate(fix ? { ...fix, deviceAt: new Date().toISOString() } : {}, {
      onSuccess: () => toast.success(ended ? 'Back on the road' : 'Day started', 'Your location is shared only while your day is on.'),
      onError: (error) => toast.error('Could not start your day', error.message),
    })
  }

  const endDay = async () => {
    const ok = await confirm({
      title: 'End your day?',
      body:
        stats.planned > 0
          ? `${stats.planned} shop${stats.planned === 1 ? ' is' : 's are'} still planned for today. They’ll be marked missed tonight.`
          : 'Your location stops being shared.',
      confirmLabel: 'End day',
    })
    if (!ok) return
    const fix = await withPosition()
    end.mutate(fix ? { ...fix, deviceAt: new Date().toISOString() } : {}, {
      onSuccess: (result) =>
        toast.success('Day ended', `${result.stats.completed} shop${result.stats.completed === 1 ? '' : 's'} visited · ${result.workDay?.distanceKm ?? 0} km`),
      onError: (error) => toast.error('Could not end your day', error.message),
    })
  }

  const onDutyMinutes = workDay ? Math.round(((ended ? Date.parse(workDay.end.at) : now) - Date.parse(workDay.start.at)) / 60_000) : 0

  return (
    <section className="relative overflow-hidden rounded-3xl bg-linear-135 from-accent to-lavender-solid p-5 text-white shadow-accent sm:p-6">
      <div className={cn('pointer-events-none absolute -top-24 -right-16 size-64 rounded-full', HERO.glow)} aria-hidden="true" />
      <div className={cn('pointer-events-none absolute -bottom-28 left-1/3 size-56 rounded-full', HERO.faint)} aria-hidden="true" />
      <div className="relative flex items-start justify-between gap-4">
        <div className="flex min-w-0 flex-col gap-1">
          <span className="text-[0.8125rem] font-medium opacity-85">{data ? longDay(data.day) : '…'}</span>
          <h1 className="truncate text-2xl font-bold tracking-tight sm:text-3xl">
            {greeting()}, {name?.split(' ')[0] ?? 'there'}
          </h1>
          <span className={cn('mt-1 inline-flex w-fit items-center gap-2 rounded-full px-3 py-1 text-[0.78125rem] font-semibold backdrop-blur', HERO.chip)}>
            <span className={cn('size-2 rounded-full', running ? cn('animate-pulse', HERO.dot) : HERO.dotOff)} />
            {running
              ? `On the road since ${clockTime(workDay.start.at)}`
              : ended
                ? `Day ended at ${clockTime(workDay.end.at)}`
                : 'Day not started'}
          </span>
        </div>
        <ProgressRing done={stats.completed} total={stats.total} size={92} />
      </div>

      <div className={cn('relative mt-5 grid grid-cols-3 gap-3 rounded-2xl p-3.5 backdrop-blur', HERO.panel)}>
        <HeroStat icon={StoreIcon} value={`${stats.completed}/${stats.total}`} label="Visits" />
        <HeroStat icon={ClockIcon} value={workDay ? formatMinutes(onDutyMinutes) || '0 min' : '—'} label="On duty" />
        <HeroStat icon={RouteIcon} value={workDay ? `${workDay.distanceKm} km` : '—'} label="Travelled" />
      </div>

      <div className="relative mt-4 flex flex-wrap gap-2.5">
        {!running ? (
          <button
            type="button"
            onClick={startDay}
            disabled={start.isPending || !data}
            className={cn(
              'flex h-13 flex-1 cursor-pointer items-center justify-center gap-2 rounded-2xl bg-surface px-5 text-[0.9375rem] font-bold text-accent-ink shadow-card transition-transform hover:scale-[1.01] active:scale-[0.99] disabled:opacity-60',
              focusRing,
            )}
          >
            <SunriseIcon /> {start.isPending ? 'Starting…' : ended ? 'Start again' : 'Start my day'}
          </button>
        ) : (
          <button
            type="button"
            onClick={endDay}
            disabled={end.isPending}
            className={cn(
              'flex h-11 cursor-pointer items-center justify-center gap-2 rounded-xl border px-4 text-sm font-semibold transition-colors disabled:opacity-60',
              HERO.outline,
              focusRing,
            )}
          >
            <FlagIcon size={18} /> {end.isPending ? 'Ending…' : 'End day'}
          </button>
        )}
      </div>
    </section>
  )
}

function HeroStat({ icon: Icon, value, label }) {
  return (
    <div className="flex min-w-0 items-center gap-2.5">
      <span className={cn('hidden size-9 flex-none items-center justify-center rounded-xl sm:flex', HERO.chip)}>
        <Icon size={18} />
      </span>
      <div className="flex min-w-0 flex-col">
        <span className="truncate text-lg leading-tight font-bold tabular-nums">{value}</span>
        <span className="text-[0.71875rem] font-medium opacity-80">{label}</span>
      </div>
    </div>
  )
}

function AtShopBanner({ visit, number }) {
  const now = useNow(1000)
  return (
    <Link
      to={visit.kind === 'ticket' ? `/field/tickets/${visit.id}` : `/field/visits/${visit.id}`}
      className={cn(
        'flex items-center gap-3.5 rounded-2xl border border-sun-ink/20 bg-sun p-4 text-sun-ink shadow-card transition-transform hover:scale-[1.005]',
        focusRing,
      )}
    >
      <StopBubble number={number ?? '•'} status="in_progress" />
      <div className="flex min-w-0 flex-1 flex-col">
        <span className="text-[0.75rem] font-semibold tracking-wide uppercase opacity-80">You’re at</span>
        <span className="truncate text-base font-bold">{visit.dealer.name}</span>
      </div>
      <span className="flex items-center gap-1.5 rounded-full bg-surface/60 px-3 py-1.5 font-mono text-sm font-bold tabular-nums">
        <TimerIcon size={16} /> {elapsed(visit.checkIn.at, now)}
      </span>
      <ChevronRightIcon />
    </Link>
  )
}

function NextStop({ visit, number, position }) {
  const { purpose } = useVisitLookups()
  const away = distanceM(position, visit.dealer)
  const located = hasLocation(visit.dealer)
  return (
    <section className={cn(panel, 'relative overflow-hidden p-4.5')}>
      <div className="absolute inset-y-0 left-0 w-1.5 bg-accent" aria-hidden="true" />
      <div className="flex items-start gap-3.5">
        <StopBubble number={number} status="planned" />
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="text-[0.71875rem] font-bold tracking-widest text-accent-ink uppercase">
            {position && located ? 'Nearest next' : 'Next stop'}
          </span>
          <Link to={`/field/visits/${visit.id}`} className={cn('truncate text-lg font-bold hover:underline', focusRing)}>
            {visit.dealer.name}
          </Link>
          <span className="truncate text-[0.8125rem] text-muted">
            {[placeLine(visit.dealer), showPurpose(visit) && purpose(visit.purpose)].filter(Boolean).join(' · ')}
          </span>
          <NewStoreTag dealer={visit.dealer} className="mt-1 self-start" />
          {visit.note && <span className="mt-1 text-[0.8125rem] text-ink-2">“{visit.note}”</span>}
        </div>
        {away !== null && (
          <span className="flex flex-none flex-col items-end">
            <span className="text-lg font-bold tabular-nums">{formatDistance(away)}</span>
            <span className="text-[0.6875rem] text-muted">away</span>
          </span>
        )}
      </div>
      <div className="mt-4 grid grid-cols-[1fr_auto_auto] gap-2">
        <ButtonLink to={`/field/visits/${visit.id}`} className="w-full">
          <MapPinIcon size={18} /> Go to check-in
        </ButtonLink>
        <a
          href={located ? directionsUrl(visit.dealer) : searchUrl(visit.dealer)}
          target="_blank"
          rel="noreferrer"
          aria-label="Directions in Google Maps"
          className={cn('flex size-11 items-center justify-center rounded-control border border-field-line bg-surface text-ink-2 hover:bg-page', focusRing)}
        >
          <NavigationIcon size={18} />
        </a>
        {visit.dealer.phone ? (
          <a
            href={telUrl(visit.dealer.phone)}
            aria-label={`Call ${visit.dealer.name}`}
            className={cn('flex size-11 items-center justify-center rounded-control border border-field-line bg-surface text-ink-2 hover:bg-page', focusRing)}
          >
            <PhoneIcon size={18} />
          </a>
        ) : (
          <span />
        )}
      </div>
    </section>
  )
}

function VisitRow({ visit, number, position }) {
  const { purpose } = useVisitLookups()
  const cancelled = visit.status === 'cancelled'
  const away = visit.status === 'planned' ? distanceM(position, visit.dealer) : null
  let detail
  if (visit.status === 'completed') {
    detail = `${clockTime(visit.checkIn?.at)} – ${clockTime(visit.checkOut?.at)}${visit.minutes !== null ? ` · ${formatMinutes(visit.minutes)}` : ''}`
  } else if (visit.status === 'in_progress') {
    detail = `Checked in ${clockTime(visit.checkIn.at)}`
  } else if (cancelled) {
    detail = visit.cancelledReason || 'Cancelled'
  } else {
    detail = [placeLine(visit.dealer), visit.purpose !== 'routine' && showPurpose(visit) ? purpose(visit.purpose) : null]
      .filter(Boolean)
      .join(' · ')
  }

  return (
    <li>
      <Link
        to={`/field/visits/${visit.id}`}
        className={cn(
          'group flex items-center gap-3 rounded-xl px-3 py-3 transition-colors hover:bg-page',
          cancelled && 'opacity-55',
          focusRing,
        )}
      >
        {cancelled ? (
          <span className="size-8 flex-none rounded-full border-2 border-dashed border-line" />
        ) : (
          <StopBubble number={number} status={visit.status} />
        )}
        <div className="flex min-w-0 flex-1 flex-col">
          <span className={cn('truncate font-semibold', cancelled && 'line-through')}>{visit.dealer.name}</span>
          <span className="flex min-w-0 items-center gap-1.5 text-[0.8125rem] text-muted">
            <NewStoreTag dealer={visit.dealer} />
            <span className="truncate">{detail || ' '}</span>
          </span>
          {visit.status === 'completed' && <CheckInDistance checkIn={visit.checkIn} className="mt-0.5" />}
        </div>
        <div className="flex flex-none flex-col items-end gap-1">
          {visit.status === 'planned' && away !== null ? (
            <span className="text-[0.8125rem] font-semibold text-ink-2 tabular-nums">{formatDistance(away)}</span>
          ) : (
            <VisitStatusPill status={visit.status} />
          )}
          {visit.source === 'manual' && visit.createdBy && visit.status === 'planned' && (
            <span className="text-[0.6875rem] text-muted">Added</span>
          )}
          {visit.source === 'travel_plan' && visit.status === 'planned' && (
            <span className="text-[0.6875rem] text-muted">Travel plan</span>
          )}
        </div>
        <ChevronRightIcon size={18} className="flex-none text-muted transition-transform group-hover:translate-x-0.5" />
      </Link>
    </li>
  )
}

function TodayMap({ visits, numbered, position, onOpen }) {
  const markers = useMemo(() => {
    const pins = visits
      .filter((visit) => visit.status !== 'cancelled' && hasLocation(visit.dealer))
      .map((visit) => ({
        id: visit.id,
        lat: visit.dealer.lat,
        lng: visit.dealer.lng,
        label: numbered.get(visit.id),
        tone: visit.status,
        title: visit.dealer.name,
        onClick: () => onOpen(visit.id),
      }))
    if (position) pins.push({ id: 'me', kind: 'me', lat: position.lat, lng: position.lng, title: 'You', fit: pins.length === 0 })
    return pins
  }, [visits, numbered, position, onOpen])
  const route = useMemo(
    () => [
      {
        id: 'route',
        tone: 'trail',
        dashed: true,
        points: visits
          .filter((visit) => visit.status !== 'cancelled' && hasLocation(visit.dealer))
          .map((visit) => [visit.dealer.lat, visit.dealer.lng]),
      },
    ],
    [visits],
  )
  // New stores (not dealers yet) never get a saved location, so they aren't counted here.
  const missing = visits.filter(
    (visit) => visit.status !== 'cancelled' && !visit.dealer.newStore && !hasLocation(visit.dealer),
  ).length
  const hasPins = markers.some((marker) => marker.kind !== 'me')
  return (
    <section className={cn(panel, 'flex flex-col gap-2 p-2')}>
      <MapView markers={markers} lines={route} fitKey={`${visits.length}:${hasPins}`} className="h-72 lg:h-[26rem]" ariaLabel="Map of today’s shops" />
      {missing > 0 && (
        <p className="px-2 pb-1 text-[0.78125rem] text-muted">
          {missing} shop{missing === 1 ? ' has' : 's have'} no saved location yet. It’s saved when you check in there.
        </p>
      )}
    </section>
  )
}
