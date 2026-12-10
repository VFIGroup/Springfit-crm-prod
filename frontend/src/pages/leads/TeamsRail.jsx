import { useState } from 'react'
import { useLeadTeams, useSetAbsence } from '../../api/leads'
import { AlertIcon, ChevronDownIcon, TransferIcon, UserOffIcon, UsersIcon } from '../../components/icons'
import { useToast } from '../../components/toast/useToast'
import { Avatar } from '../../components/ui/Avatar'
import { Button } from '../../components/ui/Button'
import { Card } from '../../components/ui/Card'
import { EmptyState } from '../../components/ui/EmptyState'
import { Pill } from '../../components/ui/Pill'
import { Skeleton } from '../../components/ui/Skeleton'
import { cn } from '../../lib/cn'
import { focusRing } from '../../lib/styles'
import { brandColor } from '../distribution/distributionFormat'
import { MoveLeadsDialog } from './MoveLeadsDialog'
import { toneFor } from './leadFormat'

const rowBase = cn('flex w-full cursor-pointer items-center gap-2.5 rounded-xl text-left transition-colors', focusRing)

function PersonRow({ person, selected, canAssign, onSelect, onMove }) {
  const toast = useToast()
  const setAbsence = useSetAbsence()

  async function toggleAbsent() {
    const absent = !person.absentToday
    try {
      await setAbsence.mutateAsync({ userId: person.id, absent })
      toast.success(
        absent ? `${person.name} is absent today` : `${person.name} is back`,
        absent ? 'No new leads for them until tomorrow.' : 'They get new leads again.',
      )
      if (absent && person.open > 0) onMove({ justMarkedAbsent: true })
    } catch (err) {
      toast.error('Couldn’t change that', err.message)
    }
  }

  return (
    <li className={cn('rounded-xl', selected && 'bg-lavender/50')}>
      <button
        type="button"
        onClick={onSelect}
        aria-current={selected || undefined}
        className={cn(rowBase, 'px-2 py-1.5', !selected && 'hover:bg-page')}
      >
        <span className="relative flex-none">
          <Avatar name={person.name} tone={toneFor(person.id)} size="sm" className="size-7 text-[0.625rem]" />
          {person.online && (
            <span
              title="Online now"
              className="absolute -right-0.5 -bottom-0.5 size-2.5 rounded-full border-2 border-surface bg-src-web"
            />
          )}
        </span>
        <span className="flex min-w-0 flex-1 flex-col">
          <span className={cn('truncate text-[0.8125rem] font-semibold', person.absentToday && 'text-muted')}>
            {person.name}
          </span>
          <span className="truncate text-[0.6875rem] text-muted tabular-nums">
            {person.fresh > 0 && `${person.fresh} fresh · `}
            {person.dueToday > 0
              ? `${person.dueToday} due`
              : person.absentToday
                ? 'No new leads today'
                : person.inRotation
                  ? 'In rotation'
                  : 'Paused'}
          </span>
        </span>
        {person.absentToday ? (
          <Pill tone="peach" size="sm" className="px-2 py-0.5 text-[0.625rem]">
            Absent
          </Pill>
        ) : null}
        <span className="w-7 flex-none text-right text-[0.8125rem] font-bold text-ink-2 tabular-nums">
          {person.open}
        </span>
      </button>
      {selected && canAssign && (
        <div className="flex gap-1.5 px-2 pt-0.5 pb-2">
          <Button
            variant="secondary"
            size="sm"
            className="h-7.5 flex-1 gap-1.5 rounded-lg px-2 text-[0.71875rem] whitespace-nowrap"
            loading={setAbsence.isPending}
            onClick={toggleAbsent}
          >
            <UserOffIcon size={13} />
            {person.absentToday ? 'Mark present' : 'Absent today'}
          </Button>
          <Button
            variant="secondary"
            size="sm"
            className="h-7.5 flex-1 gap-1.5 rounded-lg px-2 text-[0.71875rem] whitespace-nowrap"
            disabled={person.open === 0}
            onClick={() => onMove({ justMarkedAbsent: false })}
          >
            <TransferIcon size={13} />
            Move leads
          </Button>
        </div>
      )}
    </li>
  )
}

