import { useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router'
import { useTicket, useTicketAction } from '../../api/service'
import {
  AlertIcon,
  BoxIcon,
  CheckCircleIcon,
  ChevronLeftIcon,
  ClockIcon,
  ContactIcon,
  FileIcon,
  FlagIcon,
  NoteIcon,
  PhoneIcon,
  RouteIcon,
  TagIcon,
  TicketIcon,
  UsersIcon,
} from '../../components/icons'
import { useToast } from '../../components/toast/useToast'
import { Button } from '../../components/ui/Button'
import { ButtonLink } from '../../components/ui/ButtonLink'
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
import { PriorityPill, SlaChip } from './TicketBits'
import { AssignTicketDialog, CloseTicketDialog, ReopenTicketDialog, StatusDialog } from './TicketDialogs'
import {
  ComplaintSection,
  Detail,
  DetailGrid,
  FulfilmentSection,
  PaymentSection,
  ProductSection,
  SectionCard,
  StageMenu,
  StageProgress,
} from './TicketSections'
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

function TicketView({ data }) {
  const { ticket, customer, events, files, otherOpen, visit } = data
  const lookups = useServiceLookups()
  const navigate = useNavigate()
  const toast = useToast()
  const action = useTicketAction()
  const now = useNow()
  const [dialog, setDialog] = useState(null) // { kind: 'close' | 'assign' | 'reopen' | 'status', status? }
  const actions = ticket.actions
  const open = (kind, extra) => setDialog({ kind, ...extra })

  const quick = (name, success) =>
    action.mutate(
      { id: ticket.id, action: name },
      {
        onSuccess: () => toast.success(success, ticket.number),
        onError: (error) => toast.error('Couldn’t do that', error.message),
      },
    )

  // One main button; Close stays reachable whenever it's allowed.
  const buttons = [
    actions.take && { key: 'take', label: 'Take it', run: () => quick('take', 'Ticket is yours') },
    actions.close && { key: 'close', label: 'Close ticket', run: () => open('close') },
    actions.reopen && { key: 'reopen', label: 'Reopen', run: () => open('reopen') },
    actions.followUp && { key: 'follow', label: 'Log a follow-up', run: () => navigate(`/tickets/new?customer=${customer?.id}&previous=${ticket.id}`) },
    actions.assign && { key: 'assign', label: ticket.assignedTo ? 'Reassign' : 'Assign', run: () => open('assign') },
  ].filter(Boolean)
  const [primary, ...secondary] = buttons

  const pickStage = (next) => {
    if (next === ticket.status) return
    if (next === '__close') open('close')
    else open('status', { status: next })
  }

  const fromLabel = ticket.source && ticket.source !== 'customer' ? `From ${lookups.ticketSource(ticket.source)}` : null

  return (
    <div className="flex flex-col gap-5 pb-24 lg:pb-0">
      {/* Header: what it is, where it stands, what to do */}
      <div className="flex flex-col gap-3">
        <Link to="/tickets" className={cn('flex w-fit items-center gap-1 text-[0.8125rem] font-semibold text-muted hover:text-ink', focusRing)}>
          <ChevronLeftIcon size={16} /> Tickets
        </Link>
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="flex min-w-0 flex-col gap-1.5">
            <p className="flex flex-wrap items-center gap-x-2 text-[0.8125rem] font-semibold text-muted">
              <span className="text-ink-2 tabular-nums">{ticket.number}</span>
              <span aria-hidden="true">·</span>
              <span>{lookups.brand(ticket.brand)}</span>
              <span aria-hidden="true">·</span>
              <span>{lookups.ticketCategory(ticket.category)}</span>
              {fromLabel && (
                <>
                  <span aria-hidden="true">·</span>
                  <span>{fromLabel}</span>
                </>
              )}
            </p>
            <h1 className="text-[1.5rem] leading-tight font-bold tracking-tight text-ink sm:text-[1.75rem]">{ticket.subject}</h1>
            <div className="mt-1 flex flex-wrap items-center gap-2">
              <StageMenu
                ticket={ticket}
                canChange={Boolean(actions.status)}
                canClose={Boolean(actions.close)}
                onPick={pickStage}
                className="w-full sm:w-auto"
              />
              <SlaChip ticket={ticket} now={now} className="py-1.5 text-[0.8125rem]" />
              <PriorityPill priority={ticket.priority} size="md" />
              {ticket.escalated && ticket.isOpen && (
                <span className="inline-flex items-center gap-1 rounded-full bg-rose px-2.5 py-1.5 text-[0.8125rem] font-semibold text-rose-ink"><FlagIcon size={13} /> Escalated</span>
              )}
              <span className="text-[0.8125rem] text-muted">
                {ticket.assignedTo ? <>With <span className="font-semibold text-ink-2">{ticket.assignedTo.name}</span></> : `In the ${ticket.team?.name ?? 'team'} queue`}
              </span>
            </div>
          </div>
          {buttons.length > 0 && (
            <div className="hidden flex-wrap gap-2 lg:flex">
              {secondary.map((item) => <Button key={item.key} variant="secondary" onClick={item.run}>{item.label}</Button>)}
              <Button onClick={primary.run} loading={action.isPending}>{primary.label}</Button>
            </div>
          )}
        </div>
      </div>

      <StageProgress ticket={ticket} events={events} />

      <div className="grid items-start gap-5 lg:grid-cols-[minmax(0,1fr)_22rem]">
        {/* Main: the case itself */}
        <div className="flex min-w-0 flex-col gap-5">
          {ticket.resolution && <ResolutionCard ticket={ticket} />}
          <ComplaintSection key={`c-${ticket.lastActivityAt}`} ticket={ticket} canEdit={Boolean(actions.edit)} icon={NoteIcon} />
          <ProductSection key={`p-${ticket.lastActivityAt}`} ticket={ticket} canEdit={Boolean(actions.edit)} icon={BoxIcon} />
          <FulfilmentSection key={`f-${ticket.lastActivityAt}`} ticket={ticket} canEdit={Boolean(actions.edit)} icon={RouteIcon} />
          <PaymentSection key={`m-${ticket.lastActivityAt}`} ticket={ticket} canEdit={Boolean(actions.edit)} icon={TagIcon} />
          <SectionCard icon={ClockIcon} title="Timeline" aside={`${events.length} ${events.length === 1 ? 'entry' : 'entries'}`}>
            <div className="flex flex-col gap-5">
              {actions.note && <Composer ticket={ticket} customer={customer} />}
              <ServiceTimeline events={events} />
            </div>
          </SectionCard>
        </div>

        {/* Side: who, with whom, visit, files */}
        <div className="flex min-w-0 flex-col gap-5">
          {customer && (
            <SectionCard
              icon={ContactIcon}
              title={customer.name}
              aside={customer.code}
              action={<Link to={`/customers/${customer.id}`} className="flex-none text-[0.8125rem] font-semibold text-accent-ink hover:underline">Open</Link>}
            >
              <div className="flex flex-col gap-3">
                {otherOpen.length > 0 && (
                  <p className="rounded-xl bg-sun/60 px-3 py-2 text-[0.8125rem] text-sun-ink">
                    {otherOpen.length === 1 ? 'Another open ticket' : `${otherOpen.length} other open tickets`}:{' '}
                    {otherOpen.map((other, index) => (
                      <span key={other.id}>
                        {index > 0 && ', '}
                        <Link to={`/tickets/${other.id}`} className="font-semibold underline tabular-nums">{other.number}</Link>
                      </span>
                    ))}
                  </p>
                )}
                <ContactReveal customer={customer} />
              </div>
            </SectionCard>
          )}
          <AssignmentCard ticket={ticket} now={now} />
          <TicketVisitCard ticket={ticket} visit={visit} canInspect={Boolean(actions.inspect)} />
          <SectionCard icon={FileIcon} title="Photos and files" aside={files.length ? String(files.length) : undefined}>
            <div className="flex flex-col gap-3">
              {files.length > 0 ? (
                <div className="flex flex-wrap gap-2">
                  {files.map((file) => <OpenFileButton key={file.id} fileId={file.id}>{file.name || (file.mime === 'application/pdf' ? 'PDF' : 'Photo')}</OpenFileButton>)}
                </div>
              ) : (
                <p className="text-[0.8125rem] text-muted">Add photos of the product, the invoice or the packing.</p>
              )}
              {actions.attach && <AddFiles ticket={ticket} />}
            </div>
          </SectionCard>
        </div>
      </div>

      {buttons.length > 0 && (
        <div className="fixed inset-x-0 bottom-0 z-20 flex gap-2 border-t border-line-soft bg-surface/95 px-4 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] backdrop-blur lg:hidden">
          {secondary.slice(0, 1).map((item) => <Button key={item.key} variant="secondary" className="min-h-11 flex-1 px-3" onClick={item.run}>{item.label}</Button>)}
          <Button className="min-h-11 flex-1 px-3" onClick={primary.run} loading={action.isPending}>{primary.label}</Button>
        </div>
      )}

      {dialog?.kind === 'close' && <CloseTicketDialog ticket={ticket} customer={customer} onClose={() => setDialog(null)} />}
      {dialog?.kind === 'status' && <StatusDialog ticket={ticket} status={dialog.status} onClose={() => setDialog(null)} />}
      {dialog?.kind === 'assign' && <AssignTicketDialog ticket={ticket} onClose={() => setDialog(null)} />}
      {dialog?.kind === 'reopen' && <ReopenTicketDialog ticket={ticket} onClose={() => setDialog(null)} />}
    </div>
  )
}

function ResolutionCard({ ticket }) {
  const lookups = useServiceLookups()
  const { resolution } = ticket
  return (
    <div className="flex flex-col gap-2 rounded-section border border-mint-ink/20 bg-mint/50 px-5 py-4">
      <p className="flex flex-wrap items-center gap-2 text-[0.9375rem] font-bold text-mint-ink">
        <CheckCircleIcon size={18} /> Closed: {lookups.resolution(resolution.code)}
        <span className="text-[0.8125rem] font-normal text-ink-2">
          {resolution.closedBy && `by ${resolution.closedBy.name} · `}
          {formatDateTime(resolution.closedAt)}
        </span>
      </p>
      {resolution.note && <p className="text-[0.875rem] whitespace-pre-line text-ink">{resolution.note}</p>}
      {resolution.customerMessage && (
        <p className="border-t border-mint-ink/15 pt-2 text-[0.8125rem] whitespace-pre-line text-ink-2">
          <span className="font-semibold">Told the customer: </span>
          {resolution.customerMessage}
        </p>
      )}
    </div>
  )
}

/** Who has it, since when, who logged it, first response and time left: in one place. */
function AssignmentCard({ ticket, now }) {
  const lookups = useServiceLookups()
  const sla = ticket.sla
  const firstDue = sla.firstResponseDueAt && new Date(sla.firstResponseDueAt).getTime()
  return (
    <SectionCard icon={UsersIcon} title="Assignment">
      <DetailGrid className="sm:grid-cols-1">
        <Detail label="With">
          {ticket.assignedTo ? (
            <>
              {ticket.assignedTo.name}
              {ticket.assignedAt && <span className="block text-[0.75rem] text-muted">since {formatDateTime(ticket.assignedAt)}</span>}
            </>
          ) : (
            <span className="text-muted">Nobody yet: in the {ticket.team?.name ?? 'team'} queue</span>
          )}
        </Detail>
        <Detail label={ticket.isOpen ? (sla.paused ? 'Time to resolve' : 'Due') : 'Time to resolve'}>
          {!ticket.isOpen
            ? sla.met === null
              ? 'Not counted'
              : sla.met
                ? 'Closed in time'
                : 'Closed late'
            : sla.paused
              ? `Paused while ${lookups.ticketStatus(ticket.status).label.toLowerCase()}`
              : formatDateTime(sla.dueAt)}
        </Detail>
        <Detail label="First response">
          {sla.firstResponseAt ? (
            <>
              {formatRelativeTime(sla.firstResponseAt)}
              {firstDue && new Date(sla.firstResponseAt).getTime() > firstDue && <span className="block text-[0.75rem] text-rose-ink">Later than the target</span>}
            </>
          ) : firstDue && ticket.isOpen ? (
            <span className={cn(firstDue < now ? 'text-rose-ink' : 'text-ink-2')}>
              {firstDue < now ? `Call them: ${spanLabel(now - firstDue)} late` : `Call within ${spanLabel(firstDue - now)}`}
            </span>
          ) : null}
        </Detail>
        <Detail label="Logged">
          {formatDateTime(ticket.createdAt)}
          {ticket.createdBy && <span className="block text-[0.75rem] text-muted">by {ticket.createdBy.name}</span>}
        </Detail>
        {ticket.previousTicket && (
          <Detail label="Follows">
            <Link to={`/tickets/${ticket.previousTicket.id}`} className="font-semibold text-accent-ink underline tabular-nums">{ticket.previousTicket.number}</Link>
          </Detail>
        )}
        {ticket.reopenCount > 0 && <Detail label="Reopened">{ticket.reopenCount === 1 ? 'Once' : `${ticket.reopenCount} times`}</Detail>}
      </DetailGrid>
    </SectionCard>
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
    <div className="flex flex-col gap-3 border-b border-line-soft pb-5">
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
