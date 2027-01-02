import { useId, useState } from 'react'
import { useAddLeadNote, useLead, useLeadActivity, useMergeLeads } from '../../api/leads'
import { useCancelTransfer } from '../../api/notifications'
import { useAuth } from '../../auth/useAuth'
import { HotelBadge } from '../../components/HotelBadge'
import {
  BagIcon,
  ClockIcon,
  InboxIcon,
  MailIcon,
  MapPinIcon,
  NoteIcon,
  PhoneIcon,
  RefreshIcon,
  SparkleIcon,
  TagIcon,
  TransferIcon,
  UserPlusIcon,
  UsersIcon,
  XCircleIcon,
} from '../../components/icons'
import { useToast } from '../../components/toast/useToast'
import { useConfirm } from '../../components/confirm/useConfirm'
import { Avatar } from '../../components/ui/Avatar'
import { Button } from '../../components/ui/Button'
import { Eyebrow } from '../../components/ui/Card'
import { Dialog } from '../../components/ui/Dialog'
import { EmptyState } from '../../components/ui/EmptyState'
import { Pill } from '../../components/ui/Pill'
import { Skeleton } from '../../components/ui/Skeleton'
import { Textarea } from '../../components/ui/Textarea'
import { P } from '../../constants/permissions'
import { cn } from '../../lib/cn'
import { formatDateTime, formatRelativeTime } from '../../lib/format'
import { AiCallButton } from './AiCallButton'
import { LeadProgress } from './LeadProgress'
import { PhoneReveal } from './PhoneReveal'
import { TransferLeadDialog } from './TransferLeadDialog'
import { IvrCallHistory } from '../ivr/IvrCallHistory'
import { WhatsAppChat } from '../whatsapp/WhatsAppChat'
import { brandColor } from '../distribution/distributionFormat'
import { toneFor } from './leadFormat'
import { Link } from 'react-router'
import { formatRupees, saleItemLabel } from './saleFormat'

function Section({ title, action, children, className }) {
  return (
    <section className={cn('flex flex-col gap-3', className)}>
      <div className="flex items-center justify-between gap-3">
        <Eyebrow>{title}</Eyebrow>
        {action}
      </div>
      {children}
    </section>
  )
}

const CUSTOMER_PAGE_READERS = [P.CUSTOMER_VIEW, P.CUSTOMER_MANAGE, P.SERVICE_WORK, P.SERVICE_MANAGE]
const rupees = new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', maximumFractionDigits: 0 })
const orderDay = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' })

/** "Bought online": orders from the brand websites by the same phone number. Status is unchanged. */
function BoughtOnline({ purchases, canOpen }) {
  const [latest, ...older] = purchases
  const text = (order) =>
    `${order.number} · ${orderDay.format(new Date(`${order.day}T00:00:00Z`))} · ${rupees.format(order.total)}${order.cancelled ? ' · cancelled' : ''}`
  return (
    <div className="-mt-2 flex items-start gap-3 rounded-xl bg-mint px-3.5 py-3 text-mint-ink">
      <BagIcon size={18} className="mt-0.5 flex-none" />
      <div className="flex min-w-0 flex-col gap-0.5 text-[0.84375rem]">
        <span className="font-semibold">Bought online: {text(latest)}</span>
        {older.length > 0 && <span className="text-[0.78125rem]">Also {older.map((order) => order.number).join(', ')}</span>}
        {canOpen && (
          <Link to={`/customers/${latest.customerId}`} className="w-fit text-[0.78125rem] font-semibold underline-offset-2 hover:underline">
            Open customer
          </Link>
        )}
      </div>
    </div>
  )
}

/**
 * "Same person": the person's other leads (any brand), found by phone number or email. Another
 * brand's lead shows who has it, so two callers know of each other. A possible duplicate of the same
 * brand can be merged into this lead.
 */
