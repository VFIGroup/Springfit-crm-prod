import { useLead } from '../../api/leads'
import { useWhatsAppInbox, useWhatsAppLive } from '../../api/whatsapp'
import { useAuth } from '../../auth/useAuth'
import { ChatIcon, ChevronLeftIcon, ExternalLinkIcon } from '../../components/icons'
import { PageHeader } from '../../components/PageHeader'
import { Avatar } from '../../components/ui/Avatar'
import { Button } from '../../components/ui/Button'
import { EmptyState } from '../../components/ui/EmptyState'
import { Pagination } from '../../components/ui/Pagination'
import { Pill } from '../../components/ui/Pill'
import { Select } from '../../components/ui/Select'
import { Skeleton } from '../../components/ui/Skeleton'
import { useUrlParams } from '../../hooks/useUrlParams'
import { cn } from '../../lib/cn'
import { formatRelativeTime } from '../../lib/format'
import { focusRing } from '../../lib/styles'
import { brandColor } from '../distribution/distributionFormat'
import { LeadDrawer } from '../leads/LeadDrawer'
import { toneFor, useLeadLookups } from '../leads/leadFormat'
import { WhatsAppChat } from './WhatsAppChat'

const PAGE_SIZE = 30
const VIEWS = [
  { key: '', label: 'All chats' },
  { key: 'unread', label: 'Unread' },
  { key: 'mine', label: 'Mine' },
]

function ViewTabs({ value, onChange }) {
  return (
    <div role="tablist" aria-label="Which chats" className="flex gap-1 rounded-control border border-line bg-surface p-1 shadow-xs">
      {VIEWS.map((view) => (
        <button
          key={view.key || 'all'}
          type="button"
          role="tab"
          aria-selected={value === view.key}
          onClick={() => onChange(view.key)}
          className={cn(
            'flex h-8 cursor-pointer items-center rounded-[10px] px-3.5 text-[0.8125rem] font-semibold whitespace-nowrap transition-colors',
            focusRing,
            value === view.key ? 'bg-accent text-white' : 'text-ink-3 hover:text-ink',
          )}
        >
          {view.label}
        </button>
      ))}
    </div>
  )
}

function ChatRow({ chat, selected, onSelect, lookups }) {
  const status = lookups.status(chat.lead.status)
  return (
    <li>
      <button
        type="button"
        onClick={onSelect}
        aria-current={selected ? 'true' : undefined}
        className={cn(
          'flex w-full cursor-pointer items-start gap-3 rounded-xl px-3 py-3 text-left transition-colors',
          focusRing,
          selected ? 'bg-accent-tint' : 'hover:bg-page',
        )}
      >
        <Avatar name={chat.lead.name} tone={toneFor(chat.lead.id)} size="lg" />
        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="flex items-baseline justify-between gap-2">
            <span className={cn('truncate text-[0.875rem]', chat.unread > 0 ? 'font-bold text-ink' : 'font-semibold text-ink')}>
              {chat.lead.name}
            </span>
            <span className={cn('flex-none text-[0.6875rem]', chat.unread > 0 ? 'font-bold text-mint-ink' : 'text-muted')}>
              {formatRelativeTime(chat.lastMessageAt)}
            </span>
          </span>
          <span className="flex items-center justify-between gap-2">
            <span className={cn('truncate text-[0.78125rem]', chat.unread > 0 ? 'font-semibold text-ink-2' : 'text-muted')}>
              {chat.lastDirection === 'out' && 'You: '}
              {chat.preview ?? '…'}
            </span>
            {chat.unread > 0 && (
              <span className="flex h-5 min-w-5 flex-none items-center justify-center rounded-full bg-mint-solid px-1.5 text-[0.6875rem] font-bold text-white">
                {chat.unread}
              </span>
            )}
          </span>
          <span className="mt-1 flex flex-wrap items-center gap-1.5 text-[0.6875rem] text-muted">
            <span className="size-2 rounded-full" style={{ background: brandColor(chat.lead.brand) }} />
            {lookups.brand(chat.lead.brand)}
            <span aria-hidden="true">·</span>
            <span>{status.label}</span>
            <span aria-hidden="true">·</span>
            <span className="truncate">{chat.lead.assignedTo?.name ?? 'Not assigned'}</span>
          </span>
        </span>
      </button>
    </li>
  )
}

function ListSkeleton() {
  return (
    <div className="flex flex-col gap-2 p-2" aria-busy="true" aria-label="Loading chats">
      {Array.from({ length: 6 }, (_, index) => (
        <Skeleton key={index} className="h-18 w-full rounded-xl" />
      ))}
    </div>
  )
}

/**
 * WhatsApp inbox: every chat the viewer can see (through their leads), latest first, and the
 * open chat beside it. ?chat=<lead id> is the open chat; ?lead=<id> opens the lead's drawer.
 */
