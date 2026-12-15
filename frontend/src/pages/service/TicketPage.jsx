import { useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router'
import { useTicket, useTicketAction, useUpdateTicket } from '../../api/service'
import { PageHeader } from '../../components/PageHeader'
import { AlertIcon, ChevronLeftIcon, FlagIcon, PhoneIcon, TicketIcon } from '../../components/icons'
import { useToast } from '../../components/toast/useToast'
import { Button } from '../../components/ui/Button'
import { ButtonLink } from '../../components/ui/ButtonLink'
import { Card } from '../../components/ui/Card'
import { Checkbox } from '../../components/ui/Checkbox'
import { EmptyState } from '../../components/ui/EmptyState'
import { Select } from '../../components/ui/Select'
import { Skeleton } from '../../components/ui/Skeleton'
import { Textarea } from '../../components/ui/Textarea'
import { useNow } from '../../hooks/useNow'
import { cn } from '../../lib/cn'
import { formatDateTime, formatRelativeTime } from '../../lib/format'
import { focusRing } from '../../lib/styles'
import { ContactReveal } from './ContactReveal'
import { FilesUpload, OpenFileButton } from './FileUpload'
import { ServiceTimeline } from './ServiceTimeline'
import { spanLabel, useServiceLookups } from './serviceFormat'
import { PriorityPill, SlaChip, TicketStatusPill } from './TicketBits'
import { AssignTicketDialog, CloseTicketDialog, ReopenTicketDialog, WaitTicketDialog } from './TicketDialogs'
import { TicketVisitCard } from './TicketVisitCard'

/** One ticket: what's wrong, who it's for, how long is left, and everything done so far. */
export function TicketPage() {
  const { ticketId } = useParams()
  const query = useTicket(ticketId)
  if (query.isError) {
    return (
      <EmptyState
        icon={AlertIcon}
        tone="rose"
        title={query.error.status === 404 ? 'Ticket not found' : 'Can’t load this ticket'}
        description={query.error.status === 404 ? 'It may be someone else’s, or the link is wrong.' : query.error.message}
        action={<ButtonLink to="/tickets" variant="secondary">Back to tickets</ButtonLink>}
      />
    )
  }
  if (!query.data) return <Skeleton className="h-96 rounded-card" />
  return <TicketView data={query.data} />
}

function Detail({ label, children }) {
  return (
    <div className="flex min-w-0 flex-col gap-0.5">
      <span className="text-[0.75rem] text-muted">{label}</span>
      <span className="text-[0.875rem] break-words text-ink">{children}</span>
    </div>
  )
}

function TicketView({ data }) {
  const { ticket, customer, events, files, otherOpen, visit } = data
  const lookups = useServiceLookups()
  const navigate = useNavigate()
  const toast = useToast()
  const action = useTicketAction()
  const now = useNow()
  const [dialog, setDialog] = useState(null) // 'close' | 'wait' | 'assign' | 'reopen'
  const actions = ticket.actions

  const quick = (name, success) =>
    action.mutate(
      { id: ticket.id, action: name },
      {
        onSuccess: () => toast.success(success, ticket.number),
        onError: (error) => toast.error('Couldn’t do that', error.message),
      },
    )

  // The one thing to do next, for the phone's bottom bar.
  const primary = actions.take
    ? { label: 'Take it', run: () => quick('take', 'Ticket is yours') }
    : actions.resume
      ? { label: 'Resume', run: () => quick('resume', 'Back in progress') }
      : actions.close
        ? { label: 'Close ticket', run: () => setDialog('close') }
        : actions.reopen
          ? { label: 'Reopen', run: () => setDialog('reopen') }
          : actions.followUp
            ? { label: 'Log a follow-up', run: () => navigate(`/tickets/new?customer=${customer?.id}&previous=${ticket.id}`) }
            : null

  const secondary = [
    actions.assign && { key: 'assign', label: ticket.assignedTo ? 'Reassign' : 'Assign', run: () => setDialog('assign') },
    actions.wait && { key: 'wait', label: 'Put on hold', run: () => setDialog('wait') },
  ].filter(Boolean)

  const sla = ticket.sla
  const dueText = !ticket.isOpen
    ? ticket.resolution?.closedAt && `Closed ${formatDateTime(ticket.resolution.closedAt)}`
    : sla.paused
      ? 'On hold: the clock is stopped'
      : `Due ${formatDateTime(sla.dueAt)}`

  return (
    <div className="flex flex-col gap-5 pb-24 lg:pb-0">
      <div className="flex flex-col gap-2">
        <Link to="/tickets" className={cn('flex w-fit items-center gap-1 text-[0.8125rem] font-semibold text-muted hover:text-ink', focusRing)}>
          <ChevronLeftIcon size={16} /> Tickets
        </Link>
        <PageHeader
          title={ticket.subject}
          eyebrow={[ticket.number, lookups.brand(ticket.brand), lookups.ticketCategory(ticket.category)].join(' · ')}
          badge={
            <span className="flex flex-wrap items-center gap-1.5">
              <TicketStatusPill ticket={ticket} size="md" />
              <PriorityPill priority={ticket.priority} size="md" />
              <SlaChip ticket={ticket} now={now} className="py-1 text-[0.8125rem]" />
              {ticket.escalated && ticket.isOpen && (
                <span className="inline-flex items-center gap-1 rounded-full bg-rose px-2 py-1 text-[0.8125rem] font-semibold text-rose-ink"><FlagIcon size={13} /> Escalated</span>
              )}
            </span>
          }
          actions={
            (primary || secondary.length > 0) && (
              <div className="hidden flex-wrap gap-2 lg:flex">
                {secondary.map((item) => <Button key={item.key} variant="secondary" onClick={item.run}>{item.label}</Button>)}
                {primary && <Button onClick={primary.run} loading={action.isPending}>{primary.label}</Button>}
              </div>
            )
          }
        />
      </div>

      {otherOpen.length > 0 && (
        <p className="rounded-control bg-sun/50 px-4 py-2.5 text-[0.84375rem] text-sun-ink">
          This customer has {otherOpen.length === 1 ? 'another open ticket' : `${otherOpen.length} other open tickets`}:{' '}
          {otherOpen.map((other, index) => (
            <span key={other.id}>
              {index > 0 && ', '}
              <Link to={`/tickets/${other.id}`} className="font-semibold underline tabular-nums">{other.number}</Link>
            </span>
          ))}
        </p>
      )}

      <div className="grid items-start gap-5 lg:grid-cols-[22rem_1fr]">
        <div className="flex flex-col gap-5">
          {customer && (
            <Card className="gap-4 px-5 py-5">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <h2 className="text-[0.9375rem] font-bold">{customer.name}</h2>
                  <p className="text-[0.78125rem] text-muted">{customer.code}</p>
                </div>
                <Link to={`/customers/${customer.id}`} className="text-[0.8125rem] font-semibold text-accent-ink hover:underline">Customer page</Link>
              </div>
              <ContactReveal customer={customer} />
            </Card>
          )}
          <Card className="gap-4 px-5 py-5">
            <h2 className="text-[0.9375rem] font-bold">Details</h2>
            <div className="grid grid-cols-2 gap-x-4 gap-y-3.5">
              <Detail label="With">{ticket.assignedTo?.name ?? <span className="text-muted">Team queue{ticket.team ? ` · ${ticket.team.name}` : ''}</span>}</Detail>
              <Detail label="Time">{dueText}</Detail>
              <Detail label="Product">
                {ticket.warranty?.id ? (
                  <>
                    {ticket.warranty.product || ticket.product}
                    <span className="block text-[0.75rem] text-muted">{[ticket.warranty.code, ticket.warranty.serialNo].filter(Boolean).join(' · ')}</span>
                  </>
                ) : (
                  ticket.product || <span className="text-muted">Not given</span>
                )}
              </Detail>
              <Detail label="Came by">{lookups.ticketChannel(ticket.channel)}</Detail>
              <Detail label="Logged">
                {formatDateTime(ticket.createdAt)}
                {ticket.createdBy && <span className="block text-[0.75rem] text-muted">by {ticket.createdBy.name}</span>}
              </Detail>
              <Detail label="First response">
                {sla.firstResponseAt ? (
                  <>
                    {formatRelativeTime(sla.firstResponseAt)}
                    {sla.firstResponseDueAt && new Date(sla.firstResponseAt) > new Date(sla.firstResponseDueAt) && <span className="block text-[0.75rem] text-rose-ink">Later than the target</span>}
                  </>
                ) : sla.firstResponseDueAt && ticket.isOpen ? (
                  <span className={cn(new Date(sla.firstResponseDueAt).getTime() < now ? 'text-rose-ink' : 'text-ink-2')}>
                    {new Date(sla.firstResponseDueAt).getTime() < now ? `Call them: ${spanLabel(now - new Date(sla.firstResponseDueAt).getTime())} late` : `Call within ${spanLabel(new Date(sla.firstResponseDueAt).getTime() - now)}`}
                  </span>
                ) : (
                  <span className="text-muted">—</span>
                )}
              </Detail>
              {ticket.previousTicket && (
                <Detail label="Follows">
                  <Link to={`/tickets/${ticket.previousTicket.id}`} className="font-semibold text-accent-ink underline tabular-nums">{ticket.previousTicket.number}</Link>
                </Detail>
              )}
              {ticket.reopenCount > 0 && <Detail label="Reopened">{ticket.reopenCount === 1 ? 'Once' : `${ticket.reopenCount} times`}</Detail>}
            </div>
            {actions.edit && <EditBits ticket={ticket} />}
          </Card>
          <TicketVisitCard ticket={ticket} visit={visit} canInspect={Boolean(actions.inspect)} />
        </div>

        <div className="flex min-w-0 flex-col gap-5">
          {(ticket.description || ticket.resolution) && (
            <Card className="gap-3 px-5 py-5">
              {ticket.description && <p className="text-[0.9375rem] break-words whitespace-pre-line text-ink">{ticket.description}</p>}
              {ticket.resolution && (
                <div className={cn('flex flex-col gap-2 rounded-control bg-page px-4 py-3', ticket.description && 'mt-1')}>
                  <p className="text-[0.84375rem] font-semibold">
                    {lookups.resolution(ticket.resolution.code)}
                    {ticket.resolution.closedBy && <span className="font-normal text-muted"> · {ticket.resolution.closedBy.name}</span>}
                  </p>
                  {ticket.resolution.note && <p className="text-[0.84375rem] whitespace-pre-line text-ink-2">{ticket.resolution.note}</p>}
                  {ticket.resolution.customerMessage && (
                    <p className="border-t border-line-soft pt-2 text-[0.8125rem] whitespace-pre-line text-muted">
                      <span className="font-semibold text-ink-2">Told the customer: </span>
                      {ticket.resolution.customerMessage}
                    </p>
                  )}
                </div>
              )}
            </Card>
          )}

          <Card className="gap-4 px-5 py-5">
            <h2 className="text-[0.9375rem] font-bold">Photos and files</h2>
            {files.length > 0 && (
              <div className="flex flex-wrap gap-2">
                {files.map((file) => <OpenFileButton key={file.id} fileId={file.id}>{file.name || (file.mime === 'application/pdf' ? 'PDF' : 'Photo')}</OpenFileButton>)}
              </div>
            )}
            {actions.attach && <AddFiles ticket={ticket} />}
          </Card>

          <Card className="gap-4 px-5 py-5">
            <h2 className="text-[0.9375rem] font-bold">Timeline</h2>
            {actions.note && <Composer ticket={ticket} customer={customer} />}
            <ServiceTimeline events={events} />
          </Card>
        </div>
      </div>

      {(primary || secondary.length > 0) && (
        <div className="fixed inset-x-0 bottom-0 z-20 flex gap-2 border-t border-line-soft bg-surface/95 px-4 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] backdrop-blur lg:hidden">
          {secondary.map((item) => <Button key={item.key} variant="secondary" className="flex-1 px-3" onClick={item.run}>{item.label}</Button>)}
          {primary && <Button className="flex-1 px-3" onClick={primary.run} loading={action.isPending}>{primary.label}</Button>}
        </div>
      )}

      {dialog === 'close' && <CloseTicketDialog ticket={ticket} customer={customer} onClose={() => setDialog(null)} />}
      {dialog === 'wait' && <WaitTicketDialog ticket={ticket} onClose={() => setDialog(null)} />}
      {dialog === 'assign' && <AssignTicketDialog ticket={ticket} onClose={() => setDialog(null)} />}
      {dialog === 'reopen' && <ReopenTicketDialog ticket={ticket} onClose={() => setDialog(null)} />}
    </div>
  )
}

/** Priority and kind, changed in place by whoever handles the ticket. */
function EditBits({ ticket }) {
  const lookups = useServiceLookups()
  const update = useUpdateTicket()
  const toast = useToast()
  const change = (field, value) =>
    update.mutate(
      { id: ticket.id, [field]: value },
      {
        onSuccess: () => toast.success(field === 'category' ? 'Kind changed: time to resolve updated' : 'Priority changed', ticket.number),
        onError: (error) => toast.error('Couldn’t change it', error.message),
      },
    )
  return (
    <div className="grid grid-cols-2 gap-3 border-t border-line-soft pt-4">
      <Select variant="filter" aria-label="Priority" value={ticket.priority} onChange={(event) => change('priority', event.target.value)} disabled={update.isPending} className="h-10 text-[0.8125rem]">
        {(lookups.config?.ticketPriorities ?? []).map((item) => <option key={item.key} value={item.key}>{item.label} priority</option>)}
      </Select>
      <Select variant="filter" aria-label="Kind" value={ticket.category} onChange={(event) => change('category', event.target.value)} disabled={update.isPending} className="h-10 text-[0.8125rem]">
        {(lookups.config?.ticketCategories ?? []).map((item) => <option key={item.key} value={item.key}>{item.label}</option>)}
      </Select>
    </div>
  )
}

function AddFiles({ ticket }) {
  const action = useTicketAction()
  const toast = useToast()
  const [pending, setPending] = useState([])
  const attach = (files) => {
    const fresh = files.filter((file) => !pending.some((item) => item.id === file.id))
    setPending(files)
    if (fresh.length === 0) return
    action.mutate(
      { id: ticket.id, action: 'attachments', body: { fileIds: fresh.map((file) => file.id) } },
      {
        onSuccess: () => {
          toast.success(fresh.length === 1 ? 'File added' : `${fresh.length} files added`, ticket.number)
          setPending([])
        },
        onError: (error) => toast.error('Couldn’t add them', error.message),
      },
    )
  }
  return <FilesUpload id="ticket-add-files" value={pending} onChange={attach} label="Add photos or PDFs" />
}

/** Add a note or log a call. A call counts as the first response to the customer. */
function Composer({ ticket, customer }) {
  const lookups = useServiceLookups()
  const action = useTicketAction()
  const toast = useToast()
  const [kind, setKind] = useState('note')
  const [text, setText] = useState('')
  const [outcome, setOutcome] = useState('reached')
  const [contacted, setContacted] = useState(false)
  const ready = kind === 'call' || text.trim().length > 0
  const save = () =>
    action.mutate(
      { id: ticket.id, action: 'notes', body: { kind, text: text.trim(), outcome: kind === 'call' ? outcome : undefined, contacted: kind === 'note' ? contacted : undefined } },
      {
        onSuccess: () => {
          toast.success(kind === 'call' ? 'Call logged' : 'Note added', ticket.number)
          setText('')
          setContacted(false)
        },
        onError: (error) => toast.error('Couldn’t save it', error.message),
      },
    )
  const tab = (key, label, Icon) => (
    <button
      type="button"
      role="tab"
      aria-selected={kind === key}
      onClick={() => setKind(key)}
      className={cn('flex h-9 cursor-pointer items-center gap-1.5 rounded-lg px-3 text-[0.8125rem] font-semibold', kind === key ? 'bg-surface text-ink shadow-xs' : 'text-muted hover:text-ink', focusRing)}
    >
      <Icon size={15} /> {label}
    </button>
  )
  return (
    <div className="flex flex-col gap-3 rounded-control border border-line p-3">
      <div role="tablist" aria-label="Add to the timeline" className="flex w-fit gap-1 rounded-xl bg-page p-1">
        {tab('note', 'Note', TicketIcon)}
        {tab('call', 'Call', PhoneIcon)}
      </div>
      {kind === 'call' && (
        <div className="flex flex-col gap-2">
          {customer?.phoneDial && (
            <a href={`tel:${customer.phoneDial}`} className="w-fit text-[0.84375rem] font-semibold text-accent-ink underline">Call {customer.phone}</a>
          )}
          <Select aria-label="How did the call go" value={outcome} onChange={(event) => setOutcome(event.target.value)} className="h-10 text-[0.84375rem]">
            {(lookups.config?.ticketCallOutcomes ?? []).map((item) => <option key={item.key} value={item.key}>{item.label}</option>)}
          </Select>
        </div>
      )}
      <Textarea aria-label={kind === 'call' ? 'What was said' : 'Note'} rows={2} value={text} onChange={(event) => setText(event.target.value)} placeholder={kind === 'call' ? 'What was said (optional)' : 'What happened, what’s next'} />
      <div className="flex flex-wrap items-center justify-between gap-2">
        {kind === 'note' ? (
          <label className="flex items-center gap-2 text-[0.8125rem] text-ink-2">
            <Checkbox checked={contacted} onChange={() => setContacted((value) => !value)} /> I contacted the customer
          </label>
        ) : (
          <span />
        )}
        <Button size="sm" onClick={save} loading={action.isPending} disabled={!ready}>{kind === 'call' ? 'Log call' : 'Add note'}</Button>
      </div>
    </div>
  )
}
