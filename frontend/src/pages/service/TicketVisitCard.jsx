import { useState } from 'react'
import { useServiceFieldPeople, useTicketVisitAction } from '../../api/service'
import { MapPinIcon } from '../../components/icons'
import { useToast } from '../../components/toast/useToast'
import { Alert } from '../../components/ui/Alert'
import { Button } from '../../components/ui/Button'
import { Dialog } from '../../components/ui/Dialog'
import { FormField } from '../../components/ui/FormField'
import { Input } from '../../components/ui/Input'
import { Pill } from '../../components/ui/Pill'
import { SearchSelect } from '../../components/ui/SearchSelect'
import { Textarea } from '../../components/ui/Textarea'
import { formatDateTime } from '../../lib/format'
import { ReasonDialog } from '../visits/ReasonDialog'
import { INSPECTION_OUTCOMES, TICKET_VISIT_STATUS } from '../visits/ticketVisitFormat'
import { addDays, formatDay, todayIST } from './serviceFormat'
import { SectionCard } from './TicketSections'

const STATUS = TICKET_VISIT_STATUS
const OUTCOMES = Object.fromEntries(INSPECTION_OUTCOMES.map((outcome) => [outcome.key, outcome]))

/**
 * The ticket's inspection visit: a field executive goes to the customer to check the issue.
 * Service managers send, move or cancel it; the executive's report shows here when it's done.
 */
export function TicketVisitCard({ ticket, visit, canInspect }) {
  const [dialog, setDialog] = useState(null) // 'send' | 'change' | 'cancel'
  const action = useTicketVisitAction()
  const toast = useToast()
  if (!visit && !canInspect) return null
  const open = visit && ['planned', 'in_progress'].includes(visit.status)
  const movable = visit && ['planned', 'missed'].includes(visit.status)

  return (
    <SectionCard
      icon={MapPinIcon}
      title="Inspection visit"
      action={visit && <Pill size="sm" tone={STATUS[visit.status]?.tone}>{STATUS[visit.status]?.label ?? visit.status}</Pill>}
    >
      <div className="flex flex-col gap-4">

      {!visit ? (
        <p className="text-[0.84375rem] text-muted">Send a field executive to the customer to see the problem and report back with photos.</p>
      ) : (
        <div className="flex flex-col gap-3">
          <p className="text-[0.84375rem]">
            <span className="font-semibold">{visit.assignedTo?.name ?? 'Field executive'}</span>
            <span className="text-muted"> · {formatDay(visit.plannedDate)}</span>
          </p>
          {visit.note && <p className="text-[0.8125rem] whitespace-pre-line text-ink-2">{visit.note}</p>}
          {visit.checkedInAt && <p className="text-[0.78125rem] text-muted">Checked in {formatDateTime(visit.checkedInAt)}</p>}
          {visit.status === 'cancelled' && visit.cancelledReason && <p className="text-[0.8125rem] text-muted">Cancelled: {visit.cancelledReason}</p>}
          {visit.reportedAt && (
            <div className="flex flex-col gap-2 rounded-control bg-page px-4 py-3">
              <span className="flex flex-wrap items-center gap-2">
                <Pill size="sm" tone={OUTCOMES[visit.outcome]?.tone}>{OUTCOMES[visit.outcome]?.label ?? visit.outcome}</Pill>
                <span className="text-[0.75rem] text-muted">{formatDateTime(visit.reportedAt)}</span>
              </span>
              {visit.findings && <p className="text-[0.84375rem] whitespace-pre-line text-ink">{visit.findings}</p>}
              {visit.photoCount > 0 && (
                <p className="text-[0.75rem] text-muted">
                  {visit.photoCount === 1 ? '1 photo' : `${visit.photoCount} photos`} in Photos and files
                </p>
              )}
            </div>
          )}
        </div>
      )}

      {canInspect && (
        <div className="flex flex-wrap gap-2">
          {!open && (
            <Button size="sm" variant={visit ? 'secondary' : 'primary'} onClick={() => setDialog('send')}>
              {visit ? 'Send again' : 'Send for a visit'}
            </Button>
          )}
          {movable && (
            <Button size="sm" variant="secondary" onClick={() => setDialog('change')}>Move</Button>
          )}
          {visit?.status === 'planned' && (
            <Button size="sm" variant="ghost" onClick={() => setDialog('cancel')}>Cancel visit</Button>
          )}
        </div>
      )}

      {(dialog === 'send' || dialog === 'change') && (
        <VisitDialog ticket={ticket} visit={dialog === 'change' ? visit : null} onClose={() => setDialog(null)} />
      )}
      {dialog === 'cancel' && (
        <ReasonDialog
          open
          title="Cancel the visit?"
          description={`${visit.assignedTo?.name ?? 'The field executive'} is told straight away.`}
          suggestions={['Sorted on the phone', 'Customer asked to wait', 'Wrong address']}
          confirmLabel="Cancel visit"
          onClose={() => setDialog(null)}
          onSubmit={async (reason) => {
            await action.mutateAsync({ id: ticket.id, action: 'cancel', body: { reason } })
            toast.success('Visit cancelled', ticket.number)
          }}
        />
      )}
      </div>
    </SectionCard>
  )
}

