import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useLocation, useNavigate } from 'react-router'
import { useLeadTeams } from '../../api/leads'
import { useAuth } from '../../auth/useAuth'
import { ChartIcon, ChevronDownIcon, MoreIcon, TransferIcon } from '../../components/icons'
import { Skeleton } from '../../components/ui/Skeleton'
import { P } from '../../constants/permissions'
import { cn } from '../../lib/cn'
import { getInitials } from '../../lib/format'
import { focusRing } from '../../lib/styles'
import { brandColor } from '../distribution/distributionFormat'
import { MoveLeadsDialog } from './MoveLeadsDialog'

/** Managers (anyone whose leads scope is wider than their own) browse leads by team in the sidebar. */
export function useShowLeadTeams() {
  const { user, can } = useAuth()
  return can(P.LEAD_VIEW) && (user?.role?.scope ?? 'own') !== 'own'
}

/** The team / person picked on the Leads page, read from its URL. */
function useLeadsSelection() {
  const location = useLocation()
  const navigate = useNavigate()
  const onLeads = location.pathname === '/leads'
  const params = new URLSearchParams(onLeads ? location.search : '')
  const selection = {
    onLeads,
    team: params.get('team') ?? '',
    owner: params.get('owner') ?? '',
    view: params.get('view') ?? '',
  }

  function pick({ team = '', owner = '' }) {
    const next = new URLSearchParams(onLeads ? location.search : '')
    for (const [key, value] of Object.entries({ team, owner })) {
      if (value) next.set(key, value)
      else next.delete(key)
    }
    next.delete('page')
    // "My leads" is only your own leads: picking a team or person leaves it.
    if (next.get('view') === 'mine') next.delete('view')
    // Unassigned and History have no owner, so picking a person goes back to All.
    if (owner && ['unassigned', 'history'].includes(next.get('view'))) next.delete('view')
    const search = next.toString()
    navigate({ pathname: '/leads', search: search ? `?${search}` : '' }, { replace: onLeads })
  }

  /** The person's own leads (the Leads page's "My leads" tab). */
  function pickMine() {
    navigate({ pathname: '/leads', search: '?view=mine' }, { replace: onLeads })
  }

  return { selection, pick, pickMine }
}

const rowBase = cn(
  'flex w-full min-w-0 cursor-pointer items-center gap-2 rounded-lg text-left transition-colors',
  focusRing,
  'focus-visible:outline-offset-0',
)

