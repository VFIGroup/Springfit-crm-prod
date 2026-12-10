import { useState } from 'react'
import { useMoveLeads } from '../../api/leads'
import { CheckIcon } from '../../components/icons'
import { useToast } from '../../components/toast/useToast'
import { Alert } from '../../components/ui/Alert'
import { Avatar } from '../../components/ui/Avatar'
import { Button } from '../../components/ui/Button'
import { Dialog } from '../../components/ui/Dialog'
import { cn } from '../../lib/cn'
import { plural } from '../../lib/format'
import { focusRing } from '../../lib/styles'
import { toneFor } from './leadFormat'

function Choice({ selected, onSelect, title, hint, disabled }) {
  return (
    <button
      type="button"
      role="radio"
      aria-checked={selected}
      disabled={disabled}
      onClick={onSelect}
      className={cn(
        'flex w-full cursor-pointer items-start gap-3 rounded-xl border px-3.5 py-3 text-left transition-all duration-150',
        'disabled:cursor-not-allowed disabled:opacity-50',
        focusRing,
        selected ? 'border-focus bg-lavender/60 shadow-[0_0_0_3px_var(--color-focus-ring)]' : 'border-line hover:bg-page',
      )}
    >
      <span
        aria-hidden="true"
        className={cn(
          'mt-0.5 flex size-4.5 flex-none items-center justify-center rounded-full border',
          selected ? 'border-accent bg-accent text-white' : 'border-field-line bg-surface',
        )}
      >
        {selected && <CheckIcon size={11} strokeWidth={2.8} />}
      </span>
      <span className="flex min-w-0 flex-col gap-0.5">
        <span className="text-sm font-semibold text-ink">{title}</span>
        <span className="text-xs text-muted">{hint}</span>
      </span>
    </button>
  )
}

/**
 * Moves every open lead of one person (usually someone absent today) to their teammates: shared
 * evenly among those present, or all to one chosen teammate. Each lead's timeline records it and
 * the receivers are notified.
 */
export function MoveLeadsDialog({ person, team, onClose, justMarkedAbsent = false }) {
  const toast = useToast()
  const move = useMoveLeads()
  const present = team.people.filter((member) => member.id !== person.id && !member.absentToday)
  const sharers = present.filter((member) => member.inRotation)
  const [mode, setMode] = useState(sharers.length > 0 ? 'team' : 'person')
  const [toUserId, setToUserId] = useState(null)
  const [error, setError] = useState('')

  const ready = mode === 'team' ? sharers.length > 0 : Boolean(toUserId)

  async function submit() {
    setError('')
    try {
      const result = await move.mutateAsync(
        mode === 'team' ? { userId: person.id, to: 'team' } : { userId: person.id, to: 'person', toUserId },
      )
      const target = result.to.length === 1 ? result.to[0] : plural(result.to.length, 'teammate')
      toast.success(
        result.moved ? 'Leads moved' : 'Nothing to move',
        result.moved ? `${plural(result.moved, 'lead')} from ${person.name} → ${target}` : `${person.name} has no open leads`,
      )
      onClose()
    } catch (err) {
      setError(err.message)
    }
  }

  return (
    <Dialog
      open
      onClose={onClose}
      title={`Move ${person.name}’s leads`}
      description={
        justMarkedAbsent
          ? `${person.name} is absent today and won’t get new leads. They still have ${plural(person.open, 'open lead')}.`
          : `${plural(person.open, 'open lead')} go to people in ${team.name}. Each one is notified.`
      }
      size="md"
      busy={move.isPending}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={move.isPending}>
            {justMarkedAbsent ? 'Keep them with ' + person.name : 'Cancel'}
          </Button>
          <Button onClick={submit} loading={move.isPending} disabled={!ready || person.open === 0}>
            Move {plural(person.open, 'lead')}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3">
        {error && <Alert>{error}</Alert>}
        <div role="radiogroup" aria-label="Move to" className="flex flex-col gap-2">
          <Choice
            selected={mode === 'team'}
            onSelect={() => setMode('team')}
            disabled={sharers.length === 0}
            title="Share among teammates who are present"
            hint={
              sharers.length === 0
                ? 'Nobody else in the team is present and taking leads today'
                : `Evenly between ${sharers.map((member) => member.name).join(', ')}`
            }
          />
          <Choice
            selected={mode === 'person'}
            onSelect={() => setMode('person')}
            disabled={present.length === 0}
            title="Give them all to one teammate"
            hint="Pick who takes them over"
          />
        </div>

        {mode === 'person' && (
          <div
            role="radiogroup"
            aria-label="Teammate"
            className="-mx-1 flex max-h-[min(18rem,40dvh)] flex-col gap-1 overflow-y-auto px-1 scrollbar-thin"
          >
            {present.map((member) => (
              <button
                key={member.id}
                type="button"
                role="radio"
                aria-checked={toUserId === member.id}
                onClick={() => setToUserId(member.id)}
                className={cn(
                  'flex w-full cursor-pointer items-center gap-3 rounded-xl border px-3 py-2 text-left transition-all',
                  focusRing,
                  toUserId === member.id
                    ? 'border-focus bg-lavender/60 shadow-[0_0_0_3px_var(--color-focus-ring)]'
                    : 'border-transparent hover:bg-page',
                )}
              >
                <Avatar name={member.name} tone={toneFor(member.id)} size="sm" />
                <span className="min-w-0 flex-1 truncate text-sm font-semibold">{member.name}</span>
                <span className="text-xs text-muted tabular-nums">{member.open} open</span>
              </button>
            ))}
          </div>
        )}
      </div>
    </Dialog>
  )
}