/** Send a field executive (or move the visit to another day or person). */
function VisitDialog({ ticket, visit, onClose }) {
  const people = useServiceFieldPeople()
  const action = useTicketVisitAction()
  const toast = useToast()
  const today = todayIST()
  const [assignedTo, setAssignedTo] = useState(visit?.assignedTo?.id ?? '')
  const [plannedDate, setPlannedDate] = useState(visit?.status === 'planned' ? visit.plannedDate : today)
  const [note, setNote] = useState('')
  const [problem, setProblem] = useState(null)
  const [errors, setErrors] = useState({})
  const moving = Boolean(visit)
  const lastDay = addDays(today, 90)
  const list = people.data ?? []

  const save = () => {
    setProblem(null)
    const body = moving
      ? { plannedDate, ...(assignedTo && assignedTo !== visit.assignedTo?.id ? { assignedTo } : {}) }
      : { assignedTo, plannedDate, ...(note.trim() ? { note: note.trim() } : {}) }
    action.mutate(
      { id: ticket.id, action: moving ? 'change' : 'send', body },
      {
        onSuccess: () => {
          toast.success(moving ? 'Visit moved' : 'Visit planned', ticket.number)
          onClose()
        },
        onError: (error) => {
          setErrors(error.fieldErrors ?? {})
          if (error.code !== 'VALIDATION_ERROR' || !error.details?.length) setProblem(error.message)
        },
      },
    )
  }

  return (
    <Dialog
      open
      onClose={onClose}
      title={moving ? 'Move the visit' : 'Send for a visit'}
      description={moving ? undefined : 'The field executive gets it in their app with the customer’s address, and hears about every update on this ticket.'}
      size="sm"
      busy={action.isPending}
      dismissOnBackdrop={false}
      footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button onClick={save} loading={action.isPending} disabled={!assignedTo || !plannedDate || plannedDate < today || plannedDate > lastDay}>{moving ? 'Save' : 'Send'}</Button></>}
    >
      <div className="flex flex-col gap-4">
        {problem && <Alert>{problem}</Alert>}
        <FormField id="visit-person" label="Field executive" error={errors.assignedTo}>
          <SearchSelect
            id="visit-person"
            label="Field executive"
            value={assignedTo}
            onChange={setAssignedTo}
            placeholder={people.data ? (list.length ? 'Choose a person' : 'No field executives in your teams') : 'Loading people…'}
            disabled={!people.data || list.length === 0}
            options={list.map((person) => ({
              value: person.id,
              label: person.name,
              hint: [person.team, person.openTicketVisits ? `${person.openTicketVisits} open` : null].filter(Boolean).join(' · '),
            }))}
            searchPlaceholder="Search by name or team"
            data-autofocus
          />
        </FormField>
        <FormField id="visit-day" label="Day" error={errors.plannedDate} hint="Today, or up to 90 days ahead">
          <Input id="visit-day" type="date" min={today} max={lastDay} value={plannedDate} onChange={(event) => setPlannedDate(event.target.value)} />
        </FormField>
        {!moving && (
          <FormField id="visit-note" label="Note for the executive (optional)">
            <Textarea id="visit-note" rows={3} maxLength={500} value={note} onChange={(event) => setNote(event.target.value)} placeholder="e.g. Customer is home after 4 pm; check the left side" />
          </FormField>
        )}
      </div>
    </Dialog>
  )
}
