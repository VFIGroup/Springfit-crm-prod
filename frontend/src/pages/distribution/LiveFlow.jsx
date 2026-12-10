import { useCallback, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState } from 'react'
import { InboxIcon, UsersIcon } from '../../components/icons'
import { Avatar } from '../../components/ui/Avatar'
import { Pill } from '../../components/ui/Pill'
import { cn } from '../../lib/cn'
import { toneFor } from '../leads/leadFormat'
import { methodLabel, QUEUE_REASONS, sourceStyle } from './distributionFormat'

const MAX_FLYING = 8 // more than this at once: skip the flight, just flash the target
const PARK_LIVE_MS = 3500 // how long a lead waits at its brand for the assignment event
const MAX_AVATARS = 16
const SOURCE_COLORS = {
  meta: '#6E6BE8',
  google: '#F0A06A',
  website: '#4FB394',
  ivr: '#2563A8',
  manual: '#6B6A80',
}

function usePrefersMotion() {
  const query = '(prefers-reduced-motion: no-preference) and (min-width: 1024px)'
  const [ok, setOk] = useState(() => window.matchMedia(query).matches)
  useEffect(() => {
    const media = window.matchMedia(query)
    const onChange = () => setOk(media.matches)
    media.addEventListener('change', onChange)
    return () => media.removeEventListener('change', onChange)
  }, [])
  return ok
}

/** Smooth horizontal S-curve between two points. */
const curve = (a, b) => {
  const dx = Math.max(40, (b.x - a.x) * 0.5)
  return `M ${a.x} ${a.y} C ${a.x + dx} ${a.y}, ${b.x - dx} ${b.y}, ${b.x} ${b.y}`
}

function SourceNode({ source, nodeRef }) {
  const style = sourceStyle(source.key)
  return (
    <div
      ref={nodeRef}
      className="relative z-10 flex items-center gap-2.5 rounded-control border border-line bg-surface px-3 py-2.5 shadow-xs"
    >
      <span className={cn('size-2.5 flex-none rounded-full', style.dot)} />
      <span className="min-w-0 flex-1 truncate text-[0.8125rem] font-semibold">{source.label}</span>
      <span className="text-xs font-semibold text-muted tabular-nums" title="Received today">
        {source.receivedToday}
      </span>
    </div>
  )
}

function BrandNode({ brand, team, routing, nodeRef }) {
  return (
    <div
      ref={nodeRef}
      className={cn(
        'relative z-10 flex flex-col gap-1 rounded-control border bg-surface px-3.5 py-2.5 shadow-xs transition-colors',
        routing > 0 ? 'border-focus' : 'border-line',
      )}
    >
      <div className="flex items-center justify-between gap-2">
        <span className="truncate text-[0.875rem] font-bold">{brand.label}</span>
        {routing > 0 && (
          <span className="flex items-center gap-1 text-[0.6875rem] font-bold text-accent">
            <span className="size-1.5 animate-pulse rounded-full bg-accent" />
            routing
          </span>
        )}
      </div>
      <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[0.71875rem] text-muted">
        {team ? (
          <span className="truncate">→ {team.name}</span>
        ) : (
          <span className="font-semibold text-rose-ink">No team</span>
        )}
        <span className="tabular-nums">· {brand.assignedToday} today</span>
        {brand.waiting > 0 && (
          <span className="font-semibold text-sun-ink tabular-nums">· {brand.waiting} waiting</span>
        )}
      </div>
    </div>
  )
}

