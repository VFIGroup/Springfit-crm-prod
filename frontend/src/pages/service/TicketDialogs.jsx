import { useState } from 'react'
import { useServicePeople, useTicketAction } from '../../api/service'
import { useToast } from '../../components/toast/useToast'
import { Alert } from '../../components/ui/Alert'
import { Button } from '../../components/ui/Button'
import { Dialog } from '../../components/ui/Dialog'
import { FormField } from '../../components/ui/FormField'
import { SearchSelect } from '../../components/ui/SearchSelect'
import { Select } from '../../components/ui/Select'
import { Textarea } from '../../components/ui/Textarea'
import { useServiceLookups } from './serviceFormat'

/** Runs one ticket action with a toast; field errors and problems come back for the dialog. */
function useRun(ticket, onClose) {
  const action = useTicketAction()
  const toast = useToast()
  const [problem, setProblem] = useState(null)
  const [errors, setErrors] = useState({})
  const run = (name, body, success) => {
    setProblem(null)
    setErrors({})
    action.mutate(
      { id: ticket.id, action: name, body },
      {
        onSuccess: () => {
          toast.success(success, ticket.number)
          onClose()
        },
        onError: (error) => {
          setErrors(error.fieldErrors ?? {})
          if (error.code !== 'VALIDATION_ERROR' || !error.details?.length) setProblem(error.message)
        },
      },
    )
  }
  return { run, busy: action.isPending, problem, errors }
}

/** Customer-facing wording to start from, per resolution (the person edits it). */
const MESSAGE_STARTS = {
  resolved: 'We have sorted out the issue you reported. Thank you for your patience.',
  info_given: 'We hope the information we shared helps. Thank you for contacting us.',
  not_our_product: 'We checked and this product was not sold by us, so we are unable to help with it.',
  duplicate: '',
  no_response: 'We tried to reach you several times but could not get through, so we have closed this request.',
  other: '',
}

export function CloseTicketDialog({ ticket, customer, onClose }) {
  const lookups = useServiceLookups()
  const { run, busy, problem, errors } = useRun(ticket, onClose)
  const [resolution, setResolution] = useState('resolved')
  const [note, setNote] = useState('')
  const [message, setMessage] = useState(MESSAGE_STARTS.resolved)
  const [touched, setTouched] = useState(false)
  const emailable = Boolean(customer?.email) && customer?.emailUpdates !== false
  const resolutions = (lookups.config?.ticketResolutions ?? []).filter((item) => item.key !== 'claim_closed')

  return (
    <Dialog
      open
      onClose={onClose}
      title={`Close ${ticket.number}`}
      size="md"
      busy={busy}
      dismissOnBackdrop={false}
      footer={<><Button variant="secondary" onClick={onClose}>Not yet</Button><Button onClick={() => run('close', { resolution, note: note.trim(), customerMessage: message.trim() || undefined }, 'Ticket closed')} loading={busy} disabled={note.trim().length < 3}>Close ticket</Button></>}
    >
      <div className="flex flex-col gap-4">
        {problem && <Alert>{problem}</Alert>}
        <FormField id="close-resolution" label="Outcome" error={errors.resolution}>
          <Select
            id="close-resolution"
            value={resolution}
            onChange={(event) => {
              setResolution(event.target.value)
              if (!touched) setMessage(MESSAGE_STARTS[event.target.value] ?? '')
            }}
          >
            {resolutions.map((item) => <option key={item.key} value={item.key}>{item.label}</option>)}
          </Select>
        </FormField>
        <FormField id="close-note" label="What was done (for the team)" hint="Stays in the CRM. The customer never sees it." error={errors.note}>
          <Textarea id="close-note" rows={3} value={note} onChange={(event) => setNote(event.target.value)} data-autofocus />
        </FormField>
        <FormField
          id="close-message"
          label="Message for the customer"
          hint={emailable ? 'Emailed to the customer (if customer emails are switched on). Leave empty to send nothing.' : 'This customer has no email for updates, so nothing is sent. It’s kept on the ticket.'}
          error={errors.customerMessage}
        >
          <Textarea id="close-message" rows={3} value={message} onChange={(event) => { setMessage(event.target.value); setTouched(true) }} />
        </FormField>
      </div>
    </Dialog>
  )
}

/**
 * Move to another stage. The two "waiting on others" stages pause the clock; pick-up stages ask
 * for the pick-up partner (kept on the ticket for the next one).
 */
