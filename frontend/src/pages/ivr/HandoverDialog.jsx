import { useState } from 'react'
import { useHandOver, useIvrHandoverTargets } from '../../api/ivr'
import { ShuffleIcon, TransferIcon, UserPlusIcon } from '../../components/icons'
import { useToast } from '../../components/toast/useToast'
import { Alert } from '../../components/ui/Alert'
import { Button } from '../../components/ui/Button'
import { Dialog } from '../../components/ui/Dialog'
import { Textarea } from '../../components/ui/Textarea'
import { cn } from '../../lib/cn'
import { focusRing } from '../../lib/styles'
import { PersonPicker } from './PersonPicker'

const NOTE_MAX = 500

function Choice({ selected, onSelect, icon: Icon, title, text }) {
  return (
    <button
      type="button"
      role="radio"
      aria-checked={selected}
      onClick={onSelect}
      className={cn(
        'flex flex-1 cursor-pointer items-start gap-3 rounded-control border px-4 py-3.5 text-left transition-all duration-150',
        focusRing,
        selected ? 'border-focus bg-lavender/50 shadow-[0_0_0_3px_var(--color-focus-ring)]' : 'border-line hover:bg-page',
      )}
    >
      <span
        className={cn(
          'flex size-9 flex-none items-center justify-center rounded-xl',
          selected ? 'bg-accent text-white' : 'bg-page text-ink-3',
        )}
      >
        <Icon size={17} />
      </span>
      <span className="flex min-w-0 flex-col gap-0.5">
        <span className="text-[0.875rem] font-semibold text-ink">{title}</span>
        <span className="text-[0.78125rem] leading-snug text-muted">{text}</span>
      </span>
    </button>
  )
}

/**
 * Sends a call from the IVR desk to sales: the brand team's rotation, or a named person.
 * Either way it becomes an ordinary lead (from IVR) in their Leads tab and leaves the desk.
 */
export function HandoverDialog({ lead, brandLabel, onClose, onDone }) {
  const [to, setTo] = useState('brand_team')
  const [userId, setUserId] = useState(null)
  const [note, setNote] = useState('')
  const [error, setError] = useState('')
  const targets = useIvrHandoverTargets({ enabled: to === 'person' })
  const handOver = useHandOver()
  const toast = useToast()
  const chosen = targets.data?.find((person) => person.id === userId)

  async function submit(event) {
    event.preventDefault()
    if (to === 'person' && !userId) return
    setError('')
    try {
      await handOver.mutateAsync({
        leadId: lead.id,
        to,
        ...(to === 'person' && { userId }),
        ...(note.trim() && { note: note.trim() }),
      })
      toast.success(
        'Handed over to sales',
        to === 'person' ? `${lead.name} is now with ${chosen?.name}.` : `${lead.name} goes to the ${brandLabel} team.`,
      )
      onDone()
    } catch (err) {
      setError(err.message)
    }
  }

  return (
    <Dialog
      open
      onClose={onClose}
      busy={handOver.isPending}
      dismissOnBackdrop={false}
      title="Hand over to sales"
      description={`${lead.name} leaves the IVR desk and becomes a lead in sales’ Leads tab, marked as from IVR.`}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={handOver.isPending}>
            Cancel
          </Button>
          <Button
            type="submit"
            form="ivr-handover-form"
            disabled={to === 'person' && !userId}
            loading={handOver.isPending}
          >
            <TransferIcon size={16} />
            Hand over
          </Button>
        </>
      }
    >
      <form id="ivr-handover-form" onSubmit={submit} className="flex flex-col gap-4">
        {error && <Alert>{error}</Alert>}
        <div role="radiogroup" aria-label="Hand over to" className="flex flex-col gap-2 sm:flex-row">
          <Choice
            selected={to === 'brand_team'}
            onSelect={() => setTo('brand_team')}
            icon={ShuffleIcon}
            title={`${brandLabel} team`}
            text="The team’s rotation picks who gets it (Leads → Unassigned while distribution is off)."
          />
          <Choice
            selected={to === 'person'}
            onSelect={() => setTo('person')}
            icon={UserPlusIcon}
            title="A person"
            text="Give it straight to someone in sales. They’re notified."
          />
        </div>

        {to === 'person' && (
          <PersonPicker
            query={targets}
            value={userId}
            onChange={setUserId}
            label="Salesperson"
            emptyTitle="Nobody to hand over to"
            emptyText="Only active people who work leads, and aren’t on the IVR desk, can take a handover."
            sortFirst={(person) => person.team?.brand === lead.brand}
          />
        )}

        <label className="flex flex-col gap-1.5">
          <span className="flex justify-between text-[0.8125rem] font-semibold text-ink-2">
            Note for sales <span className="font-normal text-muted">optional</span>
          </span>
          <Textarea
            rows={3}
            maxLength={NOTE_MAX}
            value={note}
            onChange={(event) => setNote(event.target.value)}
            placeholder="What they want, budget, best time to call…"
          />
        </label>
      </form>
    </Dialog>
  )
}
