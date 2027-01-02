import { useMemo } from 'react'
import { useNavigate, useSearchParams } from 'react-router'
import {
  useAcceptTransfer,
  useCancelTransfer,
  useDeclineTransfer,
  useMarkAllRead,
  useMarkRead,
  useNotifications,
  useTransfers,
  useUnreadCount,
} from '../../api/notifications'
import { useAuth } from '../../auth/useAuth'
import { BellIcon, CalendarIcon, CheckCircleIcon, ClockIcon, CopyIcon, FlagIcon, LightbulbIcon, InboxIcon, RefreshIcon, RouteIcon, SparkleIcon, TicketIcon, TransferIcon, UserPlusIcon, UsersIcon, XCircleIcon } from '../../components/icons'
import { PageHeader } from '../../components/PageHeader'
import { useToast } from '../../components/toast/useToast'
import { useConfirm } from '../../components/confirm/useConfirm'
import { Avatar } from '../../components/ui/Avatar'
import { Button } from '../../components/ui/Button'
import { Card } from '../../components/ui/Card'
import { EmptyState } from '../../components/ui/EmptyState'
import { Pill } from '../../components/ui/Pill'
import { Skeleton } from '../../components/ui/Skeleton'
import { P } from '../../constants/permissions'
import { cn } from '../../lib/cn'
import { focusRing } from '../../lib/styles'
import { LeadViewTabs } from '../leads/LeadViewTabs'
import { toneFor, useLeadLookups, useNow } from '../leads/leadFormat'
import { dayGroup, expiresIn, notificationLink, timeAgo } from './notificationFormat'

const TABS = [
  { key: 'all', label: 'All' },
  { key: 'unread', label: 'Unread' },
  { key: 'transfers', label: 'Transfer requests' },
]

/** Icon tile per notification type. */
const TYPE_STYLE = {
  lead_assigned: { icon: UserPlusIcon, tile: 'bg-mint text-mint-ink' },
  lead_returned: { icon: UsersIcon, tile: 'bg-mint text-mint-ink' },
  lead_re_enquired: { icon: RefreshIcon, tile: 'bg-lavender text-lavender-ink' },
  lead_possible_duplicate: { icon: CopyIcon, tile: 'bg-sun text-sun-ink' },
  ai_call_result: { icon: SparkleIcon, tile: 'bg-lavender text-lavender-ink' },
  feedback_new: { icon: LightbulbIcon, tile: 'bg-lavender text-lavender-ink' },
  feedback_updated: { icon: LightbulbIcon, tile: 'bg-mint text-mint-ink' },
  transfer_requested: { icon: TransferIcon, tile: 'bg-lavender text-lavender-ink' },
  transfer_accepted: { icon: CheckCircleIcon, tile: 'bg-mint text-mint-ink' },
  transfer_declined: { icon: XCircleIcon, tile: 'bg-rose text-rose-ink' },
  transfer_cancelled: { icon: XCircleIcon, tile: 'bg-neutral text-neutral-ink' },
  transfer_expired: { icon: ClockIcon, tile: 'bg-sun text-sun-ink' },
  visit_scheduled: { icon: CalendarIcon, tile: 'bg-sky text-sky-ink' },
  visit_cancelled: { icon: XCircleIcon, tile: 'bg-neutral text-neutral-ink' },
  beat_plan_submitted: { icon: RouteIcon, tile: 'bg-sun text-sun-ink' },
  beat_plan_approved: { icon: CheckCircleIcon, tile: 'bg-mint text-mint-ink' },
  beat_plan_rejected: { icon: RouteIcon, tile: 'bg-rose text-rose-ink' },
  ticket_assigned: { icon: TicketIcon, tile: 'bg-sky text-sky-ink' },
  ticket_escalated: { icon: FlagIcon, tile: 'bg-rose text-rose-ink' },
  ticket_reopened: { icon: TicketIcon, tile: 'bg-sun text-sun-ink' },
  ticket_visit_assigned: { icon: CalendarIcon, tile: 'bg-sky text-sky-ink' },
  ticket_visit_changed: { icon: CalendarIcon, tile: 'bg-neutral text-neutral-ink' },
  ticket_visit_update: { icon: TicketIcon, tile: 'bg-lavender text-lavender-ink' },
  ticket_visit_reported: { icon: TicketIcon, tile: 'bg-mint text-mint-ink' },
  ticket_visit_missed: { icon: FlagIcon, tile: 'bg-rose text-rose-ink' },
}

