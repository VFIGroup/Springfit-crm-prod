import { useState } from 'react'
import { useLead } from '../../api/leads'
import { useWhatsAppInbox, useWhatsAppLive } from '../../api/whatsapp'
import { useAuth } from '../../auth/useAuth'
import { P } from '../../constants/permissions'
import { ChatIcon, ChevronLeftIcon, ExternalLinkIcon, SearchIcon } from '../../components/icons'
import { PageHeader } from '../../components/PageHeader'
import { Avatar } from '../../components/ui/Avatar'
import { Button } from '../../components/ui/Button'
import { EmptyState } from '../../components/ui/EmptyState'
import { Pagination } from '../../components/ui/Pagination'
import { Pill } from '../../components/ui/Pill'
import { Skeleton } from '../../components/ui/Skeleton'
import { useDebouncedValue } from '../../hooks/useDebouncedValue'
import { useUrlParams } from '../../hooks/useUrlParams'
import { cn } from '../../lib/cn'
import { CLOCK, formatMoment } from '../../lib/format'
import { focusRing } from '../../lib/styles'
import { brandColor } from '../distribution/distributionFormat'
import { LeadDrawer } from '../leads/LeadDrawer'
import { toneFor, useLeadLookups } from '../leads/leadFormat'
import { WhatsAppChat } from './WhatsAppChat'

const PAGE_SIZE = 30
const VIEWS = [
  { key: 'all', label: 'All' },
  { key: 'unread', label: 'Unread' },
  { key: 'mine', label: 'Mine' },
]
const WALL_STYLE = {
  backgroundImage: 'radial-gradient(var(--color-chat-pattern) 1.1px, transparent 1.3px)',
  backgroundSize: '18px 18px',
}

/** Like WhatsApp's chat list: a time today, "Yesterday", a weekday this week, else a date. */
function listTime(iso) {
  const date = new Date(iso)
  const today = new Date()
  const startOf = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime()
  const days = Math.round((startOf(today) - startOf(date)) / 86_400_000)
  if (days === 0) return formatMoment(iso, CLOCK)
  if (days === 1) return 'Yesterday'
  if (days < 7) return formatMoment(iso, { weekday: 'long' })
  return formatMoment(iso, { day: '2-digit', month: '2-digit', year: '2-digit' })
}

function ChatRow({ chat, open, onSelect, lookups }) {
  // The open chat is being read: it never shows as unread.
  const unread = open ? 0 : chat.unread
  return (
    <li>
      <button
        type="button"
        onClick={onSelect}
        aria-current={open ? 'true' : undefined}
        className={cn(
          'flex w-full cursor-pointer items-center gap-3 pl-3 text-left transition-colors',
          focusRing,
          open ? 'bg-page' : 'hover:bg-page/70',
        )}
      >
        <Avatar name={chat.lead.name} tone={toneFor(chat.lead.id)} size="xl" className="size-12 text-[0.9375rem]" />
        <span className="flex min-w-0 flex-1 flex-col gap-0.5 border-b border-line-soft py-3 pr-3">
          <span className="flex items-baseline justify-between gap-2">
            <span className="truncate text-[0.96875rem] text-ink">{chat.lead.name}</span>
            <span className={cn('flex-none text-[0.71875rem]', unread > 0 ? 'font-semibold text-mint-ink' : 'text-muted')}>
              {listTime(chat.lastMessageAt)}
            </span>
          </span>
          <span className="flex items-center justify-between gap-2">
            <span className={cn('truncate text-[0.84375rem]', unread > 0 ? 'font-medium text-ink-2' : 'text-muted')}>
              {chat.lastDirection === 'out' && <span className="text-muted">{chat.lastFromOtherApp ? 'Other app: ' : 'You: '}</span>}
              {chat.preview ?? ''}
            </span>
            {unread > 0 && (
              <span className="flex h-5 min-w-5 flex-none items-center justify-center rounded-full bg-chat-unread px-1.5 text-[0.6875rem] font-bold text-white">
                {unread}
              </span>
            )}
          </span>
          <span className="flex min-w-0 items-center gap-1.5 text-[0.6875rem] text-muted">
            <span className="size-1.5 flex-none rounded-full" style={{ background: brandColor(chat.lead.brand) }} />
            <span className="truncate">
              {lookups.brand(chat.lead.brand)} · {chat.lead.assignedTo?.name ?? 'Not assigned'}
            </span>
          </span>
        </span>
      </button>
    </li>
  )
}

