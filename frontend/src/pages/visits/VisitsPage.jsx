import { useMemo, useState } from 'react'
import { useSearchParams } from 'react-router'
import { useFieldPeople, useVisits } from '../../api/visits'
import { useAuth } from '../../auth/useAuth'
import { PageHeader } from '../../components/PageHeader'
import {
  AlertIcon,
  CalendarIcon,
  CheckCircleIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  MapIcon,
  MapPinIcon,
  NoteIcon,
  PlusIcon,
  SlidersIcon,
  StoreIcon,
  TimerIcon,
  UploadIcon,
  XCircleIcon,
} from '../../components/icons'
import { Button } from '../../components/ui/Button'
import { ButtonLink } from '../../components/ui/ButtonLink'
import { EmptyState } from '../../components/ui/EmptyState'
import { SearchSelect } from '../../components/ui/SearchSelect'
import { Select } from '../../components/ui/Select'
import { Skeleton } from '../../components/ui/Skeleton'
import { P } from '../../constants/permissions'
import { cn } from '../../lib/cn'
import { focusRing } from '../../lib/styles'
import { PhotoImage } from './PhotoImage'
import { ScheduleVisitDialog } from './ScheduleVisitDialog'
import { NewStoreTag, StopBubble, VisitStatusPill } from './VisitBits'
import { VisitDrawer } from './VisitDrawer'
import { VisitRulesDialog } from './VisitRulesDialog'
import {
  STATUS_DOT,
  addDays,
  clockTime,
  dayLabel,
  formatDistance,
  formatMinutes,
  initials,
  longDay,
  placeLine,
  shortDay,
  useVisitLookups,
  weekStart,
} from './visitFormat'

const panel = 'rounded-2xl border border-line bg-surface shadow-card'