const TRANSFER_STATUS = {
  pending: { label: 'Waiting', tone: 'sun' },
  accepted: { label: 'Accepted', tone: 'mint' },
  declined: { label: 'Declined', tone: 'rose' },
  cancelled: { label: 'Withdrawn', tone: 'neutral' },
  expired: { label: 'Expired', tone: 'neutral' },
}

/** Accept / decline with toasts; shared by the inbox rows and the request cards. */
function useTransferAnswer() {
  const accept = useAcceptTransfer()
  const decline = useDeclineTransfer()
  const toast = useToast()
  const confirm = useConfirm()
  const navigate = useNavigate()

  const answer = async (kind, transferId) => {
    if (kind === 'decline') {
      const ok = await confirm({
        title: 'Decline this transfer?',
        body: 'The lead stays with the person who asked, and they’re told you declined.',
        confirmLabel: 'Decline',
        tone: 'danger',
      })
      if (!ok) return
    }
    const mutation = kind === 'accept' ? accept : decline
    mutation.mutate(transferId, {
      onSuccess: (transfer) => {
        if (kind === 'accept') {
          toast.info('Lead accepted', `${transfer.lead?.name ?? 'The lead'} is now yours.`, {
            label: 'Open lead',
            onClick: () => navigate(`/leads?lead=${transfer.lead.id}`),
          })
        } else {
          toast.success('Request declined', `${transfer.lead?.name ?? 'The lead'} stays with ${transfer.from?.name}.`)
        }
      },
      onError: (error) => toast.error(kind === 'accept' ? 'Could not accept' : 'Could not decline', error.message),
    })
  }
  const busyId = accept.isPending ? accept.variables : decline.isPending ? decline.variables : null
  return { answer, busyId, busyKind: accept.isPending ? 'accept' : decline.isPending ? 'decline' : null }
}

function AnswerButtons({ transferId, answerer, size = 'sm' }) {
  const { answer, busyId, busyKind } = answerer
  const busy = busyId === transferId
  return (
    <div className="flex flex-wrap gap-2">
      <Button
        size={size}
        loading={busy && busyKind === 'accept'}
        disabled={busy}
        onClick={(event) => {
          event.stopPropagation()
          answer('accept', transferId)
        }}
      >
        Accept
      </Button>
      <Button
        size={size}
        variant="secondary"
        loading={busy && busyKind === 'decline'}
        disabled={busy}
        onClick={(event) => {
          event.stopPropagation()
          answer('decline', transferId)
        }}
      >
        Decline
      </Button>
    </div>
  )
}

function NotificationRow({ notification, now, answerer, onOpen }) {
  const style = TYPE_STYLE[notification.type] ?? { icon: BellIcon, tile: 'bg-lavender text-lavender-ink' }
  const Icon = style.icon
  const unread = !notification.readAt
  const link = notificationLink(notification)
  const transferStatus = notification.type === 'transfer_requested' ? notification.transfer?.status : null
  const canAnswer = transferStatus === 'pending'

  return (
    <li>
      <div
        role={link ? 'link' : undefined}
        tabIndex={link || unread ? 0 : undefined}
        onClick={() => onOpen(notification, link)}
        onKeyDown={(event) => {
          if (event.target !== event.currentTarget) return
          if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault()
            onOpen(notification, link)
          }
        }}
        className={cn(
          'group relative flex gap-3.5 rounded-control px-3.5 py-3.5 transition-colors',
          (link || unread) && 'cursor-pointer hover:bg-page',
          unread && 'bg-accent-tint/40',
          focusRing,
        )}
      >
        <span className={cn('flex size-10 flex-none items-center justify-center rounded-control', style.tile)}>
          <Icon size={19} />
        </span>
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <div className="flex items-start justify-between gap-3">
            <p className={cn('text-[0.90625rem] leading-snug', unread ? 'font-bold text-ink' : 'font-semibold text-ink-2')}>
              {notification.title}
            </p>
            <span className="flex flex-none items-center gap-2 pt-0.5 text-xs whitespace-nowrap text-muted">
              {timeAgo(notification.createdAt, now)}
              {unread && <span className="size-2 rounded-full bg-accent" aria-label="Unread" />}
            </span>
          </div>
          {notification.body && <p className="text-[0.8125rem] leading-relaxed text-muted">{notification.body}</p>}
          {transferStatus && !canAnswer && (
            <Pill tone={TRANSFER_STATUS[transferStatus]?.tone ?? 'neutral'} size="sm" className="mt-1 w-fit">
              {TRANSFER_STATUS[transferStatus]?.label ?? transferStatus}
            </Pill>
          )}
          {canAnswer && (
            <div className="mt-1.5">
              <AnswerButtons transferId={notification.transfer.id} answerer={answerer} />
            </div>
          )}
        </div>
      </div>
    </li>
  )
}