function ListSkeleton() {
  return (
    <div className="flex flex-col" aria-busy="true" aria-label="Loading chats">
      {Array.from({ length: 7 }, (_, index) => (
        <div key={index} className="flex items-center gap-3 px-3 py-3">
          <Skeleton className="size-12 rounded-full" />
          <div className="flex flex-1 flex-col gap-2">
            <Skeleton className="h-3.5 w-2/5" />
            <Skeleton className="h-3 w-4/5" />
          </div>
        </div>
      ))}
    </div>
  )
}

/**
 * The WhatsApp inbox, laid out like WhatsApp Web: chats on the left (search, filters, unread
 * counts), the open chat on the right. ?chat=<lead id> is the open chat; ?lead=<id> opens the
 * lead's drawer. Everything updates live.
 */
export function WhatsAppInboxPage() {
  const { user, can } = useAuth()
  const lookups = useLeadLookups()
  // People who only see their own leads (Sales Execs): every chat is theirs, so "Mine" and the
  // brand filter would change nothing. They get All / Unread only.
  const onlyOwn = (user?.role?.scope ?? 'own') === 'own'
  const views = onlyOwn ? VIEWS.filter((item) => item.key !== 'mine') : VIEWS
  // Managers who also work leads in a team (the Sales Team Lead) start on their own chats.
  const defaultView = !onlyOwn && can(P.LEAD_UPDATE) && user?.team ? 'mine' : 'all'
  const [params, update] = useUrlParams({ keepPage: ['chat', 'lead'] })
  const requestedView = params.get('view') || defaultView
  const view = views.some((item) => item.key === requestedView) ? requestedView : defaultView
  const brand = params.get('brand') ?? ''
  const page = Number(params.get('page')) || 1
  const chatId = params.get('chat')
  const drawerId = params.get('lead')
  const brands = lookups.config?.whatsapp?.brands ?? []
  const connected = brands.length > 0
  const [search, setSearch] = useState('')
  const q = useDebouncedValue(search.trim(), 300)

  const inbox = useWhatsAppInbox({
    page,
    limit: PAGE_SIZE,
    unread: view === 'unread' || undefined,
    mine: view === 'mine' || undefined,
    brand: (!onlyOwn && brand) || undefined,
    q: q || undefined,
  })
  // One live stream for the whole page (list and open chat).
  useWhatsAppLive({ enabled: connected })
  const chats = inbox.data?.chats ?? []

  // The open chat's lead: from the list, or (opened from a link, not on this page) fetched on its own.
  const listed = chats.find((chat) => chat.lead.id === chatId) ?? null
  const fetched = useLead(listed || inbox.isPending ? null : chatId)
  const selected =
    listed?.lead ??
    (fetched.data
      ? {
          id: fetched.data.id,
          name: fetched.data.name,
          brand: fetched.data.brand,
          status: fetched.data.status,
          assignedTo: fetched.data.assignedTo ?? null,
        }
      : null)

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
    // data-layout="fill": exactly the screen height on desktop (AppLayout), so the chat reaches the bottom.
    <div data-layout="fill" className="flex flex-col gap-4 lg:min-h-0 lg:flex-1">
      <title>VFI CRM · WhatsApp</title>
      <div className="grid h-[calc(100dvh-5.5rem)] min-h-[32rem] overflow-hidden rounded-section border border-line bg-surface shadow-card lg:h-auto lg:min-h-0 lg:flex-1 lg:grid-cols-[minmax(20rem,25rem)_1fr] lg:grid-rows-1">
        {/* Chats */}
        <section aria-label="Chats" className={cn('flex min-h-0 flex-col border-r border-line', chatId && 'hidden lg:flex')}>
          <header className="flex flex-col gap-3 px-4 pt-4 pb-2">
            <div className="flex items-center justify-between gap-3">
              <h1 className="text-[1.375rem] font-bold tracking-tight">Chats</h1>
              {brands.length > 1 && !onlyOwn && (
                <select
                  value={brand}
                  onChange={(event) => update({ brand: event.target.value })}
                  aria-label="Brand"
                  className={cn('h-8 cursor-pointer rounded-lg border border-line bg-surface px-2 text-[0.78125rem] text-ink-2', focusRing)}
                >
                  <option value="">All brands</option>
                  {brands.map((key) => (
                    <option key={key} value={key}>
                      {lookups.brand(key)}
                    </option>
                  ))}
                </select>
              )}
            </div>
            <label className="flex h-9 items-center gap-2.5 rounded-lg bg-page px-3 text-muted focus-within:ring-2 focus-within:ring-focus-ring">
              <SearchIcon size={16} className="flex-none" />
              <span className="sr-only">Search chats</span>
              <input
                type="search"
                value={search}
                onChange={(event) => {
                  setSearch(event.target.value)
                  if (page > 1) update({ page: '' })
                }}
                placeholder="Search by name"
                className="min-w-0 flex-1 bg-transparent text-[0.875rem] text-ink outline-none placeholder:text-muted"
              />
            </label>
            <div role="tablist" aria-label="Which chats" className="flex gap-1.5">
              {views.map((item) => (
                <button
                  key={item.key}
                  type="button"
                  role="tab"
                  aria-selected={view === item.key}
                  onClick={() => update({ view: item.key === defaultView ? '' : item.key })}
                  className={cn(
                    'h-8 cursor-pointer rounded-full px-3.5 text-[0.8125rem] font-medium transition-colors',
                    focusRing,
                    view === item.key ? 'bg-mint text-mint-ink' : 'bg-page text-ink-3 hover:text-ink',
                  )}
                >
                  {item.label}
                </button>
              ))}
            </div>
          </header>

          <div className="min-h-0 flex-1 overflow-y-auto">
            {inbox.isPending ? (
              <ListSkeleton />
            ) : inbox.isError ? (
              <p className="p-4 text-[0.8125rem] text-muted">Couldn't load chats: {inbox.error.message}</p>
            ) : chats.length === 0 ? (
              <p className="px-6 py-12 text-center text-[0.84375rem] text-muted">
                {q
                  ? `No chats found for “${q}”.`
                  : view === 'unread'
                    ? 'No unread chats.'
                    : 'Chats appear here when customers on your leads write on WhatsApp.'}
              </p>
            ) : (
              <ul>
                {chats.map((chat) => (
                  <ChatRow
                    key={chat.lead.id}
                    chat={chat}
                    lookups={lookups}
                    open={chat.lead.id === chatId}
                    onSelect={() => update({ chat: chat.lead.id })}
                  />
                ))}
              </ul>
            )}
          </div>
          {inbox.data?.pagination?.totalPages > 1 && (
            <div className="border-t border-line px-3 py-2">
              <Pagination {...inbox.data.pagination} itemLabel="chats" onPageChange={(next) => update({ page: String(next) })} />
            </div>
          )}
        </section>

        {/* Open chat */}
        <section aria-label="Chat" className={cn('flex min-h-0 flex-col', !chatId && 'hidden lg:flex')}>
          {chatId ? (
            <>
              <header className="flex items-center gap-3 border-b border-line bg-surface px-3 py-2.5 sm:px-4">
                <Button
                  variant="ghost"
                  size="sm"
                  className="size-9 flex-none p-0 lg:hidden"
                  aria-label="Back to chats"
                  onClick={() => update({ chat: '' })}
                >
                  <ChevronLeftIcon size={18} />
                </Button>
                {selected && <Avatar name={selected.name} tone={toneFor(selected.id)} size="xl" />}
                <div className="flex min-w-0 flex-1 flex-col">
                  <span className="truncate text-[0.96875rem] font-semibold">{selected?.name ?? 'Chat'}</span>
                  {selected && (
                    <span className="flex min-w-0 items-center gap-1.5 text-[0.75rem] text-muted">
                      <span className="size-1.5 flex-none rounded-full" style={{ background: brandColor(selected.brand) }} />
                      <span className="truncate">
                        {lookups.brand(selected.brand)} · {selected.assignedTo?.name ?? 'Not assigned'}
                      </span>
                    </span>
                  )}
                </div>
                {selected && (
                  <Pill tone={lookups.status(selected.status).tone} className="hidden sm:inline-flex">
                    {lookups.status(selected.status).label}
                  </Pill>
                )}
                <Button variant="soft" size="sm" className="flex-none gap-1.5" onClick={() => update({ lead: chatId })}>
                  <ExternalLinkIcon size={15} />
                  <span className="hidden sm:inline">Open lead</span>
                </Button>
              </header>
              <WhatsAppChat
                key={chatId}
                leadId={chatId}
                leadName={selected?.name}
                brandLabel={selected ? lookups.brand(selected.brand) : 'this brand'}
                className="flex-1"
                live={false}
              />
            </>
          ) : (
            <div className="flex flex-1 flex-col items-center justify-center gap-3 bg-chat-wall px-8 text-center" style={WALL_STYLE}>
              <span className="flex size-16 items-center justify-center rounded-full bg-bubble-in text-bubble-meta shadow-sm">
                <ChatIcon size={30} />
              </span>
              <p className="text-[1.125rem] font-semibold text-bubble-ink">WhatsApp for VFI CRM</p>
              <p className="max-w-sm text-[0.84375rem] text-bubble-meta">
                Pick a chat to read and reply. Messages arrive here live, and every chat is saved on its lead.
              </p>
            </div>
          )}
        </section>
      </div>

      {drawerId && <LeadDrawer leadId={drawerId} lookups={lookups} onClose={() => update({ lead: '' })} />}
    </div>
  )
}
