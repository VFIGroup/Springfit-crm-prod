import { useMemo, useState } from 'react'
import { useAssignLeads, useAssignees } from '../../api/leads'
import { AlertIcon, CheckIcon, SearchIcon } from '../../components/icons'
import { SearchField } from '../../components/SearchField'
import { useToast } from '../../components/toast/useToast'
import { Alert } from '../../components/ui/Alert'
import { Avatar } from '../../components/ui/Avatar'
import { Button } from '../../components/ui/Button'
import { Dialog } from '../../components/ui/Dialog'
import { EmptyState } from '../../components/ui/EmptyState'
import { Skeleton } from '../../components/ui/Skeleton'
import { cn } from '../../lib/cn'
import { plural } from '../../lib/format'
import { focusRing } from '../../lib/styles'
import { brandColor } from '../distribution/distributionFormat'
import { toneFor } from './leadFormat'

const teamColor = (team) => (team?.brand ? brandColor(team.brand) : 'var(--color-muted)')
const firstName = (name = '') => name.trim().split(/\s+/)[0] || name

function Tick({ on, multi }) {
  return (
    <span
      aria-hidden="true"
      className={cn(
        'flex size-5 flex-none items-center justify-center border transition-colors',
        multi ? 'rounded-md' : 'rounded-full',
        on ? 'border-accent bg-accent text-white' : 'border-field-line bg-surface',
      )}
    >
      {on && <CheckIcon size={13} strokeWidth={2.6} />}
    </span>
  )
}

function TeamTag({ team }) {
  if (!team) return null
  return (
    <span className="inline-flex max-w-40 items-center gap-1.5 rounded-md border border-line bg-surface px-1.5 py-0.5 text-[0.6875rem] font-medium text-ink-2">
      <span className="size-1.5 flex-none rounded-full" style={{ background: teamColor(team) }} />
      <span className="truncate">{team.name}</span>
    </span>
  )
}

function PersonRow({ person, selected, multi, isCurrent, onToggle }) {
  return (
    <button
      type="button"
      role={multi ? 'checkbox' : 'radio'}
      aria-checked={selected}
      onClick={onToggle}
      className={cn(
        'flex w-full cursor-pointer items-center gap-3 rounded-xl border px-3 py-2 text-left transition-all duration-150',
        focusRing,
        selected ? 'border-focus bg-lavender/50 shadow-[0_0_0_3px_var(--color-focus-ring)]' : 'border-transparent hover:bg-page',
      )}
    >
      <span className="relative flex-none">
        <Avatar name={person.name} userId={person.id} tone={toneFor(person.id)} size="sm" />
        {person.online && (
          <span className="absolute -right-0.5 -bottom-0.5 size-2.5 rounded-full border-2 border-surface bg-src-web" />
        )}
      </span>
      <span className="flex min-w-0 flex-1 flex-col gap-1">
        <span className="truncate text-[0.84375rem] font-semibold text-ink">
          {person.name}
          {person.isSelf && <span className="font-normal text-muted"> (you)</span>}
          {isCurrent && <span className="font-normal text-muted"> · current owner</span>}
        </span>
        <span className="flex flex-wrap items-center gap-1.5">
          {[person.team, ...(person.otherTeams ?? [])].filter(Boolean).map((team) => (
            <TeamTag key={team.id} team={team} />
          ))}
          {!person.inRotation && (
            <span className="rounded-md bg-neutral px-1.5 py-0.5 text-[0.6875rem] font-semibold text-neutral-ink">Paused</span>
          )}
        </span>
      </span>
      <span className="flex-none text-right text-xs text-muted tabular-nums">{person.openLeads} open</span>
      <Tick on={selected} multi={multi} />
    </button>
  )
}

/** "3 each" or "2–3 each" for n leads split between k people. */
function splitText(leadCount, peopleCount) {
  const low = Math.floor(leadCount / peopleCount)
  const high = Math.ceil(leadCount / peopleCount)
  if (high === 0) return ''
  return low === high ? `${low} each` : `${low}–${high} each`
}

/**
 * Give one or many leads to sales people: one person, or split equally between several people
 * from any teams. Only sales people (members of a sales team) are listed; the server checks again.
 */
