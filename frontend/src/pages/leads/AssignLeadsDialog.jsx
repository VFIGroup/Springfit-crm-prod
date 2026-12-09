import { useState } from 'react'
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
import { useDebouncedValue } from '../../hooks/useDebouncedValue'
import { cn } from '../../lib/cn'
import { plural } from '../../lib/format'
import { focusRing } from '../../lib/styles'
import { toneFor } from './leadFormat'

const MODES = [
  { key: 'person', label: 'A person' },
  { key: 'team', label: 'A team (round robin)' },
  { key: 'share', label: 'Share between people', bulkOnly: true },
]

/** Workload bar: how many open leads someone already has, relative to the busiest person shown. */
function LoadBar({ value, max }) {
  const width = max > 0 ? Math.max(4, (value / max) * 100) : 4
  return (
    <span className="flex w-28 flex-none items-center gap-2">
      <span className="h-1.5 flex-1 overflow-hidden rounded-full bg-line-soft">
        <span
          className="block h-full rounded-full bg-focus transition-[width] duration-500 ease-out"
          style={{ width: `${width}%` }}
        />
      </span>
      <span className="w-12 text-right text-xs text-muted tabular-nums">{value} open</span>
    </span>
  )
}

function Option({ selected, multi, onSelect, children }) {
  return (
    <button
      type="button"
      role={multi ? 'checkbox' : 'radio'}
      aria-checked={selected}
      onClick={onSelect}
      className={cn(
        'flex w-full cursor-pointer items-center gap-3 rounded-xl border px-3 py-2.5 text-left transition-all duration-150',
        focusRing,
        selected
          ? 'border-focus bg-lavender/60 shadow-[0_0_0_3px_var(--color-focus-ring)]'
          : 'border-transparent hover:bg-page',
      )}
    >
      {children}
      <span
        aria-hidden="true"
        className={cn(
          'ml-auto flex size-5 flex-none items-center justify-center border transition-colors',
          multi ? 'rounded-md' : 'rounded-full',
          selected ? 'border-accent bg-accent text-white' : 'border-field-line bg-surface',
        )}
      >
        {selected && <CheckIcon size={13} strokeWidth={2.6} />}
      </span>
    </button>
  )
}

/**
 * Assign one or many leads to a person, a team's queue, or share them evenly between several
 * people (whoever has the fewest open leads gets the first one). Only people and teams inside
 * your scope are offered; the server checks again.
 */