/** Managers' view of field visits: a day by person, or a week at a glance. */
export function VisitsPage() {
  const { can, user } = useAuth()
  // Field executives see only their own visits: no team map, no "whose visits" filter.
  const ownOnly = (user?.role?.scope ?? 'own') === 'own'
  const { today, config } = useVisitLookups()
  const [params, setParams] = useSearchParams()
  const view = params.get('view') === 'week' ? 'week' : 'day'
  const day = params.get('day') ?? today
  const person = params.get('person') ?? ''
  const status = params.get('status') ?? ''
  const flag = params.get('flag') ?? ''
  const [openId, setOpenId] = useState(null)
  const [scheduling, setScheduling] = useState(false)
  const [rules, setRules] = useState(false)

  const from = view === 'week' ? weekStart(day) : day
  const to = view === 'week' ? addDays(from, 6) : day
  const visits = useVisits({ from, to, assignedTo: person || undefined, status: status || undefined, flag: flag || undefined })
  const people = useFieldPeople()
  const data = visits.data

  const setParam = (changes) =>
    setParams(
      (current) => {
        const next = new URLSearchParams(current)
        for (const [key, value] of Object.entries(changes)) {
          if (value === null || value === undefined || value === '') next.delete(key)
          else next.set(key, value)
        }
        return next
      },
      { replace: true },
    )
  const step = (direction) => setParam({ day: addDays(day, direction * (view === 'week' ? 7 : 1)) })

  return (
    <div className="flex flex-col gap-5">
      <PageHeader
        title="Visits"
        eyebrow={view === 'week' ? `Week of ${shortDay(from)}` : longDay(day)}
        actions={
          <>
            {!ownOnly && (
              <ButtonLink to="/visits/map" variant="secondary">
                <MapIcon size={18} /> Team map
              </ButtonLink>
            )}
            {can(P.SETTINGS_MANAGE) && (
              <Button variant="secondary" onClick={() => setRules(true)} aria-label="Visit rules">
                <SlidersIcon size={18} /> Rules
              </Button>
            )}
            {can(P.VISIT_MANAGE) && (
              <ButtonLink to="/visits/travel-plans" variant="secondary">
                <UploadIcon size={18} /> Upload travel plans
              </ButtonLink>
            )}
            {can(P.VISIT_MANAGE) && (
              <Button onClick={() => setScheduling(true)}>
                <PlusIcon size={18} /> Schedule visit
              </Button>
            )}
          </>
        }
      />

      <div className="flex flex-wrap items-center gap-2.5">
        <div className="flex rounded-control border border-line bg-surface p-1 shadow-xs">
          {['day', 'week'].map((key) => (
            <button
              key={key}
              type="button"
              aria-pressed={view === key}
              onClick={() => setParam({ view: key === 'day' ? null : key })}
              className={cn(
                'h-9 cursor-pointer rounded-[0.65rem] px-4 text-sm font-semibold capitalize transition-colors',
                view === key ? 'bg-accent text-white' : 'text-ink-3 hover:text-ink',
                focusRing,
              )}
            >
              {key}
            </button>
          ))}
        </div>
        <div className="flex items-center rounded-control border border-line bg-surface shadow-xs">
          <button type="button" onClick={() => step(-1)} aria-label="Earlier" className={cn('flex size-11 cursor-pointer items-center justify-center text-ink-2 hover:text-ink', focusRing)}>
            <ChevronLeftIcon size={18} />
          </button>
          <label className="relative flex h-11 items-center gap-2 px-2 text-sm font-semibold">
            <CalendarIcon size={16} className="text-muted" />
            {view === 'week' ? `${shortDay(from)} – ${shortDay(to)}` : dayLabel(day, today)}
            <input
              type="date"
              value={day}
              onChange={(event) => event.target.value && setParam({ day: event.target.value })}
              className="absolute inset-0 cursor-pointer opacity-0"
              aria-label="Pick a day"
            />
          </label>
          <button type="button" onClick={() => step(1)} aria-label="Later" className={cn('flex size-11 cursor-pointer items-center justify-center text-ink-2 hover:text-ink', focusRing)}>
            <ChevronRightIcon size={18} />
          </button>
        </div>
        {day !== today && (
          <Button variant="ghost" size="sm" onClick={() => setParam({ day: null })}>
            Today
          </Button>
        )}
        <div className="ml-auto flex flex-wrap gap-2">
          {!ownOnly && (
            <SearchSelect
              variant="filter"
              label="Field executive"
              value={person}
              onChange={(next) => setParam({ person: next })}
              options={(people.data ?? []).map((item) => ({ value: item.id, label: item.name, hint: item.team?.name }))}
              emptyLabel="Everyone"
              searchPlaceholder="Find a person"
              minWidth={280}
              highlight
              wrapperClassName="w-52"
            />
          )}
          <Select variant="filter" value={status} onChange={(event) => setParam({ status: event.target.value })} aria-label="Status">
            <option value="">All statuses</option>
            {(config?.visitStatuses ?? []).map((item) => (
              <option key={item.key} value={item.key}>{item.label}</option>
            ))}
          </Select>
          <Select variant="filter" value={flag} onChange={(event) => setParam({ flag: event.target.value })} aria-label="Flags">
            <option value="">No flag filter</option>
            <option value="far">Checked in far away</option>
            <option value="new_location">Shop location set at check-in</option>
          </Select>
        </div>
      </div>

      <SummaryTiles summary={data?.summary} onFlag={(value) => setParam({ flag: value })} />

      {visits.isError ? (
        <div className={panel}>
          <EmptyState icon={AlertIcon} tone="rose" title="Can’t load visits" description={visits.error.message} />
        </div>
      ) : !data ? (
        <div className="flex flex-col gap-3">
          <Skeleton className="h-40 rounded-2xl" />
          <Skeleton className="h-40 rounded-2xl" />
        </div>
      ) : data.visits.length === 0 ? (
        <div className={panel}>
          <EmptyState
            icon={CalendarIcon}
            title={view === 'week' ? 'No visits this week' : `No visits ${day === today ? 'today' : 'on this day'}`}
            description="Visits appear here from approved beat plans, and when someone adds one."
            action={
              can(P.VISIT_MANAGE) && (
                <Button onClick={() => setScheduling(true)}>
                  <PlusIcon size={18} /> Schedule a visit
                </Button>
              )
            }
          />
        </div>
      ) : view === 'week' ? (
        <WeekGrid visits={data.visits} from={from} today={today} onOpenDay={(value, personId) => setParam({ view: null, day: value, person: personId })} />
      ) : (
        <DayByPerson visits={data.visits} onOpen={setOpenId} />
      )}
      {data?.truncated && <p className="text-center text-[0.8125rem] text-muted">Showing the first 500 visits. Pick one person to see the rest.</p>}

      <VisitDrawer visitId={openId} onClose={() => setOpenId(null)} />
      {scheduling && <ScheduleVisitDialog open onClose={() => setScheduling(false)} initial={{ assignedTo: person, plannedDate: day }} />}
      {rules && <VisitRulesDialog open onClose={() => setRules(false)} />}
    </div>
  )
}