function TeamBlock({ team, filters, canAssign, onPick, onMove, lookups }) {
  const holdsSelection = filters.team === team.id || team.people.some((person) => person.id === filters.owner)
  const [open, setOpen] = useState(holdsSelection)
  const expanded = open || holdsSelection
  const teamSelected = filters.team === team.id && !filters.owner

  return (
    <li className="flex flex-col">
      <div className={cn('flex items-center rounded-xl', teamSelected && 'bg-lavender/50')}>
        <button
          type="button"
          onClick={() => {
            onPick({ team: teamSelected ? '' : team.id, owner: '' })
            setOpen(true)
          }}
          aria-current={teamSelected || undefined}
          className={cn(rowBase, 'min-w-0 flex-1 px-2 py-2', !teamSelected && 'hover:bg-page')}
        >
          <span
            className="size-2 flex-none rounded-full"
            style={{ background: team.brand ? brandColor(team.brand) : 'var(--color-line)' }}
            aria-hidden="true"
          />
          <span className="flex min-w-0 flex-1 flex-col">
            <span className="truncate text-[0.8125rem] font-bold text-ink">{team.name}</span>
            <span className="truncate text-[0.6875rem] text-muted">
              {[
                team.brand ? lookups.brand(team.brand) : null,
                `${team.people.length} ${team.people.length === 1 ? 'person' : 'people'}`,
                team.absentToday ? `${team.absentToday} absent` : null,
              ]
                .filter(Boolean)
                .join(' · ')}
            </span>
          </span>
          {team.waiting > 0 && (
            <Pill tone="peach" size="sm" className="px-1.5 py-0.5 text-[0.625rem]" title="Waiting for an owner">
              {team.waiting} waiting
            </Pill>
          )}
          <span className="w-7 flex-none text-right text-[0.8125rem] font-bold text-ink-2 tabular-nums">
            {team.open}
          </span>
        </button>
        <button
          type="button"
          onClick={() => setOpen(!expanded)}
          aria-expanded={expanded}
          aria-label={expanded ? `Hide ${team.name} people` : `Show ${team.name} people`}
          className={cn('flex size-7 flex-none cursor-pointer items-center justify-center rounded-lg text-muted hover:bg-page hover:text-ink', focusRing)}
        >
          <ChevronDownIcon size={15} className={cn('transition-transform', !expanded && '-rotate-90')} />
        </button>
      </div>
      {expanded && (
        <ul className="mt-0.5 mb-1 ml-3 flex flex-col gap-0.5 border-l border-line-soft pl-1.5">
          {team.people.length === 0 ? (
            <li className="px-2 py-1.5 text-xs text-muted">Nobody in this team takes leads yet.</li>
          ) : (
            team.people.map((person) => (
              <PersonRow
                key={person.id}
                person={person}
                canAssign={canAssign}
                selected={filters.owner === person.id}
                onSelect={() => onPick({ owner: filters.owner === person.id ? '' : person.id, team: '' })}
                onMove={(options) => onMove({ person, team, ...options })}
              />
            ))
          )}
        </ul>
      )}
    </li>
  )
}

/**
 * The Leads page's left rail for managers: every team, its open and waiting leads, then each
 * person in it. Clicking a team or person filters the list; for the selected person a manager can
 * mark them absent today and move their open leads to teammates.
 */
export function TeamsRail({ filters, onPick, canAssign, lookups }) {
  const teams = useLeadTeams()
  const [moving, setMoving] = useState(null) // { person, team, justMarkedAbsent }
  const list = teams.data ?? []
  const nothingPicked = !filters.team && !filters.owner

  // The dialog reads the latest numbers, so a just-marked absence and counts are current.
  const movingTeam = moving && (list.find((team) => team.id === moving.team.id) ?? moving.team)
  const movingPerson = moving && (movingTeam.people.find((person) => person.id === moving.person.id) ?? moving.person)

  return (
    <Card className="hidden w-76 flex-none gap-2 px-2.5 pt-3.5 pb-2 lg:flex lg:min-h-0">
      <div className="flex items-center justify-between px-2">
        <h2 className="flex items-center gap-2 text-[0.8125rem] font-bold text-ink">
          <UsersIcon size={15} className="text-muted" />
          Teams
        </h2>
        <span className="text-[0.6875rem] font-semibold tracking-wide text-muted uppercase">Open</span>
      </div>
      <div className="-mx-1 min-h-0 flex-1 overflow-y-auto px-1 scrollbar-thin">
        {teams.isPending ? (
          <div className="flex flex-col gap-2 p-1">
            {Array.from({ length: 5 }, (_, index) => (
              <Skeleton key={index} className="h-10 w-full rounded-xl" />
            ))}
          </div>
        ) : teams.isError ? (
          <EmptyState icon={AlertIcon} tone="rose" title="Couldn’t load teams" description={teams.error.message} />
        ) : list.length === 0 ? (
          <p className="px-2 py-3 text-xs text-muted">No teams yet. Create them in Organisation.</p>
        ) : (
          <ul className="flex flex-col gap-0.5">
            <li>
              <button
                type="button"
                onClick={() => onPick({ team: '', owner: '' })}
                aria-current={nothingPicked || undefined}
                className={cn(rowBase, 'px-2 py-2', nothingPicked ? 'bg-lavender/50' : 'hover:bg-page')}
              >
                <span className="size-2 flex-none rounded-full bg-ink-3" aria-hidden="true" />
                <span className="flex-1 text-[0.8125rem] font-bold text-ink">All teams</span>
                <span className="w-7 flex-none text-right text-[0.8125rem] font-bold text-ink-2 tabular-nums">
                  {list.reduce((sum, team) => sum + team.open, 0)}
                </span>
              </button>
            </li>
            {list.map((team) => (
              <TeamBlock
                key={team.id}
                team={team}
                filters={filters}
                canAssign={canAssign}
                lookups={lookups}
                onPick={onPick}
                onMove={setMoving}
              />
            ))}
          </ul>
        )}
      </div>
      {moving && (
        <MoveLeadsDialog
          person={movingPerson}
          team={movingTeam}
          justMarkedAbsent={moving.justMarkedAbsent}
          onClose={() => setMoving(null)}
        />
      )}
    </Card>
  )
}
