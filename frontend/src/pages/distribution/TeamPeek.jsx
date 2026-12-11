import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useNavigate } from 'react-router'
import { ChevronRightIcon } from '../../components/icons'
import { cn } from '../../lib/cn'
import { focusRing } from '../../lib/styles'
import { getInitials } from '../../lib/format'
import { brandColor } from './distributionFormat'

const OPEN_DELAY = 120
const CLOSE_DELAY = 160
const GAP = 8

function memberStatus(member) {
  if (member.absentToday) return { text: 'Absent today', tone: 'text-[#F5B68A]' }
  if (!member.canTakeLeads) return { text: 'Doesn’t take leads', tone: 'text-white/40' }
  if (!member.inRotation) return { text: 'Paused', tone: 'text-white/40' }
  if (member.atCap) return { text: 'At lead limit', tone: 'text-[#F5B68A]' }
  if (member.isNext) return { text: 'Next in line', tone: 'text-[#7FD9B8]' }
  return { text: member.position ? `#${member.position} in line` : 'In rotation', tone: 'text-white/50' }
}

/** People in rotation order first, then everyone else by name. */
function ordered(members) {
  return [...members].sort((a, b) => {
    const pa = a.position ?? Infinity
    const pb = b.position ?? Infinity
    return pa === pb ? a.name.localeCompare(b.name) : pa - pb
  })
}

/** Where the popover goes: under the card, or above it when there's no room below. */
function place(anchor, height) {
  const box = anchor.getBoundingClientRect()
  const width = Math.max(box.width, 300)
  const left = Math.min(Math.max(8, box.right - width), window.innerWidth - width - 8)
  const below = window.innerHeight - box.bottom - GAP
  const top = below >= height || below >= box.top ? box.bottom + GAP : box.top - GAP - height
  return { left, top: Math.max(8, top), width }
}