export function AssignLeadsDialog({ leads, onClose, onDone }) {
  const toast = useToast()
  const assign = useAssignLeads()
  const assignees = useAssignees('')
  const [search, setSearch] = useState('')
  const [teamFilter, setTeamFilter] = useState('')
  const [picked, setPicked] = useState([])
  const [error, setError] = useState('')

  const multi = leads.length > 1
  const single = multi ? null : leads[0]
  const subject = single ? single.name : plural(leads.length, 'lead')
  const people = useMemo(() => assignees.data?.users ?? [], [assignees.data])

  // Teams, with the selected leads' own team(s) first.
  const leadTeamIds = useMemo(() => new Set(leads.map((lead) => lead.team?.id).filter(Boolean)), [leads])
  const teams = useMemo(() => {
    const byId = new Map()
    for (const person of people) {
      // Someone in several teams is listed in each.
      for (const team of [person.team, ...(person.otherTeams ?? [])].filter(Boolean)) {
        if (!byId.has(team.id)) byId.set(team.id, { ...team, people: [] })
        byId.get(team.id).people.push(person)
      }
    }
    return [...byId.values()].sort(
      (a, b) => Number(leadTeamIds.has(b.id)) - Number(leadTeamIds.has(a.id)) || a.name.localeCompare(b.name),
    )
  }, [people, leadTeamIds])

  const needle = search.trim().toLowerCase()
  const groups = teams
    .filter((team) => !teamFilter || team.id === teamFilter)
    .map((team) => ({
      ...team,
      people: team.people.filter(
        (person) => !needle || person.name.toLowerCase().includes(needle) || team.name.toLowerCase().includes(needle),
      ),
    }))
    .filter((team) => team.people.length > 0)

  const pickedPeople = picked.map((id) => people.find((person) => person.id === id)).filter(Boolean)

  function toggle(id) {
    setError('')
    if (!multi) return setPicked([id])
    setPicked((ids) => (ids.includes(id) ? ids.filter((item) => item !== id) : [...ids, id]))
  }

  function toggleTeam(team) {
    setError('')
    const present = team.people.filter((person) => person.inRotation).map((person) => person.id)
    const allIn = present.length > 0 && present.every((id) => picked.includes(id))
    setPicked((ids) => (allIn ? ids.filter((id) => !present.includes(id)) : [...new Set([...ids, ...present])]))
  }

  async function submit() {
    setError('')
    const body = { leadIds: leads.map((lead) => lead.id) }
    if (picked.length === 1) body.assigneeId = picked[0]
    else body.distributeTo = picked
    try {
      const result = await assign.mutateAsync(body)
      const target = picked.length === 1 ? pickedPeople[0]?.name : plural(picked.length, 'person', 'people')
      const parts = [`${plural(result.assigned, 'lead')} → ${target}`]
      if (result.unchanged) parts.push(`${result.unchanged} already there`)
      if (result.skipped) parts.push(`${result.skipped} skipped (outside your scope)`)
      if (result.fromHistory) parts.push(`${result.fromHistory} moved out of History`)
      toast.success(result.assigned ? 'Assigned' : 'Nothing to change', parts.join(' · '))
      onDone?.()
      onClose()
    } catch (err) {
      setError(err.message)
    }
  }

  const buttonLabel =
    picked.length === 0
      ? 'Assign'
      : picked.length === 1
        ? `Assign to ${firstName(pickedPeople[0]?.name)}`
        : `Split equally between ${picked.length}`

  return (
    <Dialog
      open
      onClose={onClose}
      title={single?.assignedTo ? `Reassign ${subject}` : `Assign ${subject}`}
      description={
        multi
          ? 'Pick one person, or several people from any teams to split the leads equally.'
          : single?.assignedTo
            ? `Currently with ${single.assignedTo.name}. Only sales people are listed.`
            : 'Only sales people are listed.'
      }
      size="md"
      busy={assign.isPending}
      footer={
        <div className="flex w-full flex-wrap items-center justify-between gap-3">
          <span className="text-[0.78125rem] text-muted">
            {picked.length >= 2
              ? `${plural(leads.length, 'lead')} → ${picked.length} people · ${splitText(leads.length, picked.length)}`
              : picked.length === 1
                ? `${plural(leads.length, 'lead')} → ${pickedPeople[0]?.name ?? ''}`
                : ''}
          </span>
          <div className="flex gap-2.5">
            <Button variant="secondary" onClick={onClose} disabled={assign.isPending}>
              Cancel
            </Button>
            <Button onClick={submit} loading={assign.isPending} disabled={picked.length === 0}>
              {buttonLabel}
            </Button>
          </div>
        </div>
      }
    >
      <div className="flex flex-col gap-3">
        <SearchField
          label="Search people or teams"
          placeholder="Search by name or team"
          value={search}
          onChange={(event) => setSearch(event.target.value)}
          className="max-w-none flex-none basis-auto"
          data-autofocus
        />

        {teams.length > 1 && (
          <div className="-mx-1 flex gap-1.5 overflow-x-auto px-1 pb-1 scrollbar-thin">
            {[{ id: '', name: 'All teams' }, ...teams].map((team) => (
              <button
                key={team.id || 'all'}
                type="button"
                onClick={() => setTeamFilter(team.id)}
                className={cn(
                  'flex h-8 flex-none cursor-pointer items-center gap-1.5 rounded-lg border px-2.5 text-[0.75rem] font-semibold whitespace-nowrap transition-colors',
                  focusRing,
                  teamFilter === team.id ? 'border-ink bg-ink text-surface' : 'border-line bg-surface text-ink-2 hover:bg-page',
                )}
              >
                {team.id && <span className="size-1.5 rounded-full" style={{ background: teamColor(team) }} />}
                {team.name}
              </button>
            ))}
          </div>
        )}

        {error && <Alert>{error}</Alert>}

        <div className="-mx-1 flex max-h-[min(24rem,52dvh)] flex-col gap-3 overflow-y-auto px-1 scrollbar-thin">
          {assignees.isPending ? (
            Array.from({ length: 4 }, (_, index) => <Skeleton key={index} className="h-13 w-full rounded-xl" />)
          ) : assignees.isError ? (
            <EmptyState icon={AlertIcon} tone="rose" title="Couldn't load people" description={assignees.error.message} />
          ) : groups.length === 0 ? (
            <EmptyState
              icon={SearchIcon}
              title={needle ? 'Nobody matches that search' : 'No sales people you can assign to'}
              description={needle ? undefined : 'Leads go only to people in a sales team, inside your scope.'}
            />
          ) : (
            groups.map((team) => {
              const present = team.people.filter((person) => person.inRotation)
              const allIn = present.length > 0 && present.every((person) => picked.includes(person.id))
              return (
                <section key={team.id} className="flex flex-col gap-1">
                  <div className="flex items-center gap-2 px-1 pt-1">
                    <span className="size-2 rounded-full" style={{ background: teamColor(team) }} />
                    <span className="text-[0.75rem] font-bold text-ink">{team.name}</span>
                    {leadTeamIds.has(team.id) && (
                      <span className="rounded-md bg-accent-tint px-1.5 py-0.5 text-[0.625rem] font-bold text-accent-ink">
                        {multi ? 'Their team' : 'Lead’s team'}
                      </span>
                    )}
                    <span className="text-[0.6875rem] text-muted">{plural(team.people.length, 'person', 'people')}</span>
                    {multi && present.length > 0 && (
                      <button
                        type="button"
                        role="checkbox"
                        aria-checked={allIn}
                        onClick={() => toggleTeam(team)}
                        className={cn(
                          'ml-auto flex cursor-pointer items-center gap-1.5 rounded-md px-1.5 py-1 text-[0.71875rem] font-semibold text-ink-2 hover:bg-page',
                          focusRing,
                        )}
                      >
                        Select team
                        <Tick on={allIn} multi />
                      </button>
                    )}
                  </div>
                  {team.people.map((person) => (
                    <PersonRow
                      key={person.id}
                      person={person}
                      multi={multi}
                      selected={picked.includes(person.id)}
                      isCurrent={single?.assignedTo?.id === person.id}
                      onToggle={() => toggle(person.id)}
                    />
                  ))}
                </section>
              )
            })
          )}
        </div>
      </div>
    </Dialog>
  )
}