function Tile({ icon: Icon, label, value, hint, tone, onClick, active }) {
  const Tag = onClick ? 'button' : 'div'
  return (
    <Tag
      type={onClick ? 'button' : undefined}
      onClick={onClick}
      className={cn(
        'flex min-w-0 items-center gap-3 rounded-card border border-line bg-surface p-4 text-left shadow-card',
        onClick && 'cursor-pointer transition-colors hover:border-focus',
        active && 'border-focus ring-3 ring-focus-ring',
        focusRing,
      )}
    >
      <span className={cn('flex size-10 flex-none items-center justify-center rounded-xl', tone)}>
        <Icon size={20} />
      </span>
      <span className="flex min-w-0 flex-col">
        <span className="text-xl leading-tight font-bold tabular-nums">{value ?? '—'}</span>
        <span className="truncate text-[0.78125rem] text-muted">{label}</span>
        {hint && <span className="truncate text-[0.6875rem] text-muted">{hint}</span>}
      </span>
    </Tag>
  )
}

function SummaryTiles({ summary, onFlag }) {
  const [params] = useSearchParams()
  const flag = params.get('flag')
  return (
    <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-6">
      <Tile icon={StoreIcon} label="Visits" value={summary?.total} hint={summary ? `${summary.people} ${summary.people === 1 ? 'person' : 'people'}` : null} tone="bg-accent-tint text-accent-ink" />
      <Tile
        icon={CheckCircleIcon}
        label="Done"
        value={summary?.completed}
        hint={summary?.doneRate !== null && summary?.doneRate !== undefined ? `${summary.doneRate}% of due visits` : null}
        tone="bg-mint text-mint-ink"
      />
      <Tile icon={MapPinIcon} label="At a shop now" value={summary?.inProgress} tone="bg-sun text-sun-ink" />
      <Tile icon={XCircleIcon} label="Missed" value={summary?.missed} tone="bg-rose text-rose-ink" />
      <Tile
        icon={AlertIcon}
        label="Checked in far away"
        value={summary?.far}
        tone="bg-peach text-peach-ink"
        onClick={() => onFlag(flag === 'far' ? null : 'far')}
        active={flag === 'far'}
      />
      <Tile
        icon={TimerIcon}
        label="Avg time at a shop"
        value={summary?.avgMinutes !== null && summary?.avgMinutes !== undefined ? formatMinutes(summary.avgMinutes) : '—'}
        hint={summary?.short ? `${summary.short} short visit${summary.short === 1 ? '' : 's'}` : null}
        tone="bg-lavender text-lavender-ink"
      />
    </div>
  )
}

function groupByPerson(visits) {
  const groups = new Map()
  for (const visit of visits) {
    const key = visit.assignedTo?.id ?? 'unknown'
    if (!groups.has(key)) groups.set(key, { person: visit.assignedTo, visits: [] })
    groups.get(key).visits.push(visit)
  }
  return [...groups.values()].sort((a, b) => (a.person?.name ?? '').localeCompare(b.person?.name ?? ''))
}

function DayByPerson({ visits, onOpen }) {
  const groups = useMemo(() => groupByPerson(visits), [visits])
  // grid-cols-1 is minmax(0, 1fr): each card stays as wide as the screen and long names truncate.
  return (
    <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
      {groups.map(({ person, visits: theirs }) => {
        const live = theirs.filter((visit) => visit.status !== 'cancelled')
        const done = live.filter((visit) => visit.status === 'completed').length
        const missed = live.filter((visit) => visit.status === 'missed').length
        const share = live.length ? Math.round((done / live.length) * 100) : 0
        let number = 0
        return (
          <section key={person?.id ?? 'unknown'} className={cn(panel, 'flex flex-col p-2')}>
            <header className="flex items-center gap-3 px-3 pt-2.5 pb-3">
              <span className="flex size-10 flex-none items-center justify-center rounded-full bg-lavender text-[0.8125rem] font-bold text-lavender-ink">
                {initials(person?.name)}
              </span>
              <div className="flex min-w-0 flex-1 flex-col gap-1.5">
                <div className="flex items-baseline justify-between gap-2">
                  <span className="truncate font-bold">{person?.name}</span>
                  <span className="flex-none text-[0.8125rem] text-muted">
                    {done}/{live.length} done{missed ? ` · ${missed} missed` : ''}
                  </span>
                </div>
                <div className="h-1.5 overflow-hidden rounded-full bg-page">
                  <div className="h-full rounded-full bg-mint-solid transition-[width] duration-500" style={{ width: `${share}%` }} />
                </div>
              </div>
            </header>
            <ol className="flex flex-col">
              {theirs.map((visit) => {
                const cancelled = visit.status === 'cancelled'
                if (!cancelled) number += 1
                return (
                  <li key={visit.id}>
                    <button
                      type="button"
                      onClick={() => onOpen(visit.id)}
                      className={cn('flex w-full cursor-pointer items-center gap-3 rounded-xl px-3 py-2.5 text-left transition-colors hover:bg-page', cancelled && 'opacity-55', focusRing)}
                    >
                      {cancelled ? <span className="size-8 flex-none rounded-full border-2 border-dashed border-line" /> : <StopBubble number={number} status={visit.status} />}
                      <span className="flex min-w-0 flex-1 flex-col">
                        <span className={cn('truncate font-semibold', cancelled && 'line-through')}>{visit.dealer.name}</span>
                        <span className="flex flex-wrap items-center gap-x-2 truncate text-[0.78125rem] text-muted">
                          <NewStoreTag dealer={visit.dealer} />
                          {visit.checkIn ? (
                            <>
                              <span>
                                {clockTime(visit.checkIn.at)}
                                {visit.checkOut ? ` – ${clockTime(visit.checkOut.at)}` : ''}
                              </span>
                              {visit.minutes !== null && <span className={visit.short ? 'font-semibold text-sun-ink' : ''}>{formatMinutes(visit.minutes)}</span>}
                              {visit.checkIn.far && <span className="font-semibold text-peach-ink">{formatDistance(visit.checkIn.distanceM)} away</span>}
                              {visit.checkIn.setShopLocation && <span className="font-semibold text-sky-ink">New location</span>}
                            </>
                          ) : (
                            <span>{cancelled ? visit.cancelledReason : placeLine(visit.dealer)}</span>
                          )}
                        </span>
                      </span>
                      {(visit.feedback?.said || visit.feedback?.needs) && <NoteIcon size={16} className="flex-none text-muted" aria-label="Has feedback" />}
                      {visit.checkIn?.photoId && <PhotoImage photoId={visit.checkIn.photoId} className="size-9 flex-none rounded-lg" />}
                      <VisitStatusPill status={visit.status} />
                    </button>
                  </li>
                )
              })}
            </ol>
          </section>
        )
      })}
    </div>
  )
}

