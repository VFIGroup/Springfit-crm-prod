import { useMemo, useState } from 'react'
import { useSearchParams } from 'react-router'
import { useTeamMap } from '../../api/visits'
import { PageHeader } from '../../components/PageHeader'
import { SearchField } from '../../components/SearchField'
import { AlertIcon, CalendarIcon, ChevronLeftIcon, ChevronRightIcon, MapIcon, RouteIcon, StoreIcon } from '../../components/icons'
import { LiveDot } from '../../components/LiveDot'
import { EmptyState } from '../../components/ui/EmptyState'
import { Skeleton } from '../../components/ui/Skeleton'
import { cn } from '../../lib/cn'
import { formatRelativeTime } from '../../lib/format'
import { focusRing } from '../../lib/styles'
import { MapView } from './MapView'
import { VisitDrawer } from './VisitDrawer'
import { addDays, clockTime, dayLabel, hasLocation, initials, useVisitLookups } from './visitFormat'

const PERSON_TONES = ['lavender', 'mint', 'peach', 'sky', 'rose', 'sun']
const PERSON_FILL = {
  lavender: 'bg-lavender-solid',
  mint: 'bg-mint-solid',
  peach: 'bg-peach-solid',
  sky: 'bg-sky-solid',
  rose: 'bg-rose-solid',
  sun: 'bg-sun-solid',
}

function personState(person, isToday) {
  const day = person.workDay
  if (!day) return { label: 'Not started', dot: 'bg-muted', live: false }
  if (day.end) return { label: `Day ended ${clockTime(day.end.at)}${day.end.auto ? ' (auto)' : ''}`, dot: 'bg-neutral-solid', live: false }
  if (!isToday) return { label: 'Day left open', dot: 'bg-sun-solid', live: false }
  const atShop = person.visits.find((visit) => visit.status === 'in_progress')
  const seen = day.lastPing?.at ? formatRelativeTime(day.lastPing.at) : `since ${clockTime(day.start.at)}`
  if (atShop) return { label: `At ${atShop.dealer.name}`, dot: 'bg-sun-solid', live: true, seen }
  return { label: 'On the road', dot: 'bg-mint-solid', live: true, seen }
}