/** "⋯" next to a person: view their profile, move their leads. Floats beside the sidebar. */
function PersonMenu({ person, canAssign, onMove, onOpenChange }) {
  const navigate = useNavigate()
  const button = useRef(null)
  const menu = useRef(null)
  const [spot, setSpot] = useState(null)

  useEffect(() => {
    onOpenChange?.(Boolean(spot))
  }, [spot, onOpenChange])

  useEffect(() => {
    if (!spot) return undefined
    const close = (event) => {
      if (menu.current?.contains(event.target) || button.current?.contains(event.target)) return
      setSpot(null)
    }
    const onKey = (event) => event.key === 'Escape' && setSpot(null)
    const onScroll = () => setSpot(null)
    document.addEventListener('mousedown', close)
    window.addEventListener('keydown', onKey)
    window.addEventListener('scroll', onScroll, true)
    return () => {
      document.removeEventListener('mousedown', close)
      window.removeEventListener('keydown', onKey)
      window.removeEventListener('scroll', onScroll, true)
    }
  }, [spot])

  function toggle(event) {
    event.stopPropagation()
    if (spot) return setSpot(null)
    const box = button.current.getBoundingClientRect()
    const left = Math.min(box.right + 8, window.innerWidth - 216)
    setSpot({ left, top: Math.min(box.top - 6, window.innerHeight - 160) })
  }

  const item = cn(
    'flex w-full cursor-pointer items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-[0.78125rem] font-medium text-ink-2 transition-colors hover:bg-page hover:text-ink disabled:cursor-not-allowed disabled:opacity-45',
    focusRing,
  )

  return (
    <>
      <button
        ref={button}
        type="button"
        onClick={toggle}
        aria-label={`More for ${person.name}`}
        aria-haspopup="menu"
        aria-expanded={Boolean(spot)}
        className={cn(
          'flex size-6 flex-none cursor-pointer items-center justify-center rounded-md text-muted transition-colors hover:bg-surface hover:text-ink',
          spot ? 'bg-surface text-ink' : 'opacity-0 group-hover/person:opacity-100 focus-visible:opacity-100',
          focusRing,
        )}
      >
        <MoreIcon size={15} />
      </button>
      {spot &&
        createPortal(
          <div
            ref={menu}
            role="menu"
            style={spot}
            className="fixed z-50 flex w-52 flex-col rounded-xl border border-line bg-surface p-1 shadow-card motion-safe:animate-rise"
          >
            <p className="truncate px-2.5 pt-1.5 pb-1 text-[0.6875rem] font-semibold text-muted">{person.name}</p>
            <button
              type="button"
              role="menuitem"
              className={item}
              onClick={() => {
                setSpot(null)
                navigate(`/people/${person.id}`)
              }}
            >
              <ChartIcon size={15} className="text-muted" />
              View profile
            </button>
            {canAssign && (
              <button
                type="button"
                role="menuitem"
                className={item}
                disabled={person.open === 0}
                onClick={() => {
                  setSpot(null)
                  onMove()
                }}
              >
                <TransferIcon size={15} className="text-muted" />
                Move leads{person.open > 0 ? ` (${person.open})` : ''}
              </button>
            )}
          </div>,
          document.body,
        )}
    </>
  )
}

function PersonRow({ person, selected, canAssign, onSelect, onMove, onMenu }) {
  const sub =
    person.dueToday > 0
      ? `${person.dueToday} due today`
      : person.fresh > 0
        ? `${person.fresh} fresh`
        : person.inRotation
          ? 'In rotation'
          : 'Paused'
  return (
    <li className={cn('group/person flex items-center gap-1 rounded-lg pr-1', selected ? 'bg-accent-tint' : 'hover:bg-page')}>
      <button type="button" onClick={onSelect} aria-current={selected || undefined} className={cn(rowBase, 'flex-1 py-1 pl-1.5')}>
        <span className="relative flex-none">
          <span
            className={cn(
              'flex size-6 items-center justify-center rounded-full text-[0.5625rem] font-bold',
              selected ? 'bg-accent text-white' : 'bg-lavender text-lavender-ink',
            )}
          >
            {getInitials(person.name)}
          </span>
          {person.online && (
            <span
              title="Online now"
              className="absolute -right-0.5 -bottom-0.5 size-2 rounded-full border-[1.5px] border-surface bg-src-web"
            />
          )}
        </span>
        <span className="flex min-w-0 flex-1 flex-col leading-tight">
          <span
            className={cn(
              'truncate text-[0.75rem] font-semibold',
              selected ? 'text-accent-ink' : 'text-ink-2',
            )}
          >
            {person.name}
          </span>
          <span className="truncate text-[0.625rem] text-muted">{sub}</span>
        </span>
        <span className={cn('flex-none text-[0.75rem] font-bold tabular-nums', selected ? 'text-accent-ink' : 'text-ink-3')}>
          {person.open}
        </span>
      </button>
      <PersonMenu person={person} canAssign={canAssign} onMove={onMove} onOpenChange={onMenu} />
    </li>
  )
}