function WeekGrid({ visits, from, today, onOpenDay }) {
  const days = Array.from({ length: 7 }, (_, index) => addDays(from, index))
  const groups = useMemo(() => groupByPerson(visits), [visits])
  return (
    <section className={cn(panel, 'overflow-x-auto p-2')}>
      <table className="w-full min-w-[46rem] border-separate border-spacing-1.5 text-left">
        <thead>
          <tr>
            <th className="w-44 px-2 text-[0.75rem] font-semibold text-muted">Person</th>
            {days.map((value) => (
              <th key={value} className={cn('px-2 text-center text-[0.75rem] font-semibold', value === today ? 'text-accent-ink' : 'text-muted')}>
                {shortDay(value).replace(/ \w+$/, '')}
              </th>
            ))}
            <th className="px-2 text-center text-[0.75rem] font-semibold text-muted">Week</th>
          </tr>
        </thead>
        <tbody>
          {groups.map(({ person, visits: theirs }) => {
            const live = theirs.filter((visit) => visit.status !== 'cancelled')
            const doneWeek = live.filter((visit) => visit.status === 'completed').length
            return (
              <tr key={person?.id}>
                <th className="truncate px-2 text-sm font-semibold">{person?.name}</th>
                {days.map((value) => {
                  const dayVisits = live.filter((visit) => visit.plannedDate === value)
                  if (dayVisits.length === 0) return <td key={value} className="h-14 rounded-xl bg-page/60" />
                  const done = dayVisits.filter((visit) => visit.status === 'completed').length
                  const missed = dayVisits.filter((visit) => visit.status === 'missed').length
                  const tone = done === dayVisits.length ? 'bg-mint text-mint-ink' : missed > 0 ? 'bg-rose text-rose-ink' : value > today ? 'bg-sky text-sky-ink' : 'bg-sun text-sun-ink'
                  return (
                    <td key={value} className="h-14 p-0">
                      <button
                        type="button"
                        onClick={() => onOpenDay(value, person?.id)}
                        className={cn('flex h-full w-full cursor-pointer flex-col items-center justify-center gap-1 rounded-xl transition-transform hover:scale-[1.04]', tone, focusRing)}
                        aria-label={`${person?.name}, ${shortDay(value)}: ${done} of ${dayVisits.length} done`}
                      >
                        <span className="text-sm font-bold tabular-nums">
                          {done}/{dayVisits.length}
                        </span>
                        <span className="flex gap-0.5">
                          {dayVisits.slice(0, 8).map((visit) => (
                            <span key={visit.id} className={cn('size-1.5 rounded-full', STATUS_DOT[visit.status])} />
                          ))}
                        </span>
                      </button>
                    </td>
                  )
                })}
                <td className="px-2 text-center text-sm font-bold tabular-nums">
                  {doneWeek}/{live.length}
                </td>
              </tr>
            )
          })}
        </tbody>
      </table>
    </section>
  )
}