function SamePerson({ lead, lookups }) {
  const merge = useMergeLeads(lead.id)
  const confirm = useConfirm()
  const toast = useToast()

  async function mergeIn(other) {
    const done = await confirm({
      title: `Merge ${other.name} into this lead?`,
      body:
        'Its timeline, calls, chat and phone number move to this lead, and its enquiries are added up. ' +
        'This lead keeps its owner and status. The other lead is then removed. This can’t be undone.',
      confirmLabel: 'Merge',
      action: () => merge.mutateAsync(other.id),
    })
    if (done) toast.success('Leads merged', `${other.name} is now part of this lead.`)
  }

  return (
    <Section title={`Same person · ${lead.samePerson.length}`}>
      <ul className="flex flex-col divide-y divide-line-soft rounded-control border border-line">
        {lead.samePerson.map((other) => {
          const status = lookups.status(other.status)
          const duplicate = other.brand === lead.brand && other.isOpen && lead.isOpen
          return (
            <li key={other.id} className="flex flex-wrap items-center gap-x-3 gap-y-2 px-3.5 py-2.5">
              <span className="size-2 flex-none rounded-full" style={{ background: brandColor(other.brand) }} />
              <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                <span className="flex flex-wrap items-center gap-1.5 text-[0.84375rem] font-semibold">
                  {other.canOpen ? (
                    <Link to={`/leads?lead=${other.id}`} className="truncate hover:underline">
                      {other.name}
                    </Link>
                  ) : (
                    <span className="truncate">{other.name}</span>
                  )}
                  <Pill tone={status.tone} size="sm">{status.label}</Pill>
                  {duplicate && <Pill tone="sun" size="sm">Possible duplicate</Pill>}
                </span>
                <span className="truncate text-[0.75rem] text-muted">
                  {[
                    lookups.brand(other.brand),
                    other.owner ? `with ${other.owner.name}` : other.isOpen ? 'waiting for an owner' : null,
                    other.match === 'email' ? 'same email, another number' : 'same number',
                    `${other.isOpen ? 'received' : 'closed'} ${formatRelativeTime(other.isOpen ? other.receivedAt : (other.closedAt ?? other.receivedAt))}`,
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                </span>
              </div>
              {other.canMerge && (
                <Button variant="soft" size="sm" className="h-8 rounded-lg" onClick={() => mergeIn(other)}>
                  Merge into this lead
                </Button>
              )}
            </li>
          )
        })}
      </ul>
    </Section>
  )
}

function Fact({ label, children, wide = false }) {
  return (
    <div className={cn('flex min-w-0 flex-col gap-0.5 rounded-xl bg-page px-3.5 py-2.5', wide && 'sm:col-span-2')}>
      <dt className="text-[0.6875rem] font-semibold text-muted">{label}</dt>
      <dd className="text-[0.84375rem] font-semibold wrap-break-word text-ink">{children}</dd>
    </div>
  )
}

const dash = <span className="font-normal text-muted">—</span>

function DrawerSkeleton() {
  return (
    <div className="flex flex-col gap-6" aria-busy="true" aria-label="Loading lead">
      <div className="flex gap-2">
        <Skeleton className="h-6 w-14 rounded-full" />
        <Skeleton className="h-6 w-16 rounded-full" />
      </div>
      <Skeleton className="h-28 w-full rounded-control" />
      <Skeleton className="h-20 w-full rounded-control" />
      <Skeleton className="h-40 w-full rounded-control" />
    </div>
  )
}

// ---- Timeline ----

const ACTIVITY_STYLE = {
  received: { icon: InboxIcon, tile: 'bg-sky text-sky-ink' },
  re_enquired: { icon: RefreshIcon, tile: 'bg-peach text-peach-ink' },
  assigned: { icon: UserPlusIcon, tile: 'bg-mint text-mint-ink' },
  note: { icon: NoteIcon, tile: 'bg-lavender text-lavender-ink' },
  call_logged: { icon: PhoneIcon, tile: 'bg-sky text-sky-ink' },
  status_changed: { icon: TagIcon, tile: 'bg-sun text-sun-ink' },
  transfer_requested: { icon: TransferIcon, tile: 'bg-lavender text-lavender-ink' },
  transferred: { icon: TransferIcon, tile: 'bg-mint text-mint-ink' },
  transfer_declined: { icon: XCircleIcon, tile: 'bg-rose text-rose-ink' },
  transfer_cancelled: { icon: XCircleIcon, tile: 'bg-neutral text-neutral-ink' },
  transfer_expired: { icon: ClockIcon, tile: 'bg-neutral text-neutral-ink' },
  handed_over: { icon: TransferIcon, tile: 'bg-sky text-sky-ink' },
  merged: { icon: UsersIcon, tile: 'bg-sun text-sun-ink' },
  ai_call: { icon: SparkleIcon, tile: 'bg-lavender text-lavender-ink' },
}

const TRANSFER_CANCEL_TEXT = {
  sender: 'Withdrawn by the sender',
  reassigned: 'Cancelled because the lead was reassigned',
  closed: 'Cancelled because the lead was closed',
  lead_changed: 'Cancelled because the lead changed hands',
}

// How an assignment happened, for the timeline.
const ASSIGNED_VIA = {
  ivr_desk: 'IVR desk rotation',
  ivr_take: 'Picked up on the IVR desk',
  ivr_assign: 'Given out on the IVR desk',
  returning_customer: 'Returning customer: back to the person who dealt with them',
  same_email: 'Same email as another of their leads',
}

const labelIn = (list, key) => list?.find((item) => item.key === key)?.label ?? key

function describeActivity(activity, lookups) {
  const { data = {} } = activity
  const via = data.source ? lookups.source(data.source).label : null
  const campaign = data.campaignName ?? data.formName
  switch (activity.type) {
    case 'received':
      return { title: `Lead received${via ? ` via ${via}` : ''}`, detail: [campaign, data.interest].filter(Boolean).join(' · ') }
    case 're_enquired':
      return { title: `Enquired again${via ? ` via ${via}` : ''}`, detail: [campaign, data.interest].filter(Boolean).join(' · ') }
    case 'assigned': {
      if (data.via === 'owner_left') {
        return { title: 'Back in the queue', detail: `${data.from?.user?.name || 'The owner'} no longer works in the CRM` }
      }
      const to = data.to?.user ? data.to.user.name : data.to?.team ? `${data.to.team.name} queue` : 'someone'
      const from = data.from?.user?.name ?? (data.from?.team ? `${data.from.team.name} queue` : null)
      const via =
        data.via === 'auto_distribution'
          ? `Automatic distribution${data.to?.team?.name ? ` · ${data.to.team.name}` : ''}`
          : data.via === 'round_robin' && data.to?.user
            ? 'Team rotation (round robin)'
            : (ASSIGNED_VIA[data.via] ?? '')
      const detail = [via, from ? `Previously with ${from}` : '']
      return { title: `Assigned to ${to}`, detail: detail.filter(Boolean).join(' · ') }
    }
    case 'transfer_requested':
      return { title: `${data.from?.name ?? 'Someone'} asked ${data.to?.name ?? 'a teammate'} to take this lead`, note: data.note }
    case 'transferred':
      return { title: `Transferred to ${data.to?.name}`, detail: `${data.to?.name} accepted the request from ${data.from?.name}` }
    case 'transfer_declined':
      return { title: `${data.to?.name} declined the transfer`, detail: `Stays with ${data.from?.name}` }
    case 'transfer_cancelled':
      return {
        title: `Transfer to ${data.to?.name} cancelled`,
        detail: TRANSFER_CANCEL_TEXT[data.reason] ?? '',
      }
    case 'transfer_expired':
      return { title: `Transfer to ${data.to?.name} expired`, detail: 'No answer within 48 hours' }
    case 'handed_over':
      if (data.via === 'ivr_answered') {
        return {
          title: `Given to ${data.to?.user?.name}`,
          detail: [`Answered the IVR call${data.agent ? ` (as ${data.agent})` : ''}`, data.to?.team?.name].filter(Boolean).join(' · '),
        }
      }
      if (data.via === 'ivr_pickup') {
        return {
          title: `Picked up by ${data.to?.user?.name}`,
          detail: ['From the Missed IVR list', data.to?.team?.name].filter(Boolean).join(' · '),
        }
      }
      return data.to?.user
        ? {
            title: `Handed over to ${data.to.user.name}`,
            detail: ['From the IVR desk', data.to.team?.name].filter(Boolean).join(' · '),
          }
        : {
            title: `Handed over to the ${lookups.brand(data.to?.brand)} team`,
            detail: 'From the IVR desk · shared out by the team rotation',
          }
    case 'merged': {
      const other = data.other ?? {}
      const detail = [
        other.source && `via ${lookups.source(other.source).label}`,
        other.status && lookups.status(other.status).label,
        other.receivedAt && `received ${formatDateTime(other.receivedAt)}`,
        other.enquiryCount > 1 && `${other.enquiryCount} enquiries`,
      ]
      return { title: `Merged with another lead for ${other.name ?? 'the same person'}`, detail: detail.filter(Boolean).join(' · ') }
    }
    case 'ai_call': {
      const spoke = data.result === 'answered'
      const results = { not_answered: 'no answer', busy: 'busy', failed: 'didn’t connect' }
      return {
        title:
          data.direction === 'outgoing'
            ? `The AI called: ${spoke ? 'they spoke' : (results[data.result] ?? data.result)}`
            : spoke
              ? 'The AI answered their call'
              : 'The AI picked up, but they didn’t speak',
        detail: [data.callback && 'Wants a call back', data.doNotCall && 'Asked not to be called by the AI again'].filter(Boolean).join(' · '),
      }
    }
    case 'note':
      return { title: 'Note', note: data.text }
    case 'call_logged':
      return {
        title: `Call ${data.attempt}: ${labelIn(lookups.config?.callOutcomes, data.outcome)}`,
        note: data.note,
      }
    case 'status_changed': {
      const detail = []
      if (data.followUpAt) detail.push(`Call back ${formatDateTime(data.followUpAt)}`)
      if (data.junkReason) detail.push(labelIn(lookups.config?.junkReasons, data.junkReason))
      if (data.junkNote) detail.push(data.junkNote)
      if (data.sale) {
        detail.push(`${data.sale.items.map(saleItemLabel).join(', ')}: ${formatRupees(data.sale.total)}`)
      }
      return {
        title: data.saleCorrected ? 'Sale corrected' : `${lookups.status(data.from).label} → ${lookups.status(data.to).label}`,
        detail: detail.join(' · ') || (activity.actor ? '' : 'They enquired again'),
        note: data.note,
      }
    }
    default:
      return { title: activity.type }
  }
}

function Timeline({ leadId, lookups }) {
  const activity = useLeadActivity(leadId)

  if (activity.isPending) {
    return (
      <div className="flex flex-col gap-3">
        <Skeleton className="h-12 w-full" />
        <Skeleton className="h-12 w-full" />
      </div>
    )
  }
  if (activity.isError) return <p className="text-[0.8125rem] text-muted">Couldn't load the timeline.</p>

  return (
    <ol className="flex flex-col">
      {activity.data.activities.map((entry, index, list) => {
        const style = ACTIVITY_STYLE[entry.type] ?? ACTIVITY_STYLE.note
        const Icon = style.icon
        const text = describeActivity(entry, lookups)
        const isLast = index === list.length - 1
        return (
          <li
            key={entry.id}
            className={cn('relative flex gap-3 pb-5 last:pb-0', entry.pending && 'opacity-60', index === 0 && 'motion-safe:animate-rise')}
          >
            {!isLast && <span aria-hidden="true" className="absolute top-9 bottom-1 left-4 w-px bg-line" />}
            <span className={cn('flex size-8 flex-none items-center justify-center rounded-xl', style.tile)}>
              <Icon size={16} />
            </span>
            <div className="flex min-w-0 flex-1 flex-col gap-1 pt-0.5">
              <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5">
                <span className="text-[0.84375rem] font-semibold text-ink">
                  {entry.type === 'note' ? (entry.data?.ai ? 'WhatsApp AI' : (entry.actor?.name ?? 'Someone')) : text.title}
                </span>
                <span className="text-xs text-muted" title={formatDateTime(entry.createdAt)}>
                  {entry.pending ? 'Saving…' : formatRelativeTime(entry.createdAt)}
                </span>
              </div>
              {text.note && (
                <p className="rounded-xl rounded-tl-sm bg-page px-3.5 py-2.5 text-[0.84375rem] leading-relaxed whitespace-pre-wrap text-ink-2">
                  {text.note}
                </p>
              )}
              {text.detail && <span className="text-[0.78125rem] text-muted">{text.detail}</span>}
              {entry.type !== 'note' && entry.actor && (
                <span className="text-xs text-muted">By {entry.actor.name}</span>
              )}
            </div>
          </li>
        )
      })}
    </ol>
  )
}

function NoteComposer({ leadId, maxLength }) {
  const id = useId()
  const toast = useToast()
  const { user } = useAuth()
  const addNote = useAddLeadNote(leadId, { id: user.id, name: user.name })
  const [text, setText] = useState('')

  async function submit(event) {
    event?.preventDefault()
    const note = text.trim()
    if (!note) return
    setText('')
    try {
      await addNote.mutateAsync(note)
    } catch (error) {
      setText(note) // give the text back so nothing typed is lost
      toast.error("Couldn't save the note", error.message)
    }
  }

  const nearLimit = maxLength && text.length > maxLength * 0.8

  return (
    <form onSubmit={submit} className="flex flex-col gap-2">
      <label htmlFor={id} className="sr-only">
        Add a note
      </label>
      <Textarea
        id={id}
        rows={2}
        value={text}
        maxLength={maxLength}
        onChange={(event) => setText(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) submit(event)
        }}
        placeholder="Add a note: what they want, when to call back…"
        className="min-h-18 bg-surface"
      />
      <div className="flex items-center justify-between gap-3">
        <span className="text-xs text-muted">
          {nearLimit ? `${maxLength - text.length} characters left` : 'Ctrl / ⌘ + Enter to add'}
        </span>
        <Button type="submit" size="sm" disabled={!text.trim()}>
          Add note
        </Button>
      </div>
    </form>
  )
}

/**
 * Side panel for one lead: contact (with reveal), owner, enquiry details and the timeline.
 * Opened with ?lead=<id>, so it survives refresh and can be shared as a link.
 */
/** "Waiting for X to accept" while a transfer request for this lead is open. */
function PendingTransferBanner({ transfer, isSender }) {
  const cancel = useCancelTransfer()
  const toast = useToast()
  const confirm = useConfirm()

  async function withdraw() {
    const done = await confirm({
      title: 'Withdraw this transfer request?',
      body: `${transfer.to?.name} won’t be able to accept it any more. The lead stays with you.`,
      confirmLabel: 'Withdraw',
      tone: 'danger',
      action: () => cancel.mutateAsync(transfer.id),
    })
    if (done) toast.success('Request withdrawn', 'The lead stays with you.')
  }

  return (
    <div className="flex flex-wrap items-center gap-3 rounded-control border border-lavender bg-lavender/40 px-4 py-3">
      <span className="flex size-8 flex-none items-center justify-center rounded-lg bg-lavender text-lavender-ink">
        <TransferIcon size={16} />
      </span>
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="text-[0.84375rem] font-semibold">
          Waiting for {transfer.to?.name} to accept the transfer
        </span>
        <span className="text-xs text-muted">
          Requested by {transfer.from?.name} {formatRelativeTime(transfer.createdAt)}
          {transfer.note && ` · “${transfer.note}”`}
        </span>
      </div>
      {isSender && (
        <Button
          size="sm"
          variant="ghost"
          loading={cancel.isPending}
          onClick={withdraw}
        >
          Withdraw
        </Button>
      )}
    </div>
  )
}

/**
 * @param {(lead) => ReactNode} [deskActions]  IVR desk buttons (Take, Hand over…) shown by the owner
 * @param {string} [notFoundHint]  why a lead might not open, in place of the default
 */
export function LeadDrawer({ leadId, lookups, onClose, onAssign, deskActions, notFoundHint }) {
  const { can, canAny, user } = useAuth()
  const leadQuery = useLead(leadId)
  const lead = leadQuery.data
  const [transferOpen, setTransferOpen] = useState(false)

  const source = lead ? lookups.source(lead.source) : null
  const status = lead ? lookups.status(lead.status) : null
  const campaign = lead?.campaign ?? {}
  // Calls on the IVR desk are given out on the desk, not with the Leads tab's Assign.
  const onDesk = lead?.desk === 'ivr'
  const canAssign = can(P.LEAD_ASSIGN) && !onDesk && Boolean(onAssign)
  // Calls in (IVR) and out (from the CRM or the MyOperator app)
  const ivrCalls = (lead?.ivrCallCount ?? 0) + (lead?.outgoingCallCount ?? 0)
  const callsIn = lead?.ivrCallCount ?? 0
  const ownsLead = Boolean(lead?.assignedTo && lead.assignedTo.id === user?.id)
  const pendingTransfer = lead?.pendingTransfer ?? null
  const canTransfer = can(P.LEAD_TRANSFER) && ownsLead && lead?.isOpen && !pendingTransfer
  // The brand's WhatsApp number is connected: show the chat (or let them start one with a template).
  const hasWhatsApp = Boolean(lead && lookups.config?.whatsapp?.brands?.includes(lead.brand))

  return (
    <Dialog
      open
      onClose={onClose}
      placement="right"
      size="lg"
      title={lead?.name ?? 'Lead details'}
      description={
        lead ? `Received ${formatRelativeTime(lead.receivedAt)} via ${source.label} · ${formatDateTime(lead.receivedAt)}` : undefined
      }
    >
      {leadQuery.isPending && <DrawerSkeleton />}

      {leadQuery.isError && (
        <EmptyState
          icon={UsersIcon}
          tone="rose"
          title={leadQuery.error.status === 404 ? 'Lead not found' : "Couldn't load this lead"}
          description={
            leadQuery.error.status === 404
              ? (notFoundHint ?? "It may belong to a team or region you can't see.")
              : leadQuery.error.message
          }
          action={
            <Button variant="secondary" onClick={onClose}>
              Close
            </Button>
          }
        />
      )}

      {lead && (
        <div className="flex flex-col gap-7">
          {/* Summary: who, how to reach them, who owns them */}
          <div
            className="flex flex-col overflow-hidden rounded-section border border-line"
            style={{ background: `linear-gradient(135deg, ${brandColor(lead.brand)}1F, transparent 55%)` }}
          >
            <div className="flex flex-col gap-4 p-4">
              <div className="flex flex-wrap items-center gap-1.5">
                <Pill tone={status.tone}>{status.label}</Pill>
                <Pill tone={source.tone}>{source.label}</Pill>
                <Pill tone="plain" className="gap-1.5 border border-line bg-surface">
                  <span className="size-2 rounded-full" style={{ background: brandColor(lead.brand) }} />
                  {lookups.brand(lead.brand)}
                </Pill>
                <HotelBadge lead={lead} />
                {lead.ivrHandover === 'picked_up' && <Pill tone="rose">Missed IVR</Pill>}
                {lead.duplicateOf && <Pill tone="sun">Possible duplicate</Pill>}
                {lead.enquiryCount > 1 && (
                  <Pill tone="sky" className="gap-1">
                    <RefreshIcon size={12} strokeWidth={2.4} />
                    Enquired {lead.enquiryCount} times
                  </Pill>
                )}
                {lead.isHistory && (
                  <Pill tone="neutral" className="gap-1">
                    <ClockIcon size={12} strokeWidth={2.4} />
                    History
                  </Pill>
                )}
              </div>
              {lead.isHistory && (
                <p className="-mt-2 text-[0.78125rem] text-muted">
                  An older lead from before the CRM went live. It moves to the active list when the person enquires
                  again or it's given to someone.
                </p>
              )}

              <div className="flex flex-col gap-3 rounded-control bg-surface/85 p-3.5 shadow-[0_1px_2px_rgba(29,27,47,0.04)]">
                <PhoneReveal lead={lead} />
                {lead.otherPhones?.length > 0 && (
                  <span className="-mt-1.5 text-[0.78125rem] text-muted">Also: {lead.otherPhones.join(', ')}</span>
                )}
                <div className="flex flex-wrap gap-x-5 gap-y-2 text-[0.8125rem] text-ink-2">
                  <span className="inline-flex min-w-0 items-center gap-2">
                    <MailIcon size={15} className="flex-none text-muted" />
                    {lead.email ? (
                      lead.contactMasked ? (
                        <span className="truncate">{lead.email}</span>
                      ) : (
                        <a href={`mailto:${lead.email}`} className="truncate text-accent-ink hover:underline">
                          {lead.email}
                        </a>
                      )
                    ) : (
                      <span className="text-muted">No email</span>
                    )}
                  </span>
                  <span className="inline-flex items-center gap-2">
                    <MapPinIcon size={15} className="flex-none text-muted" />
                    {[lead.city, lead.pincode].filter(Boolean).join(' · ') || <span className="text-muted">No location</span>}
                  </span>
                </div>
              </div>
            </div>

            {/* Owner */}
            <div className="flex flex-wrap items-center gap-3 border-t border-line bg-surface/70 px-4 py-3">
              {lead.assignedTo ? (
                <>
                  <Avatar name={lead.assignedTo.name} userId={lead.assignedTo.id} tone={toneFor(lead.assignedTo.id)} size="sm" />
                  <div className="flex min-w-0 flex-1 flex-col">
                    <span className="truncate text-[0.84375rem] font-semibold">{lead.assignedTo.name}</span>
                    <span className="truncate text-[0.71875rem] text-muted">
                      {[lead.team?.name, lead.region?.name].filter(Boolean).join(' · ') || 'No team'}
                      {lead.assignedAt && ` · assigned ${formatRelativeTime(lead.assignedAt)}`}
                      {lead.assignedBy && ` by ${lead.assignedBy.name}`}
                    </span>
                  </div>
                </>
              ) : (
                <>
                  <span className="flex size-8.5 flex-none items-center justify-center rounded-full border border-dashed border-field-line bg-surface text-muted">
                    <UsersIcon size={16} />
                  </span>
                  <div className="flex min-w-0 flex-1 flex-col">
                    <span className="text-[0.84375rem] font-semibold">
                      {lead.team ? `${lead.team.name} queue` : 'Unassigned'}
                    </span>
                    <span className="text-[0.71875rem] text-muted">
                      {lead.team ? 'Waiting for a team member to be assigned' : 'In the central queue, waiting to be assigned'}
                    </span>
                  </div>
                </>
              )}
              {(canAssign || canTransfer || deskActions) && (
                <div className="flex flex-none gap-1.5">
                  {deskActions?.(lead)}
                  <AiCallButton lead={lead} />
                  {canTransfer && (
                    <Button
                      variant={canAssign && !lead.assignedTo ? 'ghost' : 'soft'}
                      size="sm"
                      className="h-8 gap-1.5 rounded-lg"
                      onClick={() => setTransferOpen(true)}
                    >
                      <TransferIcon size={15} />
                      Transfer
                    </Button>
                  )}
                  {canAssign && !lead.assignedTo && (
                    <Button variant="soft" size="sm" className="h-8 gap-1.5 rounded-lg" onClick={() => onAssign(lead)}>
                      <UserPlusIcon size={15} />
                      Assign
                    </Button>
                  )}
                </div>
              )}
            </div>
          </div>

          {(pendingTransfer || lead.handedOverAt) && (
            <div className="-mt-4 flex flex-col gap-2.5">
              {pendingTransfer && (
                <PendingTransferBanner transfer={pendingTransfer} isSender={pendingTransfer.from?.id === user?.id} />
              )}
              {lead.handedOverAt && (
                <p className="flex items-center gap-2 px-1 text-[0.78125rem] text-muted">
                  <PhoneIcon size={14} className="flex-none text-sky-ink" />
                  {lead.ivrHandover === 'answered'
                    ? 'Answered the IVR call'
                    : lead.ivrHandover === 'picked_up'
                      ? 'Picked up from the Missed IVR list'
                      : lead.ivrHandover === 'returning'
                        ? 'Phoned in: a returning customer, so it skipped the IVR desk'
                        : 'From the IVR desk'}
                  {' · '}
                  {formatRelativeTime(lead.handedOverAt)}
                  {lead.handedOverBy && ` by ${lead.handedOverBy.name}`}
                </p>
              )}
            </div>
          )}

          {lead.purchases?.length > 0 && <BoughtOnline purchases={lead.purchases} canOpen={canAny(CUSTOMER_PAGE_READERS)} />}

          {lead.samePerson?.length > 0 && <SamePerson lead={lead} lookups={lookups} />}

          <Section title="Progress">
            <LeadProgress lead={lead} lookups={lookups} />
          </Section>

          {hasWhatsApp && (
            <Section title="WhatsApp">
              <WhatsAppChat
                leadId={lead.id}
                leadName={lead.name}
                brandLabel={lookups.brand(lead.brand)}
                className="h-[30rem] rounded-section border border-line"
              />
            </Section>
          )}

          {ivrCalls > 0 && (
            <Section title={ivrCalls === 1 ? 'Call' : `Calls · ${ivrCalls}`}>
              <IvrCallHistory lead={lead} />
            </Section>
          )}

          {/* Enquiry: what they asked for, where it came from, their form answers */}
          <Section title="Enquiry">
            {lead.interest && (
              <div className="flex items-start gap-3 rounded-control border border-line px-4 py-3">
                <span className="flex size-8 flex-none items-center justify-center rounded-lg bg-lavender text-lavender-ink">
                  <TagIcon size={15} />
                </span>
                <div className="flex min-w-0 flex-col gap-0.5">
                  <span className="text-[0.6875rem] font-semibold text-muted">Interested in</span>
                  <span className="text-[0.90625rem] font-semibold wrap-break-word text-ink">{lead.interest}</span>
                </div>
              </div>
            )}
            <dl className="grid gap-2 sm:grid-cols-2">
              {!lead.interest && <Fact label="Interested in">{dash}</Fact>}
              <Fact label="Campaign">{campaign.name || dash}</Fact>
              {campaign.formName && <Fact label="Form">{campaign.formName}</Fact>}
              {campaign.adSetName && <Fact label="Ad set">{campaign.adSetName}</Fact>}
              {campaign.adName && <Fact label="Ad">{campaign.adName}</Fact>}
              {lead.createdBy && <Fact label="Added by">{lead.createdBy.name}</Fact>}
            </dl>
            {/* An IVR lead's answers are its first call, already in Calls above. */}
            {lead.formAnswers?.length > 0 && !(lead.source === 'ivr' && callsIn > 0) && (
              <div className="flex flex-col gap-2 rounded-control border border-line p-3">
                <span className="px-0.5 text-[0.71875rem] font-bold text-ink-3">Their answers</span>
                <dl className="grid gap-2 sm:grid-cols-2">
                  {lead.formAnswers.map((item, index) => (
                    <Fact key={index} label={item.question} wide={(item.answer ?? '').length > 40}>
                      {item.answer || dash}
                    </Fact>
                  ))}
                </dl>
              </div>
            )}
          </Section>

          {/* Timeline */}
          <Section title="Timeline">
            {can(P.LEAD_UPDATE) && <NoteComposer leadId={lead.id} maxLength={lookups.config?.limits.note} />}
            <Timeline leadId={lead.id} lookups={lookups} />
          </Section>
        </div>
      )}
      {lead && transferOpen && <TransferLeadDialog lead={lead} onClose={() => setTransferOpen(false)} />}
    </Dialog>
  )
}