function TeamLane({ team, setRef }) {
  const rotation = team.members
    .filter((member) => member.position !== null)
    .sort((a, b) => a.position - b.position)
  const others = team.members.filter((member) => member.position === null)
  const shown = [...rotation, ...others].slice(0, MAX_AVATARS)
  const hidden = team.members.length - shown.length

  return (
    <div
      ref={setRef(`team:${team.id}`)}
      className="relative z-10 flex flex-col gap-2.5 rounded-control border border-line bg-surface px-3.5 py-3 shadow-xs"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <span className="truncate text-[0.875rem] font-bold">{team.name}</span>
          <Pill tone="lavender" size="sm" className="px-2 py-0.5">
            {methodLabel(team.method)}
          </Pill>
        </div>
        <span className="text-xs text-muted tabular-nums">
          {team.available}/{team.members.length} available
        </span>
      </div>
      {team.members.length === 0 ? (
        <p className="flex items-center gap-2 text-xs text-muted">
          <UsersIcon size={14} /> Nobody in this team yet
        </p>
      ) : (
        <div className="flex flex-wrap gap-x-2 gap-y-2.5">
          {shown.map((member) => {
            const out = member.position === null
            return (
              <span
                key={member.id}
                ref={setRef(`member:${member.id}`)}
                title={`${member.name} · ${member.assignedToday} today · ${member.open} open${
                  !member.canTakeLeads ? ' · not eligible' : !member.inRotation ? ' · paused' : member.atCap ? ' · at limit' : ''
                }`}
                className={cn('relative flex flex-col items-center gap-1', out && 'opacity-40 grayscale')}
              >
                <span
                  className={cn(
                    'relative rounded-full',
                    member.isNext && 'ring-2 ring-accent ring-offset-2 ring-offset-surface',
                  )}
                >
                  <Avatar name={member.name} tone={toneFor(member.id)} size="sm" />
                  {member.assignedToday > 0 && (
                    <span className="absolute -top-1.5 -right-1.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-ink px-1 text-[0.625rem] font-bold text-white tabular-nums">
                      {member.assignedToday}
                    </span>
                  )}
                </span>
                <span
                  className={cn(
                    'max-w-14 truncate text-[0.65625rem]',
                    member.isNext ? 'font-bold text-accent' : 'text-muted',
                  )}
                >
                  {member.isNext ? 'Next' : member.name.split(' ')[0]}
                </span>
              </span>
            )
          })}
          {hidden > 0 && (
            <span className="flex size-8.5 items-center justify-center rounded-full bg-page text-[0.6875rem] font-bold text-muted">
              +{hidden}
            </span>
          )}
        </div>
      )}
    </div>
  )
}

function WaitingTray({ overview, nodeRef }) {
  const reasons = {}
  for (const brand of overview.brands) {
    for (const [reason, count] of Object.entries(brand.waitingReasons ?? {})) {
      reasons[reason] = (reasons[reason] ?? 0) + count
    }
  }
  const off = overview.status === 'off'
  return (
    <div
      ref={nodeRef}
      className="relative z-10 flex flex-col gap-2 rounded-control border border-dashed border-field-line bg-page/70 px-3.5 py-3"
    >
      <div className="flex items-center justify-between gap-2">
        <span className="flex items-center gap-2 text-[0.875rem] font-bold">
          <InboxIcon size={16} className="text-muted" /> Waiting
        </span>
        <span className="text-lg font-bold tabular-nums">{overview.today.waiting}</span>
      </div>
      <p className="text-xs text-muted">
        {off
          ? 'Distribution is off: new leads wait here for manual assignment.'
          : overview.status === 'outside_hours'
            ? 'Outside office hours: these go out when the next shift starts.'
            : 'Leads that couldn’t be placed yet. They are retried automatically.'}
      </p>
      {Object.keys(reasons).length > 0 && (
        <div className="flex flex-wrap gap-1.5">
          {Object.entries(reasons).map(([reason, count]) => (
            <Pill key={reason} tone={QUEUE_REASONS[reason]?.tone ?? 'neutral'} size="sm" className="px-2 py-0.5">
              {QUEUE_REASONS[reason]?.short ?? reason} · {count}
            </Pill>
          ))}
        </div>
      )}
    </div>
  )
}

/**
 * The live flow: sources → brands → team members. Each lead is a chip that glides along the
 * connectors to the person who got it (or into Waiting). Chips are plain DOM elements animated
 * with the Web Animations API, so a busy stream never re-renders React.
 *
 * Parent pushes stream events with ref.current.push(event).
 */