function TeamRow({ team, selection, canAssign, onPick, onMove, onMenu }) {
  const holdsSelection =
    selection.onLeads && (selection.team === team.id || team.people.some((person) => person.id === selection.owner))
  const teamSelected = selection.onLeads && selection.team === team.id && !selection.owner
  const [expanded, setExpanded] = useState(holdsSelection)
  const color = team.brand ? brandColor(team.brand) : 'var(--color-line)'
  const isPicked = (person) =>
    selection.onLeads &&
    selection.owner === person.id &&
    (!person.severalTeams || !selection.team || selection.team === team.id)

  // A team picked elsewhere (a link, the Distribution console) opens to show its people.
  useEffect(() => {
    if (holdsSelection) setExpanded(true)
  }, [holdsSelection])

  // First click picks the team and opens it; after that, clicking opens and closes it.
  function onClick() {
    if (!teamSelected) {
      onPick({ team: team.id })
      setExpanded(true)
    } else {
      setExpanded(!expanded)
    }
  }

  return (
    <li className={cn('flex flex-col rounded-xl', holdsSelection && 'bg-page')}>
      <button
        type="button"
        onClick={onClick}
        aria-current={teamSelected || undefined}
        aria-expanded={expanded}
        title={team.waiting > 0 ? `${team.name} · ${team.waiting} waiting for an owner` : team.name}
        className={cn(
          rowBase,
          'relative px-2 py-1.5',
          teamSelected ? 'bg-accent-tint' : !holdsSelection && 'hover:bg-page',
        )}
      >
        {teamSelected && (
          <span aria-hidden="true" className="absolute top-1.5 bottom-1.5 -left-0.5 w-[3px] rounded-full bg-accent" />
        )}
        <span className="size-2 flex-none rounded-full" style={{ background: color }} aria-hidden="true" />
        <span
          className={cn(
            'min-w-0 flex-1 truncate text-[0.78125rem]',
            teamSelected ? 'font-bold text-accent-ink' : holdsSelection ? 'font-bold text-ink' : 'font-semibold text-ink-2',
          )}
        >
          {team.name}
        </span>
        {team.waiting > 0 && (
          <span className="flex-none rounded-full bg-peach px-1.5 py-px text-[0.625rem] font-bold text-peach-ink tabular-nums">
            {team.waiting}
          </span>
        )}
        <span className={cn('flex-none text-[0.75rem] font-bold tabular-nums', teamSelected ? 'text-accent-ink' : 'text-ink-3')}>
          {team.open}
        </span>
        <ChevronDownIcon
          size={13}
          aria-hidden="true"
          className={cn('flex-none text-muted transition-transform', !expanded && '-rotate-90')}
        />
      </button>
      {expanded && (
        <ul className="mt-0.5 mb-1.5 ml-3 flex flex-col gap-px border-l border-line pl-1.5">
          {team.people.length === 0 ? (
            <li className="px-2 py-1 text-[0.6875rem] text-muted">Nobody here takes leads yet.</li>
          ) : (
            team.people.map((person) => (
              <PersonRow
                key={person.id}
                person={person}
                canAssign={canAssign}
                selected={isPicked(person)}
                // Someone in several teams: only the leads of this team.
                onSelect={() =>
                  onPick(
                    isPicked(person)
                      ? {}
                      : { owner: person.id, ...(person.severalTeams && { team: team.id }) },
                  )
                }
                onMove={() => onMove({ person, team })}
                onMenu={onMenu}
              />
            ))
          )}
        </ul>
      )}
    </li>
  )
}

/**
 * Leads by team, under Leads in the sidebar (or in its pop-out when the sidebar is collapsed):
 * All teams, each team with its open leads and how many wait for an owner, then its people.
 * Picking one filters the Leads page. Managers can move a person's leads to teammates (⋯).
 */
