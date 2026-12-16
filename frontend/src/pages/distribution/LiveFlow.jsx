import { useCallback, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState } from 'react'
import { Link } from 'react-router'
import {
  BoltIcon,
  ChatIcon,
  ChevronRightIcon,
  ClockIcon,
  FlaskIcon,
  GridIcon,
  HotelIcon,
  InboxIcon,
  LockIcon,
  MegaphoneIcon,
  PhoneIcon,
  SearchIcon,
  StoreIcon,
} from '../../components/icons'
import { cn } from '../../lib/cn'
import { focusRing } from '../../lib/styles'
import { brandColor, formatShift, SOURCE_INFO } from './distributionFormat'
import { TeamPeek } from './TeamPeek'

const MAX_FLYING = 10 // more than this at once: skip the flight, just flash the target
const PARK_MS = { live: 3500, dry_run: 2500 } // how long a lead waits at the router for a decision
const FAN = 9 // px between connectors where they meet the router

const SOURCE_LOOK = {
  website: { icon: GridIcon, color: '#4FB394' },
  meta: { icon: MegaphoneIcon, color: '#8B89F5' },
  ivr: { icon: PhoneIcon, color: '#5B9DF5' },
  google: { icon: SearchIcon, color: '#F5B68A' },
  whatsapp: { icon: ChatIcon, color: '#3CB878' },
  manual: { icon: StoreIcon, color: '#A5A4BC' },
}

const HUB_LOOK = {
  off: { icon: LockIcon, color: '#A5A4BC', title: 'Paused' },
  outside_hours: { icon: ClockIcon, color: '#F2B544', title: 'After hours' },
  dry_run: { icon: FlaskIcon, color: '#5B9DF5', title: 'Dry run' },
  live: { icon: BoltIcon, color: '#3CCFB0', title: 'Routing' },
}
const hubLook = (status) => HUB_LOOK[status] ?? HUB_LOOK.off

const count = (value) => (value ?? 0).toLocaleString('en-IN')
const firstName = (name = '') => name.trim().split(/\s+/)[0] || 'someone'

/** What the router and the header pill say for each status. */
function hubCopy({ status, nextShiftAt, agents }) {
  const resumes = nextShiftAt ? formatShift(nextShiftAt) : 'the next shift'
  switch (status) {
    case 'live':
      return { sub: `${agents.online} of ${agents.total} agents online`, pill: 'Live · routing new leads' }
    case 'outside_hours':
      return { sub: `Resumes ${resumes}`, pill: `After hours · holding until ${resumes}` }
    case 'dry_run':
      return { sub: 'Shows who would get each lead', pill: 'Dry run · nothing is assigned' }
    default:
      return { sub: 'Switch on to start', pill: 'Paused · holding new leads' }
  }
}

function waitingText({ waiting, settings, status }) {
  if (!settings.startFrom) return `${count(waiting.total)} waiting for an owner`
  if (status === 'live') return `${count(waiting.newHeld)} waiting to route · ${count(waiting.older)} older`
  return `${count(waiting.newHeld)} new held · ${count(waiting.older)} older waiting`
}