function ListSkeleton({ rows = 5 }) {
  return (
    <div className="flex flex-col gap-2 p-2" aria-hidden="true">
      {Array.from({ length: rows }, (_, index) => (
        <div key={index} className="flex gap-3.5 px-1.5 py-2.5">
          <Skeleton className="size-10 rounded-control" />
          <div className="flex flex-1 flex-col gap-2 pt-1">
            <Skeleton className="h-3.5 w-2/3" />
            <Skeleton className="h-3 w-1/3" />
          </div>
        </div>
      ))}
    </div>
  )
}

function NotificationList({ filter }) {
  const query = useNotifications(filter)
  const markRead = useMarkRead()
  const navigate = useNavigate()
  const answerer = useTransferAnswer()
  const now = useNow(60_000)

  const groups = useMemo(() => {
    const items = query.data?.pages.flatMap((page) => page.notifications) ?? []
    const seen = new Set()
    const byDay = new Map()
    for (const item of items) {
      if (seen.has(item.id)) continue // a new arrival can shift pages by one
      seen.add(item.id)
      const label = dayGroup(item.createdAt, new Date(now))
      if (!byDay.has(label)) byDay.set(label, [])
      byDay.get(label).push(item)
    }
    return [...byDay.entries()]
  }, [query.data, now])

  function open(notification, link) {
    if (!notification.readAt) markRead.mutate(notification.id)
    if (link) navigate(link)
  }

  if (query.isPending) return <ListSkeleton />
  if (query.isError) {
    return (
      <EmptyState
        icon={BellIcon}
        tone="rose"
        title="Couldn't load notifications"
        description={query.error.message}
        action={<Button variant="secondary" onClick={() => query.refetch()}>Try again</Button>}
      />
    )
  }
  if (groups.length === 0) {
    return (
      <EmptyState
        icon={filter === 'unread' ? CheckCircleIcon : BellIcon}
        title={filter === 'unread' ? "You're all caught up" : 'No notifications yet'}
        description={
          filter === 'unread'
            ? 'New lead assignments and transfer requests will show up here.'
            : 'When a lead is assigned to you or a teammate sends you a transfer request, it appears here instantly.'
        }
      />
    )
  }

  return (
    <div className="flex flex-col gap-4">
      {groups.map(([label, items]) => (
        <section key={label} className="flex flex-col gap-1" aria-label={label}>
          <h2 className="px-3.5 text-xs font-bold tracking-wide text-muted uppercase">{label}</h2>
          <ul className="flex flex-col gap-0.5">
            {items.map((notification) => (
              <NotificationRow
                key={notification.id}
                notification={notification}
                now={now}
                answerer={answerer}
                onOpen={open}
              />
            ))}
          </ul>
        </section>
      ))}
      {query.hasNextPage && (
        <div className="flex justify-center pt-1">
          <Button variant="secondary" loading={query.isFetchingNextPage} onClick={() => query.fetchNextPage()}>
            Load older
          </Button>
        </div>
      )}
    </div>
  )
}

function LeadSummary({ lead }) {
  const lookups = useLeadLookups()
  if (!lead?.name) return null
  const status = lookups.status(lead.status)
  return (
    <div className="flex flex-col gap-1.5 rounded-control border border-line-soft bg-page/60 px-3.5 py-3">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-[0.9375rem] font-bold">{lead.name}</span>
        <Pill tone={status.tone} size="sm">
          {status.label}
        </Pill>
      </div>
      <div className="flex flex-wrap gap-x-4 gap-y-1 text-[0.8125rem] text-muted">
        <span>{lookups.brand(lead.brand)}</span>
        {lead.phone && <span className="tabular-nums">{lead.phone}</span>}
        {lead.interest && <span>{lead.interest}</span>}
        <span>{lookups.source(lead.source).label}</span>
      </div>
    </div>
  )
}