/** Where the field team is: each person's trail, shops and last position, for a day. */
export function TeamMapPage() {
  const { today } = useVisitLookups()
  const [params, setParams] = useSearchParams()
  const day = params.get('day') ?? today
  const isToday = day === today
  const map = useTeamMap({ day }, { live: isToday })
  const [selected, setSelected] = useState(null)
  const [openVisit, setOpenVisit] = useState(null)
  const [query, setQuery] = useState('')
  const people = useMemo(() => map.data?.people ?? [], [map.data])

  const toneOf = useMemo(() => {
    const tones = new Map(people.map((person, index) => [person.id, PERSON_TONES[index % PERSON_TONES.length]]))
    return (id) => tones.get(id) ?? 'lavender'
  }, [people])

  const shown = selected ? people.filter((person) => person.id === selected) : people
  const needle = query.trim().toLowerCase()
  const listed = needle ? people.filter((person) => person.name.toLowerCase().includes(needle) || (person.team?.name ?? '').toLowerCase().includes(needle)) : people

  const { markers, lines } = useMemo(() => {
    const pins = []
    const trails = []
    for (const person of shown) {
      const tone = toneOf(person.id)
      if (person.trail.length > 1) trails.push({ id: `trail-${person.id}`, tone, points: person.trail, faded: Boolean(selected) && selected !== person.id })
      let number = 0
      for (const visit of person.visits) {
        number += 1
        if (!hasLocation(visit.dealer)) continue
        pins.push({
          id: visit.id,
          lat: visit.dealer.lat,
          lng: visit.dealer.lng,
          label: number,
          tone: visit.status,
          title: `${visit.dealer.name} · ${person.name}`,
          onClick: () => setOpenVisit(visit.id),
        })
      }
      const last = person.workDay?.lastPing ?? person.workDay?.start
      if (last?.lat !== null && last?.lat !== undefined) {
        pins.push({
          id: `person-${person.id}`,
          kind: 'person',
          tone,
          lat: last.lat,
          lng: last.lng,
          label: initials(person.name),
          title: `${person.name} · ${clockTime(last.at)}`,
          selected: selected === person.id,
          onClick: () => setSelected((current) => (current === person.id ? null : person.id)),
        })
      }
    }
    return { markers: pins, lines: trails }
  }, [shown, selected, toneOf])

  const setDay = (value) =>
    setParams(
      (current) => {
        const next = new URLSearchParams(current)
        if (!value || value === today) next.delete('day')
        else next.set('day', value)
        return next
      },
      { replace: true },
    )

  const working = people.filter((person) => person.workDay && !person.workDay.end).length

  return (
    <div data-layout="fill" className="flex min-h-0 flex-col gap-4 lg:h-full">
      <PageHeader
        title="Team map"
        compact
        eyebrow={isToday ? `${working} of ${people.length} on the road now · refreshes every minute` : `Replay of ${dayLabel(day, today)}`}
        actions={
          <div className="flex items-center rounded-control border border-line bg-surface shadow-xs">
            <button type="button" onClick={() => setDay(addDays(day, -1))} aria-label="Day before" className={cn('flex size-11 cursor-pointer items-center justify-center text-ink-2 hover:text-ink', focusRing)}>
              <ChevronLeftIcon size={18} />
            </button>
            <label className="relative flex h-11 items-center gap-2 px-2 text-sm font-semibold">
              <CalendarIcon size={16} className="text-muted" />
              {dayLabel(day, today)}
              <input type="date" max={today} value={day} onChange={(event) => setDay(event.target.value)} className="absolute inset-0 cursor-pointer opacity-0" aria-label="Pick a day" />
            </label>
            <button
              type="button"
              disabled={isToday}
              onClick={() => setDay(addDays(day, 1))}
              aria-label="Day after"
              className={cn('flex size-11 cursor-pointer items-center justify-center text-ink-2 hover:text-ink disabled:opacity-30', focusRing)}
            >
              <ChevronRightIcon size={18} />
            </button>
          </div>
        }
      />

      {map.isError ? (
        <div className="rounded-2xl border border-line bg-surface shadow-card">
          <EmptyState icon={AlertIcon} tone="rose" title="Can’t load the map" description={map.error.message} />
        </div>
      ) : (
        <div className="grid min-h-0 flex-1 gap-4 lg:grid-cols-[20rem_minmax(0,1fr)]">
          <aside className="flex min-h-0 flex-col rounded-2xl border border-line bg-surface shadow-card">
            <div className="flex items-center justify-between border-b border-line px-4 py-3">
              <span className="text-sm font-bold">Field team</span>
              {selected && (
                <button type="button" onClick={() => setSelected(null)} className={cn('rounded text-[0.8125rem] font-semibold text-accent-ink hover:underline', focusRing)}>
                  Show everyone
                </button>
              )}
            </div>
            {people.length > 8 && (
              <div className="border-b border-line-soft px-3 py-2.5">
                <SearchField
                  label="Find a person"
                  placeholder={`Find a person (${people.length})`}
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                  className="h-9.5 max-w-none flex-none basis-auto gap-2 px-3 [&_input]:text-[0.8125rem]"
                />
              </div>
            )}
            <ul className="flex min-h-0 flex-col gap-1 overflow-y-auto p-2 max-lg:max-h-80">
              {!map.data
                ? Array.from({ length: 4 }, (_, index) => <Skeleton key={index} className="m-1 h-16 rounded-xl" />)
                : people.length === 0
                  ? <li className="px-3 py-8 text-center text-sm text-muted">No field executives in your teams yet. Give people the Field Sales Executive role.</li>
                  : listed.length === 0
                    ? <li className="px-3 py-8 text-center text-sm text-muted">Nobody matches “{query.trim()}”.</li>
                    : listed.map((person) => {
                      const state = personState(person, isToday)
                      const live = person.stats.total
                      const share = live ? Math.round((person.stats.completed / live) * 100) : 0
                      const tone = toneOf(person.id)
                      return (
                        <li key={person.id}>
                          <button
                            type="button"
                            aria-pressed={selected === person.id}
                            onClick={() => setSelected((current) => (current === person.id ? null : person.id))}
                            className={cn(
                              'flex w-full cursor-pointer items-start gap-3 rounded-xl p-2.5 text-left transition-colors hover:bg-page',
                              selected === person.id && 'bg-accent-tint hover:bg-accent-tint',
                              focusRing,
                            )}
                          >
                            <span className={cn('relative flex size-10 flex-none items-center justify-center rounded-full text-[0.8125rem] font-bold text-white', PERSON_FILL[tone])}>
                              {initials(person.name)}
                              <span className={cn('absolute -right-0.5 -bottom-0.5 size-3 rounded-full ring-2 ring-surface', state.dot)} />
                            </span>
                            <span className="flex min-w-0 flex-1 flex-col gap-1">
                              <span className="flex items-center justify-between gap-2">
                                <span className="truncate font-semibold">{person.name}</span>
                                <span className="flex-none text-[0.75rem] font-semibold text-ink-2 tabular-nums">
                                  {person.stats.completed}/{live}
                                </span>
                              </span>
                              <span className="flex items-center gap-1.5 truncate text-[0.75rem] text-muted">
                                {state.live && <LiveDot />}
                                <span className="truncate">{state.label}</span>
                              </span>
                              <span className="h-1.5 overflow-hidden rounded-full bg-page">
                                <span className="block h-full rounded-full bg-mint-solid" style={{ width: `${share}%` }} />
                              </span>
                              <span className="flex gap-3 text-[0.6875rem] text-muted">
                                {person.workDay && (
                                  <span className="flex items-center gap-1">
                                    <RouteIcon size={12} /> {person.workDay.distanceKm} km
                                  </span>
                                )}
                                {state.seen && <span>Seen {state.seen}</span>}
                                {person.stats.missed > 0 && <span className="font-semibold text-rose-ink">{person.stats.missed} missed</span>}
                              </span>
                            </span>
                          </button>
                        </li>
                      )
                    })}
            </ul>
          </aside>
          <div className="relative min-h-[26rem] lg:min-h-0">
            <MapView cooperative={false} markers={markers} lines={lines} fitKey={`${day}:${selected ?? 'all'}:${people.length}`} className="absolute inset-0 h-full" ariaLabel="Map of the field team" />
            {map.data && markers.length === 0 && (
              <div className="pointer-events-none absolute inset-0 flex items-center justify-center p-6">
                <div className="flex max-w-sm flex-col items-center gap-2 rounded-2xl bg-surface/95 p-5 text-center shadow-card">
                  <MapIcon size={28} className="text-muted" />
                  <span className="font-semibold">Nothing to show on the map yet</span>
                  <span className="text-[0.8125rem] text-muted">People appear once they start their day; shops appear once they have a saved location.</span>
                </div>
              </div>
            )}
            <Legend />
          </div>
        </div>
      )}
      <VisitDrawer visitId={openVisit} onClose={() => setOpenVisit(null)} />
    </div>
  )
}

function Legend() {
  const items = [
    { label: 'Planned', dot: 'bg-accent' },
    { label: 'At the shop', dot: 'bg-sun-solid' },
    { label: 'Done', dot: 'bg-mint-solid' },
    { label: 'Missed', dot: 'bg-rose-solid' },
  ]
  return (
    <div className="absolute bottom-6 left-3 z-[500] flex flex-wrap items-center gap-3 rounded-xl bg-surface/95 px-3 py-2 text-[0.71875rem] font-medium shadow-card">
      <StoreIcon size={14} className="text-muted" />
      {items.map((item) => (
        <span key={item.label} className="flex items-center gap-1.5">
          <span className={cn('size-2.5 rounded-full', item.dot)} /> {item.label}
        </span>
      ))}
    </div>
  )
}