export function StatusDialog({ ticket, status, onClose }) {
  const lookups = useServiceLookups()
  const { run, busy, problem, errors } = useRun(ticket, onClose)
  const info = lookups.ticketStatus(status)
  const [note, setNote] = useState('')
  const [partner, setPartner] = useState(ticket.fulfilment?.pickupPartner ?? '')
  const [details, setDetails] = useState('')
  const ready = !info.pickup || partner
  const save = () =>
    run(
      'status',
      {
        status,
        note: note.trim() || undefined,
        ...(info.pickup && { pickupPartner: partner, pickupDetails: details.trim() || undefined }),
      },
      `Now ${info.label}`,
    )
  return (
    <Dialog
      open
      onClose={onClose}
      title={`Move to ${info.label}`}
      description={
        info.pausesSla
          ? 'Waiting on someone else: the time to resolve pauses until the ticket moves on.'
          : lookups.ticketStatus(ticket.status).pausesSla
            ? 'The time to resolve starts again from where it paused.'
            : info.hint
      }
      size="md"
      busy={busy}
      dismissOnBackdrop={false}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
          <Button onClick={save} loading={busy} disabled={!ready}>Move to {info.label}</Button>
        </>
      }
    >
      <div className="flex flex-col gap-4">
        {problem && <Alert>{problem}</Alert>}
        {info.pickup && (
          <>
            <FormField id="status-partner" label="Pick-up partner" error={errors.pickupPartner}>
              <Select id="status-partner" value={partner} onChange={(event) => setPartner(event.target.value)} data-autofocus>
                <option value="">Choose the partner</option>
                {(lookups.config?.pickupPartners ?? []).map((item) => <option key={item.key} value={item.key}>{item.label}</option>)}
              </Select>
            </FormField>
            <FormField id="status-details" label="Pick-up details (optional)" hint="Docket number, pick-up day, contact at the warehouse" error={errors.pickupDetails}>
              <Textarea id="status-details" rows={2} value={details} onChange={(event) => setDetails(event.target.value)} />
            </FormField>
          </>
        )}
        <FormField id="status-note" label="Note for the timeline (optional)" error={errors.note}>
          <Textarea
            id="status-note"
            rows={3}
            value={note}
            onChange={(event) => setNote(event.target.value)}
            placeholder={info.pausesSla ? 'e.g. Dealer will send photos of the packed mattress by Friday' : 'What happened, what’s next'}
            data-autofocus={!info.pickup || undefined}
          />
        </FormField>
      </div>
    </Dialog>
  )
}

export function AssignTicketDialog({ ticket, onClose }) {
  const people = useServicePeople()
  const { run, busy, problem } = useRun(ticket, onClose)
  const [userId, setUserId] = useState(ticket.assignedTo?.id ?? '')
  return (
    <Dialog
      open
      onClose={onClose}
      title={`Give ${ticket.number} to`}
      size="sm"
      busy={busy}
      dismissOnBackdrop={false}
      footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button onClick={() => run('assign', { userId: userId || null }, userId ? 'Ticket assigned' : 'Back in the queue')} loading={busy}>Save</Button></>}
    >
      <div className="flex flex-col gap-4">
        {problem && <Alert>{problem}</Alert>}
        <FormField id="assign-person" label="Person">
          <SearchSelect
            id="assign-person"
            label="Person"
            value={userId}
            onChange={setUserId}
            emptyLabel="Nobody: back to the team queue"
            placeholder={people.isPending ? 'Loading people…' : 'Choose someone'}
            disabled={people.isPending}
            options={(people.data ?? []).map((item) => ({
              value: item.id,
              label: item.name,
              hint: [item.team, `${item.openTickets} open`].filter(Boolean).join(' · '),
            }))}
            searchPlaceholder="Search by name or team"
            data-autofocus
          />
        </FormField>
      </div>
    </Dialog>
  )
}

export function ReopenTicketDialog({ ticket, onClose }) {
  const { run, busy, problem, errors } = useRun(ticket, onClose)
  const [reason, setReason] = useState('')
  return (
    <Dialog
      open
      onClose={onClose}
      title={`Reopen ${ticket.number}?`}
      description="It gets a fresh time to resolve."
      size="md"
      busy={busy}
      footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button onClick={() => run('reopen', { reason: reason.trim() }, 'Ticket reopened')} loading={busy} disabled={reason.trim().length < 3}>Reopen</Button></>}
    >
      <div className="flex flex-col gap-4">
        {problem && <Alert>{problem}</Alert>}
        <FormField id="reopen-reason" label="Why" error={errors.reason}>
          <Textarea id="reopen-reason" rows={3} value={reason} onChange={(event) => setReason(event.target.value)} placeholder="e.g. Customer called back: still sagging" data-autofocus />
        </FormField>
      </div>
    </Dialog>
  )
}