function IncomingRequest({ transfer, now, answerer }) {
  return (
    <li className="flex flex-col gap-3 rounded-control border border-line bg-surface p-4 shadow-xs">
      <div className="flex items-start gap-3">
        <Avatar name={transfer.from?.name} userId={transfer.from?.id} tone={toneFor(transfer.from?.id)} size="lg" />
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <p className="text-[0.90625rem] font-semibold">
            <span className="font-bold">{transfer.from?.name}</span> wants to hand this lead to you
          </p>
          <p className="text-xs text-muted">
            {timeAgo(transfer.createdAt, now)} · {expiresIn(transfer.expiresAt, now)}
          </p>
        </div>
      </div>
      <LeadSummary lead={transfer.lead} />
      {transfer.note && (
        <blockquote className="border-l-2 border-accent/40 pl-3 text-[0.84375rem] text-ink-2 italic">
          “{transfer.note}”
        </blockquote>
      )}
      <AnswerButtons transferId={transfer.id} answerer={answerer} size="md" />
    </li>
  )
}

function OutgoingRequest({ transfer, now }) {
  const cancel = useCancelTransfer()
  const toast = useToast()
  const confirm = useConfirm()

  async function withdraw() {
    const done = await confirm({
      title: 'Withdraw this transfer request?',
      body: `${transfer.to?.name} won’t be able to accept ${transfer.lead?.name ?? 'the lead'} any more. It stays with you.`,
      confirmLabel: 'Withdraw',
      tone: 'danger',
      action: () => cancel.mutateAsync(transfer.id),
    })
    if (done) toast.success('Request withdrawn', `${transfer.lead?.name} stays with you.`)
  }

  return (
    <li className="flex flex-wrap items-center justify-between gap-3 rounded-control border border-line bg-surface px-4 py-3.5 shadow-xs">
      <div className="flex min-w-0 flex-col gap-0.5">
        <p className="text-[0.875rem] font-semibold">
          {transfer.lead?.name} <span className="font-normal text-muted">→</span> {transfer.to?.name}
        </p>
        <p className="text-xs text-muted">
          Waiting for {transfer.to?.name} · sent {timeAgo(transfer.createdAt, now)} · {expiresIn(transfer.expiresAt, now)}
        </p>
      </div>
      <Button
        size="sm"
        variant="ghost"
        loading={cancel.isPending}
        onClick={withdraw}
      >
        Withdraw
      </Button>
    </li>
  )
}

function HistoryRow({ transfer, me, now }) {
  const status = TRANSFER_STATUS[transfer.status] ?? { label: transfer.status, tone: 'neutral' }
  const incoming = transfer.to?.id === me
  return (
    <li className="flex flex-wrap items-center justify-between gap-2 px-1 py-2.5">
      <div className="flex min-w-0 flex-col gap-0.5">
        <p className="text-[0.84375rem] font-semibold">{transfer.lead?.name}</p>
        <p className="text-xs text-muted">
          {incoming ? `From ${transfer.from?.name}` : `To ${transfer.to?.name}`} ·{' '}
          {timeAgo(transfer.respondedAt ?? transfer.createdAt, now)}
        </p>
      </div>
      <Pill tone={status.tone} size="sm">
        {status.label}
      </Pill>
    </li>
  )
}