export function LiveFlow({ overview, ref }) {
  const containerRef = useRef(null)
  const overlayRef = useRef(null)
  const nodes = useRef(new Map())
  const parked = useRef(new Map()) // leadId -> { brand, timer }: at its brand, waiting for a decision
  const arriving = useRef(new Map()) // leadId -> decision that came in while it was still flying in
  const flying = useRef(0)
  const statusRef = useRef(overview.status)
  const motion = usePrefersMotion()
  const [routing, setRouting] = useState({}) // brand -> number of leads being routed
  const [lines, setLines] = useState([])

  useEffect(() => {
    statusRef.current = overview.status
  }, [overview.status])

  const setRef = useCallback(
    (key) => (element) => {
      if (element) nodes.current.set(key, element)
      else nodes.current.delete(key)
    },
    [],
  )

  const teamFor = useCallback(
    (brandKey) => {
      const teamId = overview.brands.find((brand) => brand.key === brandKey)?.teamId
      return overview.teams.find((team) => team.id === teamId) ?? null
    },
    [overview.brands, overview.teams],
  )

  /** A node's edge point in the overlay's coordinates. side: 'left' | 'right' | 'center' */
  const point = useCallback((key, side = 'center') => {
    const element = nodes.current.get(key)
    const overlay = overlayRef.current
    if (!element || !overlay) return null
    const box = element.getBoundingClientRect()
    const origin = overlay.getBoundingClientRect()
    const x = side === 'left' ? box.left : side === 'right' ? box.right : box.left + box.width / 2
    return { x: x - origin.left, y: box.top + box.height / 2 - origin.top }
  }, [])

  // Connector lines, re-measured whenever the layout changes size.
  useLayoutEffect(() => {
    const container = containerRef.current
    if (!container) return undefined
    function measure() {
      const next = []
      for (const brand of overview.brands) {
        const brandIn = point(`brand:${brand.key}`, 'left')
        const brandOut = point(`brand:${brand.key}`, 'right')
        if (!brandIn || !brandOut) continue
        for (const source of overview.sources) {
          const from = point(`source:${source.key}`, 'right')
          if (from) next.push({ id: `${source.key}-${brand.key}`, d: curve(from, brandIn), kind: 'in' })
        }
        const target = brand.teamId ? point(`team:${brand.teamId}`, 'left') : point('waiting', 'left')
        if (target) next.push({ id: `${brand.key}-out`, d: curve(brandOut, target), kind: brand.teamId ? 'out' : 'none' })
      }
      setLines(next)
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(container)
    return () => observer.disconnect()
  }, [overview.brands, overview.sources, overview.teams, point, motion])

  /** Pop a node (a person who just got a lead), with a floating "+N". */
  const pop = useCallback(
    (key, text = '+1') => {
      const element = nodes.current.get(key)
      if (!element) return
      const target = element.firstElementChild ?? element
      if (motion) {
        target.animate(
          [
            { transform: 'scale(1)', filter: 'drop-shadow(0 0 0 rgba(88,86,214,0))' },
            { transform: 'scale(1.22)', filter: 'drop-shadow(0 0 10px rgba(88,86,214,0.55))' },
            { transform: 'scale(1)', filter: 'drop-shadow(0 0 0 rgba(88,86,214,0))' },
          ],
          { duration: 650, easing: 'cubic-bezier(0.2, 0.8, 0.2, 1)' },
        )
      } else {
        target.animate([{ opacity: 1 }, { opacity: 0.4 }, { opacity: 1 }], { duration: 600 })
      }
      const at = point(key, 'center')
      const overlay = overlayRef.current
      if (!at || !overlay || !motion) return
      const badge = document.createElement('span')
      badge.textContent = text
      badge.className = 'absolute rounded-full bg-accent px-1.5 py-0.5 text-[0.6875rem] font-bold text-white shadow-accent'
      badge.style.left = `${at.x}px`
      badge.style.top = `${at.y - 18}px`
      overlay.appendChild(badge)
      badge
        .animate(
          [
            { transform: 'translate(-50%, 0) scale(0.6)', opacity: 0 },
            { transform: 'translate(-50%, -10px) scale(1)', opacity: 1, offset: 0.25 },
            { transform: 'translate(-50%, -26px) scale(1)', opacity: 0 },
          ],
          { duration: 1100, easing: 'ease-out' },
        )
        .finished.finally(() => badge.remove())
    },
    [motion, point],
  )

  /** A soft glow on a node (a brand receiving a lead). */
  const pulse = useCallback(
    (key) => {
      const element = nodes.current.get(key)
      if (!element || !motion) return
      element.animate(
        [
          { boxShadow: '0 0 0 0 rgba(88,86,214,0.35)' },
          { boxShadow: '0 0 0 8px rgba(88,86,214,0)' },
        ],
        { duration: 700, easing: 'ease-out' },
      )
    },
    [motion],
  )

  /** Flies a chip from one node to another; resolves when it lands. */
  const fly = useCallback(
    (lead, fromKey, fromSide, toKey, toSide, duration) => {
      const overlay = overlayRef.current
      const from = point(fromKey, fromSide)
      const to = point(toKey, toSide)
      if (!motion || !overlay || !from || !to || flying.current >= MAX_FLYING) return Promise.resolve()

      flying.current += 1
      const chip = document.createElement('span')
      chip.className =
        'absolute top-0 left-0 flex items-center gap-1.5 rounded-full border border-line bg-surface py-1 pr-2.5 pl-1.5 text-[0.71875rem] font-semibold whitespace-nowrap text-ink shadow-card'
      const dot = document.createElement('span')
      dot.className = 'size-2 rounded-full'
      dot.style.background = SOURCE_COLORS[lead.source] ?? SOURCE_COLORS.manual
      chip.append(dot, document.createTextNode(lead.label ?? 'New lead'))
      chip.style.offsetPath = `path("${curve(from, to)}")`
      chip.style.offsetRotate = '0deg'
      chip.style.offsetAnchor = 'center'
      overlay.appendChild(chip)

      return chip
        .animate(
          [
            { offsetDistance: '0%', opacity: 0, transform: 'scale(0.6)' },
            { offsetDistance: '8%', opacity: 1, transform: 'scale(1)', offset: 0.1 },
            { offsetDistance: '92%', opacity: 1, transform: 'scale(1)', offset: 0.88 },
            { offsetDistance: '100%', opacity: 0, transform: 'scale(0.5)' },
          ],
          { duration, easing: 'cubic-bezier(0.45, 0, 0.25, 1)', fill: 'forwards' },
        )
        .finished.catch(() => {})
        .finally(() => {
          chip.remove()
          flying.current -= 1
        })
    },
    [motion, point],
  )

  const bumpRouting = useCallback((brand, delta) => {
    setRouting((current) => ({ ...current, [brand]: Math.max(0, (current[brand] ?? 0) + delta) }))
  }, [])

  const unpark = useCallback(
    (leadId) => {
      const entry = parked.current.get(leadId)
      if (!entry) return null
      clearTimeout(entry.timer)
      parked.current.delete(leadId)
      bumpRouting(entry.brand, -1)
      return entry
    },
    [bumpRouting],
  )

  const toWaiting = useCallback(
    async (lead) => {
      await fly(lead, `brand:${lead.brand}`, 'right', 'waiting', 'left', 1000)
      pop('waiting', '+1')
    },
    [fly, pop],
  )

  /** Takes an assigned lead from its brand to the person (or their team card). */
  const deliver = useCallback(
    async ({ lead, assignee, team }) => {
      const memberKey = `member:${assignee.id}`
      const targetKey = nodes.current.has(memberKey) ? memberKey : `team:${team.id}`
      await fly(lead, `brand:${lead.brand}`, 'right', targetKey, targetKey === memberKey ? 'center' : 'left', 1100)
      pop(targetKey)
    },
    [fly, pop],
  )

  const handlers = useRef({})
  handlers.current = {
    async lead_received({ lead }) {
      arriving.current.set(lead.id, null)
      await fly(lead, `source:${lead.source}`, 'right', `brand:${lead.brand}`, 'left', 950)
      pulse(`brand:${lead.brand}`)
      const decision = arriving.current.get(lead.id)
      arriving.current.delete(lead.id)
      if (decision?.type === 'lead_assigned') return deliver(decision)
      if (decision?.type === 'lead_queued') return toWaiting(lead)

      // No decision yet: wait at the brand for it; without one in time, it goes to Waiting.
      const live = statusRef.current === 'live' && teamFor(lead.brand)
      const timer = setTimeout(
        () => {
          if (unpark(lead.id)) toWaiting(lead)
        },
        live ? PARK_LIVE_MS : 300,
      )
      parked.current.set(lead.id, { brand: lead.brand, timer })
      bumpRouting(lead.brand, 1)
      return undefined
    },
    async lead_assigned(event) {
      const { lead } = event
      if (arriving.current.has(lead.id)) {
        arriving.current.set(lead.id, event) // finished when it lands at the brand
        return
      }
      if (!unpark(lead.id)) {
        await fly(lead, `source:${lead.source}`, 'right', `brand:${lead.brand}`, 'left', 800)
        pulse(`brand:${lead.brand}`)
      }
      await deliver(event)
    },
    lead_queued({ leads = [] }) {
      leads.slice(0, 4).forEach((lead, index) => {
        if (arriving.current.has(lead.id)) {
          arriving.current.set(lead.id, { type: 'lead_queued' })
          return
        }
        unpark(lead.id)
        setTimeout(() => toWaiting(lead), index * 140)
      })
    },
    burst({ people = [] }) {
      for (const person of people) pop(`member:${person.id}`, `+${person.count}`)
    },
  }

  useImperativeHandle(
    ref,
    () => ({
      push(event) {
        handlers.current[event.type]?.(event)
      },
    }),
    [],
  )

  // Clear pending timers when leaving the page.
  useEffect(() => {
    const pending = parked.current
    return () => pending.forEach((entry) => clearTimeout(entry.timer))
  }, [])

  const brandsWithTeam = overview.brands
    .map((brand) => ({ brand, team: teamFor(brand.key) }))
  const lanes = brandsWithTeam.filter(({ team }) => team).map(({ team }) => team)
  const uniqueLanes = lanes.filter((team, index) => lanes.findIndex((item) => item.id === team.id) === index)

  return (
    <div ref={containerRef} className="relative">
      {/* Connectors */}
      <svg className="pointer-events-none absolute inset-0 hidden size-full lg:block" aria-hidden="true">
        <defs>
          <linearGradient id="flow-out" x1="0" x2="1">
            <stop offset="0%" stopColor="#8C8AF0" stopOpacity="0.55" />
            <stop offset="100%" stopColor="#8C8AF0" stopOpacity="0.2" />
          </linearGradient>
        </defs>
        {lines.map((line) => (
          <path
            key={line.id}
            d={line.d}
            fill="none"
            stroke={line.kind === 'in' ? '#E6E6EF' : line.kind === 'out' ? 'url(#flow-out)' : '#E6E6EF'}
            strokeWidth={line.kind === 'out' ? 2 : 1.25}
            strokeDasharray={line.kind === 'none' ? '4 5' : undefined}
          />
        ))}
      </svg>

      <div className="grid gap-6 lg:grid-cols-[minmax(9rem,0.75fr)_minmax(11rem,0.95fr)_minmax(18rem,2.2fr)] lg:gap-x-14">
        <section className="flex flex-col justify-center gap-2.5" aria-label="Incoming">
          <h3 className="text-[0.6875rem] font-bold tracking-wider text-muted uppercase">Incoming · today</h3>
          {overview.sources.map((source) => (
            <SourceNode key={source.key} source={source} nodeRef={setRef(`source:${source.key}`)} />
          ))}
        </section>

        <section className="flex flex-col justify-center gap-2.5" aria-label="Brands">
          <h3 className="text-[0.6875rem] font-bold tracking-wider text-muted uppercase">Brands</h3>
          {brandsWithTeam.map(({ brand, team }) => (
            <BrandNode
              key={brand.key}
              brand={brand}
              team={team}
              routing={routing[brand.key] ?? 0}
              nodeRef={setRef(`brand:${brand.key}`)}
            />
          ))}
        </section>

        <section className="flex flex-col justify-center gap-2.5" aria-label="Teams">
          <h3 className="text-[0.6875rem] font-bold tracking-wider text-muted uppercase">Teams · rotation order</h3>
          {uniqueLanes.length === 0 && (
            <p className="rounded-control border border-dashed border-field-line px-4 py-5 text-center text-[0.8125rem] text-muted">
              No team takes leads yet. Switch a team on in the Teams tab.
            </p>
          )}
          {uniqueLanes.map((team) => (
            <TeamLane key={team.id} team={team} setRef={setRef} />
          ))}
          <WaitingTray overview={overview} nodeRef={setRef('waiting')} />
        </section>
      </div>

      {/* Flying chips */}
      <div ref={overlayRef} className="pointer-events-none absolute inset-0 z-20 overflow-visible" aria-hidden="true" />
    </div>
  )
}