function Panel({ team, color, anchor, onEnter, onLeave, onClose }) {
  const navigate = useNavigate()
  const ref = useRef(null)
  const [spot, setSpot] = useState(null)
  const people = ordered(team.members)
  const open = people.reduce((sum, member) => sum + member.open, 0)

  useLayoutEffect(() => {
    const element = ref.current
    if (!element) return undefined
    const measure = () => setSpot(place(anchor, element.offsetHeight))
    measure()
    window.addEventListener('resize', measure)
    window.addEventListener('scroll', measure, true)
    return () => {
      window.removeEventListener('resize', measure)
      window.removeEventListener('scroll', measure, true)
    }
  }, [anchor, people.length])

  useEffect(() => {
    const onKey = (event) => event.key === 'Escape' && onClose()
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  return createPortal(
    <div
      ref={ref}
      role="dialog"
      aria-label={`${team.name} people`}
      onMouseEnter={onEnter}
      onMouseLeave={onLeave}
      onClick={(event) => event.stopPropagation()}
      style={spot ? { left: spot.left, top: spot.top, width: spot.width } : { left: -9999, top: 0, width: 300 }}
      className="fixed z-50 flex flex-col overflow-hidden rounded-2xl border border-white/10 bg-[#161A35]/95 text-white shadow-2xl backdrop-blur-md motion-safe:animate-rise"
    >
      <div className="flex items-center gap-2.5 border-b border-white/[0.07] px-4 py-3">
        <span className="size-2.5 flex-none rounded-full" style={{ background: color, boxShadow: `0 0 8px ${color}` }} />
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="truncate text-[0.84375rem] font-bold">{team.name}</span>
          <span className="text-[0.6875rem] text-white/50 tabular-nums">
            {team.online} of {team.rotationSize} online · {open} open · {team.assignedToday} today
          </span>
        </span>
      </div>

      {people.length === 0 ? (
        <p className="px-4 py-4 text-[0.75rem] text-white/50">Nobody in this team yet.</p>
      ) : (
        <>
          <div className="flex items-center px-4 pt-2.5 pb-1 text-[0.5625rem] font-bold tracking-[0.12em] text-white/35 uppercase">
            <span className="flex-1">Person</span>
            <span className="w-11 text-right">Open</span>
            <span className="w-11 text-right">Today</span>
          </div>
          <ul className="flex max-h-72 flex-col overflow-y-auto px-2 pb-2 scrollbar-thin">
            {people.map((member) => {
              const status = memberStatus(member)
              return (
                <li key={member.id} className="flex items-center gap-2.5 rounded-xl px-2 py-1.5 hover:bg-white/[0.05]">
                  <span className="relative flex-none">
                    <span
                      className={cn(
                        'flex size-7 items-center justify-center rounded-full bg-white/10 text-[0.625rem] font-bold text-white/85',
                        member.isNext && 'ring-2 ring-[#7FD9B8]/60',
                      )}
                    >
                      {getInitials(member.name)}
                    </span>
                    {member.online && (
                      <span
                        title="Online now"
                        className="absolute -right-0.5 -bottom-0.5 size-2.5 rounded-full border-2 border-[#161A35] bg-[#4FB394]"
                      />
                    )}
                  </span>
                  <span className="flex min-w-0 flex-1 flex-col">
                    <span className={cn('truncate text-[0.78125rem] font-semibold', member.absentToday && 'text-white/55')}>
                      {member.name}
                    </span>
                    <span className={cn('truncate text-[0.65625rem]', status.tone)}>{status.text}</span>
                  </span>
                  <span className="w-11 text-right text-[0.8125rem] font-bold tabular-nums">{member.open}</span>
                  <span className="w-11 text-right text-[0.8125rem] text-white/60 tabular-nums">{member.assignedToday}</span>
                </li>
              )
            })}
          </ul>
        </>
      )}

      <div className="border-t border-white/[0.07] p-2">
        <button
          type="button"
          onClick={() => navigate(`/leads?team=${team.id}`)}
          className={cn(
            'flex w-full cursor-pointer items-center justify-center gap-2 rounded-xl bg-white/[0.08] px-3 py-2 text-[0.78125rem] font-semibold text-white transition-colors hover:bg-white/[0.14]',
            focusRing,
          )}
        >
          View in detail
          <ChevronRightIcon size={14} />
        </button>
      </div>
    </div>,
    document.body,
  )
}

/**
 * Wraps a Live flow team card: hovering (or clicking) it shows the team's people with their open
 * and today's leads, and a link to the Leads page filtered to that team.
 */
export function TeamPeek({ team, brand, children }) {
  const anchor = useRef(null)
  const timer = useRef(null)
  const [open, setOpen] = useState(false)

  const schedule = (next, delay) => {
    clearTimeout(timer.current)
    timer.current = setTimeout(() => setOpen(next), delay)
  }
  useEffect(() => () => clearTimeout(timer.current), [])

  if (!team) return children

  return (
    <div
      ref={anchor}
      className={cn('group relative z-10 cursor-pointer rounded-2xl', focusRing)}
      onMouseEnter={() => schedule(true, OPEN_DELAY)}
      onMouseLeave={() => schedule(false, CLOSE_DELAY)}
      onClick={() => {
        clearTimeout(timer.current)
        setOpen((current) => !current)
      }}
      onKeyDown={(event) => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault()
          setOpen((current) => !current)
        }
      }}
      role="button"
      tabIndex={0}
      aria-haspopup="dialog"
      aria-expanded={open}
      aria-label={`${team.name}: show people`}
    >
      {children}
      {open && anchor.current && (
        <Panel
          team={team}
          color={brandColor(brand)}
          anchor={anchor.current}
          onEnter={() => clearTimeout(timer.current)}
          onLeave={() => schedule(false, CLOSE_DELAY)}
          onClose={() => setOpen(false)}
        />
      )}
    </div>
  )
}