function TransferRequests() {
  const { user } = useAuth()
  const incoming = useTransfers('incoming', 'pending')
  const outgoing = useTransfers('outgoing', 'pending')
  const incomingAll = useTransfers('incoming')
  const outgoingAll = useTransfers('outgoing')
  const answerer = useTransferAnswer()
  const now = useNow(60_000)

  const history = useMemo(
    () =>
      [...(incomingAll.data ?? []), ...(outgoingAll.data ?? [])]
        .filter((transfer) => transfer.status !== 'pending')
        .sort((a, b) => new Date(b.respondedAt ?? b.createdAt) - new Date(a.respondedAt ?? a.createdAt))
        .slice(0, 15),
    [incomingAll.data, outgoingAll.data],
  )

  if (incoming.isPending || outgoing.isPending) return <ListSkeleton rows={3} />
  if (incoming.isError || outgoing.isError) {
    const error = incoming.error ?? outgoing.error
    return (
      <EmptyState
        icon={TransferIcon}
        tone="rose"
        title="Couldn't load transfer requests"
        description={error.message}
        action={
          <Button
            variant="secondary"
            onClick={() => {
              incoming.refetch()
              outgoing.refetch()
            }}
          >
            Try again
          </Button>
        }
      />
    )
  }

  const nothing = incoming.data.length === 0 && outgoing.data.length === 0 && history.length === 0
  if (nothing) {
    return (
      <EmptyState
        icon={TransferIcon}
        title="No transfer requests"
        description="When a teammate asks you to take over a lead, you can accept or decline it here. To hand over one of your leads, open it and choose Transfer."
      />
    )
  }

  return (
    <div className="flex flex-col gap-6">
      <section className="flex flex-col gap-2.5" aria-label="Waiting for you">
        <h2 className="text-xs font-bold tracking-wide text-muted uppercase">
          Waiting for you {incoming.data.length > 0 && `· ${incoming.data.length}`}
        </h2>
        {incoming.data.length === 0 ? (
          <p className="text-[0.84375rem] text-muted">Nothing to answer right now.</p>
        ) : (
          <ul className="grid gap-3 xl:grid-cols-2">
            {incoming.data.map((transfer) => (
              <IncomingRequest key={transfer.id} transfer={transfer} now={now} answerer={answerer} />
            ))}
          </ul>
        )}
      </section>

      {outgoing.data.length > 0 && (
        <section className="flex flex-col gap-2.5" aria-label="Sent by you">
          <h2 className="text-xs font-bold tracking-wide text-muted uppercase">Sent by you · {outgoing.data.length}</h2>
          <ul className="flex flex-col gap-2">
            {outgoing.data.map((transfer) => (
              <OutgoingRequest key={transfer.id} transfer={transfer} now={now} />
            ))}
          </ul>
        </section>
      )}

      {history.length > 0 && (
        <section className="flex flex-col gap-1" aria-label="Recent">
          <h2 className="text-xs font-bold tracking-wide text-muted uppercase">Recent</h2>
          <ul className="flex flex-col divide-y divide-line-soft">
            {history.map((transfer) => (
              <HistoryRow key={transfer.id} transfer={transfer} me={user?.id} now={now} />
            ))}
          </ul>
        </section>
      )}
    </div>
  )
}

/**
 * Inbox for lead assignments and transfer requests. Updates live (see useNotificationStream).
 * Tabs live in the URL (?tab=unread) so a toast or link can open the right one.
 */
export function NotificationsPage() {
  const [params, setParams] = useSearchParams()
  const { can } = useAuth()
  const canTransfer = can(P.LEAD_TRANSFER)
  const tabs = canTransfer ? TABS : TABS.filter((tab) => tab.key !== 'transfers')
  const requested = params.get('tab')
  const tab = tabs.some((item) => item.key === requested) ? requested : 'all'

  const unread = useUnreadCount()
  const pendingIncoming = useTransfers('incoming', 'pending', { enabled: canTransfer })
  const markAll = useMarkAllRead()
  const toast = useToast()

  const unreadCount = unread.data ?? 0
  const counts = {
    unread: unreadCount ? { count: unreadCount } : null,
    transfers: pendingIncoming.data?.length ? { count: pendingIncoming.data.length } : null,
  }

  return (
    <div className="flex flex-col gap-5">
      <PageHeader
        title="Notifications"
        eyebrow={unreadCount ? `${unreadCount} unread` : "You're all caught up"}
        actions={
          <Button
            variant="secondary"
            disabled={!unreadCount}
            loading={markAll.isPending}
            onClick={() =>
              markAll.mutate(undefined, { onError: (error) => toast.error('Could not mark as read', error.message) })
            }
          >
            <CheckCircleIcon size={17} />
            Mark all as read
          </Button>
        }
      />

      <LeadViewTabs
        label="Notification views"
        views={tabs}
        value={tab}
        counts={counts}
        onChange={(key) => setParams(key === 'all' ? {} : { tab: key }, { replace: true })}
      />

      <Card className="px-3 py-3 sm:px-4 sm:py-4">
        {tab === 'transfers' ? (
          <div className="p-1.5">
            <TransferRequests />
          </div>
        ) : (
          <NotificationList key={tab} filter={tab} />
        )}
      </Card>

      {tab !== 'transfers' && (
        <p className="flex items-center gap-2 px-1 text-xs text-muted">
          <InboxIcon size={14} />
          Notifications are kept for 90 days.
        </p>
      )}
    </div>
  )
}