export function WhatsAppInboxPage() {
  const { user } = useAuth()
  const lookups = useLeadLookups()
  const [params, update] = useUrlParams({ keepPage: ['chat', 'lead'] })
  const view = params.get('view') ?? ''
  const brand = params.get('brand') ?? ''
  const page = Number(params.get('page')) || 1
  const chatId = params.get('chat')
  const drawerId = params.get('lead')
  const brands = lookups.config?.whatsapp?.brands ?? []
  const connected = brands.length > 0

  const inbox = useWhatsAppInbox({
    page,
    limit: PAGE_SIZE,
    unread: view === 'unread' || undefined,
    mine: view === 'mine' || undefined,
    brand: brand || undefined,
  })
  const chats = inbox.data?.chats ?? []
  // One live stream for the whole page (list and open chat).
  useWhatsAppLive({ enabled: connected })
  // The open chat's lead: from the list, or (opened from a link, on another page) fetched on its own.
  const listed = chats.find((chat) => chat.lead.id === chatId) ?? null
  const fetched = useLead(listed || inbox.isPending ? null : chatId)
  const selected =
    listed ??
    (fetched.data
      ? {
          lead: {
            id: fetched.data.id,
            name: fetched.data.name,
            brand: fetched.data.brand,
            status: fetched.data.status,
            assignedTo: fetched.data.assignedTo ?? null,
          },
        }
      : null)
  const isOwner = selected?.lead.assignedTo?.id === user?.id

  if (lookups.config && !connected) {
    return (
      <div className="flex flex-col gap-6">
        <PageHeader title="WhatsApp" />
        <EmptyState
          icon={ChatIcon}
          tone="mint"
          title="WhatsApp isn't connected yet"
          description="Once the brand WhatsApp numbers are connected, customers' chats appear here and on their leads."
        />
      </div>
    )
  }

  return (
    <div className="flex flex-col gap-5">
      <PageHeader
        title="WhatsApp"
        eyebrow="Chats with customers on the brand WhatsApp numbers"
        actions={
          <>
            {brands.length > 1 && (
              <Select variant="filter" value={brand} onChange={(event) => update({ brand: event.target.value })} aria-label="Brand">
                <option value="">All brands</option>
                {brands.map((key) => (
                  <option key={key} value={key}>
                    {lookups.brand(key)}
                  </option>
                ))}
              </Select>
            )}
            <ViewTabs value={view} onChange={(next) => update({ view: next })} />
          </>
        }
      />

      <div className="grid min-h-[34rem] gap-4 lg:h-[calc(100dvh-13rem)] lg:grid-cols-[22rem_1fr]">
        {/* Chat list (hidden on phones while a chat is open) */}
        <section
          aria-label="Chats"
          className={cn(
            'flex min-h-0 flex-col overflow-hidden rounded-section border border-line bg-surface shadow-card',
            chatId && 'hidden lg:flex',
          )}
        >
          <div className="min-h-0 flex-1 overflow-y-auto p-1.5">
            {inbox.isPending ? (
              <ListSkeleton />
            ) : inbox.isError ? (
              <p className="p-4 text-[0.8125rem] text-muted">Couldn't load chats: {inbox.error.message}</p>
            ) : chats.length === 0 ? (
              <EmptyState
                icon={ChatIcon}
                tone="mint"
                title={view === 'unread' ? 'All caught up' : 'No chats yet'}
                description={
                  view === 'unread'
                    ? 'No unread WhatsApp messages.'
                    : 'Chats appear here when customers on your leads write on WhatsApp.'
                }
                className="py-12"
              />
            ) : (
              <ul className="flex flex-col gap-0.5">
                {chats.map((chat) => (
                  <ChatRow
                    key={chat.lead.id}
                    chat={chat}
                    lookups={lookups}
                    selected={chat.lead.id === chatId}
                    onSelect={() => update({ chat: chat.lead.id })}
                  />
                ))}
              </ul>
            )}
          </div>
          {inbox.data?.pagination?.totalPages > 1 && (
            <div className="border-t border-line px-3 py-2">
              <Pagination
                {...inbox.data.pagination}
                itemLabel="chats"
                onPageChange={(next) => update({ page: String(next) })}
              />
            </div>
          )}
        </section>

        {/* Open chat */}
        <section
          aria-label="Chat"
          className={cn(
            'flex min-h-0 flex-col overflow-hidden rounded-section border border-line bg-surface shadow-card',
            !chatId && 'hidden lg:flex',
          )}
        >
          {chatId ? (
            <>
              <header className="flex flex-wrap items-center gap-3 border-b border-line px-4 py-3">
                <Button variant="ghost" size="sm" className="size-9 p-0 lg:hidden" aria-label="Back to chats" onClick={() => update({ chat: '' })}>
                  <ChevronLeftIcon size={18} />
                </Button>
                <div className="flex min-w-0 flex-1 flex-col">
                  <span className="truncate text-[0.9375rem] font-bold">{selected?.lead.name ?? 'Chat'}</span>
                  {selected && (
                    <span className="flex flex-wrap items-center gap-1.5 text-[0.71875rem] text-muted">
                      <span className="size-2 rounded-full" style={{ background: brandColor(selected.lead.brand) }} />
                      {lookups.brand(selected.lead.brand)} · {selected.lead.assignedTo?.name ?? 'Not assigned'}
                      {!isOwner && selected.lead.assignedTo && ' (you’re looking in: it stays unread for them)'}
                    </span>
                  )}
                </div>
                {selected && <Pill tone={lookups.status(selected.lead.status).tone}>{lookups.status(selected.lead.status).label}</Pill>}
                <Button variant="soft" size="sm" className="gap-1.5" onClick={() => update({ lead: chatId })}>
                  <ExternalLinkIcon size={15} />
                  Open lead
                </Button>
              </header>
              <div className="flex min-h-0 flex-1 flex-col p-4">
                <WhatsAppChat
                  key={chatId}
                  leadId={chatId}
                  leadName={selected?.lead.name}
                  brandLabel={selected ? lookups.brand(selected.lead.brand) : 'this brand'}
                  className="flex-1"
                  live={false}
                />
              </div>
            </>
          ) : (
            <EmptyState icon={ChatIcon} tone="mint" title="Choose a chat" description="Pick a chat on the left to read and reply." className="m-auto" />
          )}
        </section>
      </div>

      {drawerId && <LeadDrawer leadId={drawerId} lookups={lookups} onClose={() => update({ lead: '' })} />}
    </div>
  )
}