export function AssignLeadsDialog({ leads, onClose, onDone }) {
  const toast = useToast()
  const assign = useAssignLeads()
  const [mode, setMode] = useState('person')
  const [search, setSearch] = useState('')
  const debouncedSearch = useDebouncedValue(search.trim(), 250)
  const [personId, setPersonId] = useState(null)
  const [teamId, setTeamId] = useState(null)
  const [shareIds, setShareIds] = useState([])
  const [error, setError] = useState('')

  const assignees = useAssignees(debouncedSearch)
  const people = assignees.data?.users ?? []
  const teams = assignees.data?.teams ?? []
  const maxLoad = Math.max(0, ...people.map((person) => person.openLeads))

  const bulk = leads.length > 1
  const single = leads.length === 1 ? leads[0] : null
  const subject = single ? single.name : plural(leads.length, 'lead')

  const ready =
    (mode === 'person' && personId) || (mode === 'team' && teamId) || (mode === 'share' && shareIds.length >= 2)

  async function submit() {
    setError('')
    const body = { leadIds: leads.map((lead) => lead.id) }
    if (mode === 'person') body.assigneeId = personId
    if (mode === 'team') body.teamId = teamId
    if (mode === 'share') body.distributeTo = shareIds

    try {
      const result = await assign.mutateAsync(body)
      const target =
        mode === 'person'
          ? people.find((person) => person.id === personId)?.name
          : mode === 'team'
            ? teams.find((team) => team.id === teamId)?.name
            : plural(shareIds.length, 'person', 'people')
      const parts = [`${plural(result.assigned, 'lead')} → ${target}`]
      if (mode === 'team' && result.people) parts.push(`shared in turn by ${plural(result.people, 'person', 'people')}`)
      if (result.toTeamQueue) parts.push(`${result.toTeamQueue} in the team queue (nobody available in the rotation)`)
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

  const visibleModes = MODES.filter((item) => !item.bulkOnly || bulk)

  return (
    <Dialog
      open
      onClose={onClose}
      title={single?.assignedTo ? `Reassign ${subject}` : `Assign ${subject}`}
      description={
        single?.assignedTo
          ? `Currently with ${single.assignedTo.name}. The new owner and team see it straight away.`
          : 'Only people and teams inside your scope are listed.'
      }
      size="md"
      busy={assign.isPending}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={assign.isPending}>
            Cancel
          </Button>
          <Button onClick={submit} loading={assign.isPending} disabled={!ready}>
            {mode === 'share' && shareIds.length >= 2 ? `Share between ${shareIds.length}` : 'Assign'}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4">
        {visibleModes.length > 1 && (
          <div role="radiogroup" aria-label="Assign to" className="flex gap-1 rounded-control bg-page p-1">
            {visibleModes.map((item) => (
              <button
                key={item.key}
                type="button"
                role="radio"
                aria-checked={mode === item.key}
                onClick={() => {
                  setMode(item.key)
                  setError('')
                }}
                className={cn(
                  'h-9 flex-1 cursor-pointer rounded-[10px] px-3 text-[0.8125rem] font-semibold whitespace-nowrap transition-all',
                  focusRing,
                  mode === item.key ? 'bg-surface text-ink shadow-card' : 'text-ink-3 hover:text-ink',
                )}
              >
                {item.label}
              </button>
            ))}
          </div>
        )}

        {mode !== 'team' && (
          <SearchField
            label="Search people"
            placeholder="Search by name or email"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            className="max-w-none flex-none basis-auto"
            data-autofocus
          />
        )}

        {error && <Alert>{error}</Alert>}
        {mode === 'team' && (
          <p className="text-[0.78125rem] text-muted">
            Leads go to the team's members in turn (round robin), and each person is notified. If nobody in the
            team can take leads right now, they wait in the team queue.
          </p>
        )}
        {mode === 'share' && (
          <p className="text-[0.78125rem] text-muted">
            Pick two or more people. Leads go to whoever has the fewest open leads first, then round in turn.
          </p>
        )}

        <div className="-mx-1 flex max-h-[min(22rem,50dvh)] flex-col gap-1 overflow-y-auto px-1 scrollbar-thin">
          {assignees.isPending ? (
            Array.from({ length: 4 }, (_, index) => <Skeleton key={index} className="h-13 w-full rounded-xl" />)
          ) : assignees.isError ? (
            <EmptyState icon={AlertIcon} tone="rose" title="Couldn't load people" description={assignees.error.message} />
          ) : mode === 'team' ? (
            teams.length === 0 ? (
              <EmptyState icon={SearchIcon} title="No teams you can assign to" />
            ) : (
              teams.map((team) => (
                <Option key={team.id} selected={teamId === team.id} onSelect={() => setTeamId(team.id)}>
                  <span className="flex min-w-0 flex-col">
                    <span className="truncate text-sm font-semibold">{team.name}</span>
                    {team.region && <span className="text-xs text-muted">{team.region.name}</span>}
                  </span>
                </Option>
              ))
            )
          ) : people.length === 0 ? (
            <EmptyState
              icon={SearchIcon}
              title={debouncedSearch ? 'Nobody matches that search' : 'Nobody you can assign to'}
              description={debouncedSearch ? undefined : 'People need a role that can view and update leads, inside your scope.'}
            />
          ) : (
            people.map((person) => {
              const multi = mode === 'share'
              const selected = multi ? shareIds.includes(person.id) : personId === person.id
              const isCurrent = single?.assignedTo?.id === person.id
              return (
                <Option
                  key={person.id}
                  multi={multi}
                  selected={selected}
                  onSelect={() =>
                    multi
                      ? setShareIds((ids) =>
                          ids.includes(person.id) ? ids.filter((id) => id !== person.id) : [...ids, person.id],
                        )
                      : setPersonId(person.id)
                  }
                >
                  <Avatar name={person.name} tone={toneFor(person.id)} size="sm" />
                  <span className="flex min-w-0 flex-1 flex-col">
                    <span className="truncate text-sm font-semibold">
                      {person.name}
                      {person.isSelf && <span className="font-normal text-muted"> (you)</span>}
                      {isCurrent && <span className="font-normal text-muted"> · current owner</span>}
                    </span>
                    <span className="truncate text-xs text-muted">
                      {[person.role, person.team?.name].filter(Boolean).join(' · ')}
                    </span>
                  </span>
                  <LoadBar value={person.openLeads} max={maxLoad} />
                </Option>
              )
            })
          )}
        </div>
      </div>
    </Dialog>
  )
}