export function TeamsTree({ onNavigate, onBusyChange, className }) {
  const { can, user } = useAuth()
  const teams = useLeadTeams()
  const { selection, pick, pickMine } = useLeadsSelection()
  const [moving, setMoving] = useState(null) // { person, team }
  const [menuOpen, setMenuOpen] = useState(false)
  const canAssign = can(P.LEAD_ASSIGN)
  const list = teams.data ?? []
  const mineSelected = selection.onLeads && selection.view === 'mine' && !selection.team && !selection.owner
  const allSelected = selection.onLeads && !selection.team && !selection.owner && !mineSelected
  // Managers who also work leads themselves (in a team, e.g. a Sales Team Lead) get "My leads".
  const showMine = can(P.LEAD_UPDATE) && Boolean(user?.team)
  const mine = list.flatMap((team) => team.people).filter((person) => person.id === user?.id)
  const myOpen = mine.length > 0 ? mine.reduce((sum, person) => sum + person.open, 0) : undefined

  // Lets the collapsed sidebar's pop-out stay open while a menu or dialog is up.
  const busy = Boolean(moving) || menuOpen
  useEffect(() => {
    onBusyChange?.(busy)
  }, [busy, onBusyChange])

  function onPick(choice) {
    pick(choice)
    onNavigate?.()
  }

  const movingTeam = moving && (list.find((team) => team.id === moving.team.id) ?? moving.team)
  const movingPerson = moving && (movingTeam.people.find((person) => person.id === moving.person.id) ?? moving.person)

  return (
    <div className={cn('flex flex-col', className)}>
      {teams.isPending ? (
        <div className="flex flex-col gap-1.5 py-1">
          {Array.from({ length: 4 }, (_, index) => (
            <Skeleton key={index} className="h-6 w-full rounded-lg" />
          ))}
        </div>
      ) : teams.isError ? (
        <p className="px-2 py-1.5 text-[0.6875rem] text-rose-ink">Couldn’t load teams.</p>
      ) : (
        <ul className="flex flex-col gap-px">
          {showMine && (
            <li>
              <button
                type="button"
                onClick={() => {
                  pickMine()
                  onNavigate?.()
                }}
                aria-current={mineSelected || undefined}
                className={cn(rowBase, 'relative px-2 py-1.5', mineSelected ? 'bg-accent-tint' : 'hover:bg-page')}
              >
                {mineSelected && (
                  <span aria-hidden="true" className="absolute top-1.5 bottom-1.5 -left-0.5 w-[3px] rounded-full bg-accent" />
                )}
                <span className="size-2 flex-none rounded-full bg-accent" aria-hidden="true" />
                <span className={cn('flex-1 text-[0.78125rem]', mineSelected ? 'font-bold text-accent-ink' : 'font-semibold text-ink-2')}>
                  My leads
                </span>
                {myOpen != null && (
                  <span className={cn('text-[0.75rem] font-bold tabular-nums', mineSelected ? 'text-accent-ink' : 'text-ink-3')}>
                    {myOpen}
                  </span>
                )}
                <span className="w-[13px] flex-none" aria-hidden="true" />
              </button>
            </li>
          )}
          <li>
            <button
              type="button"
              onClick={() => onPick({})}
              aria-current={allSelected || undefined}
              className={cn(rowBase, 'relative px-2 py-1.5', allSelected ? 'bg-accent-tint' : 'hover:bg-page')}
            >
              {allSelected && (
                <span aria-hidden="true" className="absolute top-1.5 bottom-1.5 -left-0.5 w-[3px] rounded-full bg-accent" />
              )}
              <span className="size-2 flex-none rounded-full bg-ink-3" aria-hidden="true" />
              <span className={cn('flex-1 text-[0.78125rem]', allSelected ? 'font-bold text-accent-ink' : 'font-semibold text-ink-2')}>
                All teams
              </span>
              <span className={cn('text-[0.75rem] font-bold tabular-nums', allSelected ? 'text-accent-ink' : 'text-ink-3')}>
                {list.reduce((sum, team) => sum + team.open, 0)}
              </span>
              <span className="w-[13px] flex-none" aria-hidden="true" />
            </button>
          </li>
          {list.length === 0 && <li className="px-2 py-1.5 text-[0.6875rem] text-muted">No teams yet.</li>}
          {list.map((team) => (
            <TeamRow
              key={team.id}
              team={team}
              selection={selection}
              canAssign={canAssign}
              onPick={onPick}
              onMove={setMoving}
              onMenu={setMenuOpen}
            />
          ))}
        </ul>
      )}
      {moving && (
        <MoveLeadsDialog
          person={movingPerson}
          team={movingTeam}
          onClose={() => setMoving(null)}
        />
      )}
    </div>
  )
}