function teamLine(team, participating) {
  if (!team) return 'No team takes these leads'
  if (!participating) return team.autoAssign ? 'Not taking leads' : 'Auto-assign off'
  if (team.rotationSize === 0) return 'Nobody in rotation yet'
  return `${team.online} of ${team.rotationSize} online`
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
function curve(a, b) {
  const dx = Math.max(40, (b.x - a.x) * 0.5)
  return `M ${a.x} ${a.y} C ${a.x + dx} ${a.y}, ${b.x - dx} ${b.y}, ${b.x} ${b.y}`
}

function SourceCard({ source, nodeRef }) {
  const look = SOURCE_LOOK[source.key] ?? SOURCE_LOOK.manual
  const Icon = look.icon
  return (
    <div
      ref={nodeRef}
      className="relative z-10 flex items-center gap-3 rounded-2xl border border-white/[0.07] bg-white/[0.04] px-3.5 py-3 backdrop-blur-sm"
    >
      <span
        className="flex size-9 flex-none items-center justify-center rounded-xl"
        style={{ background: `${look.color}1F`, color: look.color }}
      >
        <Icon size={17} />
      </span>
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="truncate text-[0.84375rem] font-semibold text-white">{source.label}</span>
        <span className="truncate text-[0.71875rem] text-white/45">{source.sub}</span>
      </span>
      <span className="flex flex-col items-end">
        <span className="text-[0.9375rem] font-bold text-white tabular-nums">{count(source.receivedToday)}</span>
        <span className="text-[0.625rem] font-semibold tracking-wide text-white/35 uppercase">today</span>
      </span>
    </div>
  )
}

function Router({ overview, routing, setRef }) {
  const look = hubLook(overview.status)
  const Icon = look.icon
  const live = overview.status === 'live'
  const { sub } = hubCopy(overview)
  return (
    <div className="flex flex-col items-center gap-10">
      <div className="relative flex size-48 items-center justify-center">
        {/* Glow + slowly turning dotted ring */}
        <span
          aria-hidden="true"
          className="absolute inset-4 rounded-full blur-2xl transition-colors duration-700"
          style={{ background: `${look.color}${live ? '40' : '22'}` }}
        />
        <span
          aria-hidden="true"
          className={cn('absolute inset-0 rounded-full border-2 border-dotted', live && 'motion-safe:animate-spin-slow')}
          style={{ borderColor: `${look.color}55` }}
        />
        <span aria-hidden="true" className="absolute inset-4 rounded-full border border-white/[0.06]" />
        <div
          ref={setRef('hub')}
          className="relative z-10 flex size-34 flex-col items-center justify-center gap-1 rounded-full border border-white/10 px-4 text-center"
          style={{
            background: 'radial-gradient(circle at 50% 30%, #1E2347 0%, #141834 70%)',
            boxShadow: `0 0 0 1px ${look.color}22, 0 18px 40px -16px ${look.color}66`,
          }}
        >
          <span
            className="mb-0.5 flex size-9 items-center justify-center rounded-full"
            style={{ background: `${look.color}24`, color: look.color }}
          >
            <Icon size={18} />
          </span>
          <span className="text-[1rem] leading-tight font-bold text-white">{look.title}</span>
          <span className="text-[0.6875rem] leading-snug text-white/50">
            {live && routing > 0 ? `Routing ${routing} lead${routing === 1 ? '' : 's'}…` : sub}
          </span>
        </div>
      </div>

      <div
        ref={setRef('waiting')}
        className="relative z-10 flex max-w-full items-center gap-2 rounded-full border border-white/10 bg-white/[0.05] px-3.5 py-2 text-[0.75rem] font-semibold text-white/75 backdrop-blur-sm"
      >
        <InboxIcon size={14} className="flex-none text-white/45" />
        <span className="truncate tabular-nums">{waitingText(overview)}</span>
      </div>
    </div>
  )
}

function TeamCard({ card, nodeRef }) {
  const { brand, team, participating, hotel, today } = card
  const color = brandColor(brand.key)
  const next = participating ? team?.members.find((member) => member.isNext) : null
  return (
    <TeamPeek team={team} brand={brand.key}>
    <div
      ref={nodeRef}
      className={cn(
        'relative z-10 flex items-center gap-3 rounded-2xl border px-3.5 py-3 backdrop-blur-sm transition-[opacity,background-color,border-color]',
        participating ? 'border-white/[0.08] bg-white/[0.05]' : 'border-dashed border-white/[0.08] bg-white/[0.02] opacity-55',
        team && 'group-hover:border-white/20 group-hover:bg-white/[0.09] group-hover:opacity-100 group-aria-expanded:border-white/25 group-aria-expanded:bg-white/[0.1]',
      )}
    >
      <span
        className="size-2.5 flex-none rounded-full"
        style={{ background: color, boxShadow: participating ? `0 0 10px ${color}` : 'none' }}
      />
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="flex min-w-0 items-center gap-1.5">
          <span className="truncate text-[0.84375rem] font-semibold text-white">{team?.name ?? brand.label}</span>
          {hotel && (
            <span className="flex flex-none items-center gap-1 rounded-full bg-white/10 px-1.5 py-px text-[0.625rem] font-bold text-white/80">
              <HotelIcon size={10} strokeWidth={2.2} />
              Hotel
            </span>
          )}
        </span>
        <span className="truncate text-[0.71875rem] text-white/45">
          {teamLine(team, participating)}
          {next ? ` · next ${firstName(next.name)}` : ''}
        </span>
      </span>
      <span className="flex flex-col items-end">
        <span className="text-[0.9375rem] font-bold text-white tabular-nums">{count(today)}</span>
        <span className="text-[0.625rem] font-semibold tracking-wide text-white/35 uppercase">today</span>
      </span>
    </div>
    </TeamPeek>
  )
}

function Legend({ brands }) {
  return (
    <ul className="flex flex-wrap items-center gap-x-4 gap-y-1.5" aria-label="Brand colours">
      {brands.map((brand) => (
        <li key={brand.key} className="flex items-center gap-1.5 text-[0.75rem] font-medium text-white/60">
          <span className="size-2 rounded-full" style={{ background: brandColor(brand.key) }} />
          {brand.label}
        </li>
      ))}
    </ul>
  )
}

/**
 * The live flow: sources → router → brand teams, on a dark canvas. Each lead is a glowing dot in
 * its brand's colour that travels to the router, then on to the team that got it (or down into
 * the waiting pill). Dots are plain DOM elements animated with the Web Animations API, so a busy
 * stream never re-renders React.
 *
 * Parent pushes stream events with ref.current.push(event).
 */
export function LiveFlow({ overview, ref }) {
  const containerRef = useRef(null)
  const overlayRef = useRef(null)
  const nodes = useRef(new Map())
  const paths = useRef(new Map()) // connector id -> SVG path, so dots follow the drawn lines
  const parked = useRef(new Map()) // leadId -> timer: at the router, waiting for a decision
  const arriving = useRef(new Map()) // leadId -> decision that came while it was still flying in
  const flying = useRef(0)
  const motion = usePrefersMotion()
  const [routing, setRouting] = useState(0)
  const [lines, setLines] = useState([])

  const sources = SOURCE_INFO.map((info) => ({
    ...info,
    receivedToday: overview.sources.find((source) => source.key === info.key)?.receivedToday ?? 0,
  }))
  // One card per brand, plus one for a brand's Hotel team (it takes that brand's hotel leads).
  const teamById = (id) => overview.teams.find((team) => team.id === id) ?? null
  const cards = overview.brands.flatMap((brand) => {
    const main = {
      key: brand.key,
      brand,
      team: teamById(brand.teamId) ?? overview.teams.find((team) => team.brand === brand.key && team.leadType !== 'hotel') ?? null,
      participating: Boolean(brand.teamId),
      hotel: false,
      today: brand.assignedToday,
    }
    if (!brand.hotelTeamId) return [main]
    const hotelTeam = teamById(brand.hotelTeamId)
    // Split brand: each card counts its own team's leads.
    return [
      { ...main, today: main.team?.assignedToday ?? 0 },
      { key: `${brand.key}-hotel`, brand, team: hotelTeam, participating: true, hotel: true, today: hotelTeam?.assignedToday ?? 0 },
    ]
  })
  // The card a routed lead goes to: the one for the team that got it, else its brand's.
  const laneOf = (lead, team) =>
    (team && cards.find((card) => card.participating && card.team?.id === team.id)?.key) ?? lead.brand
  const live = overview.status === 'live'

  const setRef = useCallback(
    (key) => (element) => {
      if (element) nodes.current.set(key, element)
      else nodes.current.delete(key)
    },
    [],
  )

  /** A point on a node's edge, in the overlay's coordinates. */
  const point = useCallback((key, side, offset = 0) => {
    const element = nodes.current.get(key)
    const overlay = overlayRef.current
    if (!element || !overlay) return null
    const box = element.getBoundingClientRect()
    const origin = overlay.getBoundingClientRect()
    const midX = box.left + box.width / 2 - origin.left
    const midY = box.top + box.height / 2 - origin.top
    if (side === 'left') return { x: box.left - origin.left, y: midY + offset }
    if (side === 'right') return { x: box.right - origin.left, y: midY + offset }
    if (side === 'top') return { x: midX, y: box.top - origin.top }
    if (side === 'bottom') return { x: midX, y: box.bottom - origin.top }
    return { x: midX, y: midY }
  }, [])

  const sourceKeys = sources.map((source) => source.key).join()
  const cardKeys = cards.map((card) => `${card.key}:${card.brand.key}:${card.participating}`).join()

  // Connectors, re-measured whenever the layout changes size.
  useLayoutEffect(() => {
    const container = containerRef.current
    if (!container) return undefined
    function measure() {
      const next = []
      const sourceList = sourceKeys.split(',')
      sourceList.forEach((key, index) => {
        const from = point(`source:${key}`, 'right')
        const to = point('hub', 'left', (index - (sourceList.length - 1) / 2) * FAN)
        if (from && to) next.push({ id: `in:${key}`, d: curve(from, to), kind: 'in' })
      })
      const cardList = cardKeys.split(',').map((item) => item.split(':'))
      cardList.forEach(([key, brand, participating], index) => {
        const from = point('hub', 'right', (index - (cardList.length - 1) / 2) * FAN)
        const to = point(`team:${key}`, 'left')
        if (from && to) {
          next.push({ id: `out:${key}`, d: curve(from, to), kind: participating === 'true' ? 'out' : 'idle', brand })
        }
      })
      const hubBottom = point('hub', 'bottom')
      const waitTop = point('waiting', 'top')
      if (hubBottom && waitTop) {
        next.push({ id: 'wait', d: `M ${hubBottom.x} ${hubBottom.y} L ${waitTop.x} ${waitTop.y}`, kind: 'wait' })
        paths.current.set('wait-up', `M ${waitTop.x} ${waitTop.y} L ${hubBottom.x} ${hubBottom.y}`)
      }
      for (const line of next) paths.current.set(line.id, line.d)
      setLines(next)
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(container)
    return () => observer.disconnect()
  }, [sourceKeys, cardKeys, point, motion])

  /** A glow around a node (the router taking a lead, a source sending one). */
  const glow = useCallback(
    (key, color) => {
      const element = nodes.current.get(key)
      if (!element || !motion) return
      element.animate(
        [{ boxShadow: `0 0 0 0 ${color}99` }, { boxShadow: `0 0 0 14px ${color}00` }],
        { duration: 800, easing: 'ease-out', composite: 'add' },
      )
    },
    [motion],
  )

  /** Pops a node that just received something, with an optional floating "+N". */
  const pop = useCallback(
    (key, color, text) => {
      const element = nodes.current.get(key)
      if (!element) return
      if (!motion) {
        element.animate([{ opacity: 1 }, { opacity: 0.45 }, { opacity: 1 }], { duration: 600 })
        return
      }
      element.animate(
        [
          { transform: 'scale(1)', boxShadow: `0 0 0 0 ${color}00` },
          { transform: 'scale(1.035)', boxShadow: `0 0 26px -2px ${color}AA`, offset: 0.35 },
          { transform: 'scale(1)', boxShadow: `0 0 0 0 ${color}00` },
        ],
        { duration: 900, easing: 'cubic-bezier(0.2, 0.8, 0.2, 1)' },
      )
      const at = point(key, 'right')
      const overlay = overlayRef.current
      if (!text || !at || !overlay) return
      const badge = document.createElement('span')
      badge.textContent = text
      badge.className = 'absolute rounded-full px-1.5 py-0.5 text-[0.6875rem] font-bold text-[#0D1024]'
      badge.style.background = color
      badge.style.left = `${at.x - 30}px`
      badge.style.top = `${at.y - 30}px`
      overlay.appendChild(badge)
      badge
        .animate(
          [
            { transform: 'translateY(0) scale(0.6)', opacity: 0 },
            { transform: 'translateY(-8px) scale(1)', opacity: 1, offset: 0.25 },
            { transform: 'translateY(-24px) scale(1)', opacity: 0 },
          ],
          { duration: 1200, easing: 'ease-out' },
        )
        .finished.finally(() => badge.remove())
    },
    [motion, point],
  )

  /** Sends a dot along a connector; resolves when it arrives. */
  const fly = useCallback(
    (pathId, { color, hollow = false, label = null, duration = 1000 }) => {
      const overlay = overlayRef.current
      const d = paths.current.get(pathId)
      if (!motion || !overlay || !d || flying.current >= MAX_FLYING) return Promise.resolve()

      flying.current += 1
      const dot = document.createElement('span')
      // The core sits on the line; a label trails behind it, so it never covers where it's going.
      dot.className = 'absolute top-0 left-0 flex flex-row-reverse items-center gap-1.5'
      dot.style.offsetPath = `path("${d}")`
      dot.style.offsetRotate = '0deg'
      dot.style.offsetAnchor = 'calc(100% - 5px) 50%'

      const core = document.createElement('span')
      core.className = 'block size-2.5 flex-none rounded-full'
      core.style.boxShadow = `0 0 8px 2px ${color}CC, 0 0 22px 6px ${color}55`
      if (hollow) core.style.border = `2px solid ${color}`
      else core.style.background = color
      dot.append(core)

      if (label) {
        const tag = document.createElement('span')
        tag.textContent = label
        tag.className =
          'rounded-full border border-white/10 bg-[#0D1024]/85 px-2 py-0.5 text-[0.65625rem] font-semibold whitespace-nowrap text-white/85'
        dot.append(tag)
      }
      overlay.appendChild(dot)

      return dot
        .animate(
          [
            { offsetDistance: '0%', opacity: 0 },
            { offsetDistance: '6%', opacity: 1, offset: 0.08 },
            { offsetDistance: '94%', opacity: 1, offset: 0.9 },
            { offsetDistance: '100%', opacity: 0 },
          ],
          { duration, easing: 'cubic-bezier(0.45, 0, 0.25, 1)', fill: 'forwards' },
        )
        .finished.catch(() => {})
        .finally(() => {
          dot.remove()
          flying.current -= 1
        })
    },
    [motion],
  )

  const unpark = useCallback((leadId) => {
    const timer = parked.current.get(leadId)
    if (timer === undefined) return false
    clearTimeout(timer)
    parked.current.delete(leadId)
    setRouting((current) => Math.max(0, current - 1))
    return true
  }, [])

  const toWaiting = useCallback(
    async (lead, { hollow = false } = {}) => {
      await fly('wait', { color: brandColor(lead.brand), hollow, duration: 700 })
      pop('waiting', brandColor(lead.brand))
    },
    [fly, pop],
  )

  /** Router → the team that got the lead (or would, in a dry run). */
  const deliver = useCallback(
    async ({ lead, assignee, lane = lead.brand }, { dryRun = false } = {}) => {
      const color = brandColor(lead.brand)
      const name = firstName(assignee?.name)
      await fly(`out:${lane}`, {
        color,
        hollow: dryRun,
        label: dryRun ? `would → ${name}` : `→ ${name}`,
        duration: 1150,
      })
      pop(`team:${lane}`, color, dryRun ? null : '+1')
    },
    [fly, pop],
  )

  /** Finishes a lead's trip once its decision is known. */
  const settle = useCallback(
    (lead, decision) => {
      if (decision.type === 'lead_assigned') return deliver(decision)
      if (decision.type === 'lead_simulated') {
        return decision.assignee ? deliver(decision, { dryRun: true }) : toWaiting(lead, { hollow: true })
      }
      return toWaiting(lead)
    },
    [deliver, toWaiting],
  )

  const handlers = useRef({})
  handlers.current = {
    async lead_received({ lead, status, assigned }) {
      const color = brandColor(lead.brand)
      arriving.current.set(lead.id, null)
      glow(`source:${lead.source}`, SOURCE_LOOK[lead.source]?.color ?? color)
      await fly(`in:${lead.source}`, { color, duration: 1100 })
      glow('hub', color)
      if (assigned) {
        arriving.current.delete(lead.id) // enquired again: already has an owner
        return undefined
      }
      const decision = arriving.current.get(lead.id)
      arriving.current.delete(lead.id)
      if (decision) return settle(lead, decision)

      if (!PARK_MS[status]) return toWaiting(lead) // off or after hours: held in the queue
      // Wait at the router for the decision; without one in time, it waits in the queue.
      const timer = setTimeout(() => {
        if (unpark(lead.id)) toWaiting(lead)
      }, PARK_MS[status])
      parked.current.set(lead.id, timer)
      setRouting((current) => current + 1)
      return undefined
    },
    async lead_assigned(received) {
      const event = { ...received, lane: laneOf(received.lead, received.team) }
      const { lead } = event
      if (arriving.current.has(lead.id)) {
        arriving.current.set(lead.id, event) // finished when it reaches the router
        return
      }
      // Not parked: a lead that was already waiting is being picked up from the queue.
      if (!unpark(lead.id)) {
        await fly('wait-up', { color: brandColor(lead.brand), duration: 650 })
        glow('hub', brandColor(lead.brand))
      }
      await deliver(event)
    },
    async lead_simulated(received) {
      const event = { ...received, lane: laneOf(received.lead, received.team) }
      const { lead } = event
      if (arriving.current.has(lead.id)) {
        arriving.current.set(lead.id, event)
        return
      }
      if (unpark(lead.id)) await settle(lead, event)
    },
    lead_queued({ leads = [] }) {
      leads.slice(0, 4).forEach((lead, index) => {
        if (arriving.current.has(lead.id)) {
          arriving.current.set(lead.id, { type: 'lead_queued' })
          return
        }
        if (unpark(lead.id)) setTimeout(() => toWaiting(lead), index * 140)
      })
    },
    burst({ teams = [] }) {
      for (const team of teams) {
        const card = cards.find((item) => item.team?.id === team.id)
        if (card) pop(`team:${card.key}`, brandColor(card.brand.key), `+${team.count}`)
      }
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
    return () => pending.forEach((timer) => clearTimeout(timer))
  }, [])

  const look = hubLook(overview.status)

  return (
    <section
      aria-label="Live flow"
      className="relative overflow-hidden rounded-section border border-white/[0.06] text-white shadow-card"
      style={{
        backgroundColor: '#0D1024',
        backgroundImage: 'radial-gradient(rgba(255,255,255,0.075) 1px, transparent 1px)',
        backgroundSize: '22px 22px',
      }}
    >
      <span
        aria-hidden="true"
        className="pointer-events-none absolute top-1/2 left-1/2 size-[34rem] -translate-x-1/2 -translate-y-1/2 rounded-full blur-3xl transition-colors duration-700"
        style={{ background: `${look.color}${live ? '14' : '0A'}` }}
      />

      <header className="relative flex flex-wrap items-center justify-between gap-3 border-b border-white/[0.06] px-6 py-4">
        <div className="flex flex-wrap items-center gap-3">
          <h2 className="text-[1.0625rem] font-bold">Live flow</h2>
          <span className="flex items-center gap-2 rounded-full border border-white/10 bg-white/[0.06] px-3 py-1 text-[0.75rem] font-semibold text-white/80">
            <span className="relative flex size-2">
              {live && (
                <span
                  className="absolute inset-0 rounded-full motion-safe:animate-ping-soft"
                  style={{ background: look.color }}
                />
              )}
              <span className="relative size-2 rounded-full" style={{ background: look.color }} />
            </span>
            {hubCopy(overview).pill}
          </span>
        </div>
        <Legend brands={overview.brands} />
      </header>

      <div ref={containerRef} className="relative px-6 pt-5 pb-7">
        {/* Connectors */}
        <svg className="pointer-events-none absolute inset-0 hidden size-full lg:block" aria-hidden="true">
          {lines.map((line) => {
            const color = line.brand ? brandColor(line.brand) : '#FFFFFF'
            return (
              <g key={line.id}>
                <path
                  d={line.d}
                  fill="none"
                  stroke={line.kind === 'out' ? color : '#FFFFFF'}
                  strokeOpacity={line.kind === 'out' ? 0.32 : line.kind === 'idle' ? 0.06 : 0.1}
                  strokeWidth={line.kind === 'out' ? 1.75 : 1.25}
                  strokeDasharray={line.kind === 'idle' || line.kind === 'wait' ? '3 5' : undefined}
                />
                {live && (line.kind === 'in' || line.kind === 'out') && (
                  <path
                    d={line.d}
                    fill="none"
                    stroke={line.kind === 'out' ? color : '#FFFFFF'}
                    strokeOpacity={line.kind === 'out' ? 0.75 : 0.22}
                    strokeWidth={1.75}
                    strokeLinecap="round"
                    strokeDasharray="2 6"
                    className="motion-safe:animate-dash-flow"
                  />
                )}
              </g>
            )
          })}
        </svg>

        <div className="relative grid gap-8 lg:grid-cols-[minmax(13rem,1fr)_minmax(13rem,1fr)_minmax(13rem,1fr)] lg:gap-x-20">
          <section className="flex flex-col gap-2.5" aria-label="Sources">
            <h3 className="mb-1 text-[0.6875rem] font-bold tracking-[0.12em] text-white/40 uppercase">Sources</h3>
            {sources.map((source) => (
              <SourceCard key={source.key} source={source} nodeRef={setRef(`source:${source.key}`)} />
            ))}
            {/* IVR calls skip the router: the IVR desk works them, then hands them over. */}
            <Link
              to="/ivr"
              className={cn(
                'relative z-10 mt-1 flex items-center gap-2.5 rounded-2xl border border-dashed border-white/[0.12] px-3.5 py-2.5 text-[0.78125rem] text-white/55 transition-colors hover:border-white/25 hover:text-white/85',
                focusRing,
              )}
            >
              <PhoneIcon size={15} className="flex-none" style={{ color: SOURCE_LOOK.ivr.color }} />
              <span className="min-w-0 flex-1">
                IVR calls go to the <span className="font-semibold text-white/85">IVR desk</span>
                {' · '}
                <span className="tabular-nums">{count(overview.ivrDesk?.callsToday ?? 0)}</span> today
              </span>
              <ChevronRightIcon size={15} className="flex-none" />
            </Link>
          </section>

          <section className="flex flex-col gap-2.5" aria-label="Router">
            <h3 className="mb-1 text-center text-[0.6875rem] font-bold tracking-[0.12em] text-white/40 uppercase">
              Router
            </h3>
            <div className="flex flex-1 items-center justify-center">
              <Router overview={overview} routing={routing} setRef={setRef} />
            </div>
          </section>

          <section className="flex flex-col gap-2.5" aria-label="Teams">
            <h3 className="mb-1 text-[0.6875rem] font-bold tracking-[0.12em] text-white/40 uppercase">Teams</h3>
            {cards.map((card) => (
              <TeamCard key={card.key} card={card} nodeRef={setRef(`team:${card.key}`)} />
            ))}
          </section>
        </div>

        {/* Travelling dots */}
        <div ref={overlayRef} className="pointer-events-none absolute inset-0 z-20 overflow-visible" aria-hidden="true" />
      </div>
    </section>
  )
}
