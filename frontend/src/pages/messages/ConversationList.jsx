import { useMemo, useState } from 'react'
import { useChatPeople, useChatPreferences } from '../../api/chat'
import { ChatIcon, PlusIcon, SearchIcon } from '../../components/icons'
import { EmptyState } from '../../components/ui/EmptyState'
import { Skeleton } from '../../components/ui/Skeleton'
import { useToast } from '../../components/toast/useToast'
import { useDebouncedValue } from '../../hooks/useDebouncedValue'
import { cn } from '../../lib/cn'
import { useTypingByChat } from '../../lib/chatTyping'
import { focusRing } from '../../lib/styles'
import { ChatAvatar } from './ChatAvatar'
import { conversationTitle } from './chatFormat'
import { ConversationItem } from './ConversationItem'
import { DesktopAlertsBanner } from './DesktopAlertsBanner'

const VIEWS = [
  { key: 'all', label: 'All' },
  { key: 'unread', label: 'Unread' },
  { key: 'groups', label: 'Groups' },
]

function sortChats(chats) {
  return [...chats].sort((a, b) => Number(b.pinned) - Number(a.pinned) || new Date(b.lastMessageAt) - new Date(a.lastMessageAt))
}

/**
 * The left pane: your chats (pinned first, newest first), a search that also finds colleagues to
 * start a chat with, and All / Unread / Groups filters.
 */
export function ConversationList({ conversations, loading, error, activeId, me, onSelect, onNewChat, onStartWith }) {
  const toast = useToast()
  const [view, setView] = useState('all')
  const [search, setSearch] = useState('')
  const typingByChat = useTypingByChat()
  const preferences = useChatPreferences()
  const query = search.trim().toLowerCase()
  const debounced = useDebouncedValue(query, 200)
  const people = useChatPeople(debounced, { enabled: debounced.length > 0 })

  // A chat nobody has written in yet only shows while it is open.
  const visible = useMemo(() => (conversations ?? []).filter((chat) => chat.lastMessage || chat.id === activeId), [conversations, activeId])
  const unreadTotal = visible.reduce((sum, chat) => sum + (chat.muted || chat.id === activeId ? 0 : chat.unread), 0)

  const shown = useMemo(() => {
    let list = visible
    if (view === 'unread') list = list.filter((chat) => chat.unread > 0 && chat.id !== activeId)
    if (view === 'groups') list = list.filter((chat) => chat.type === 'group')
    if (query) list = list.filter((chat) => conversationTitle(chat).toLowerCase().includes(query) || chat.lastMessage?.preview.toLowerCase().includes(query))
    return sortChats(list)
  }, [visible, view, query, activeId])

  const havingDirect = new Set((conversations ?? []).filter((chat) => chat.type === 'direct').map((chat) => chat.other?.id))
  const newPeople = query ? (people.data ?? []).filter((person) => !havingDirect.has(person.id)) : []

  const setPreferences = (chat) => (change) =>
    preferences.mutate({ id: chat.id, ...change }, { onError: (failure) => toast.error('Could not change that', failure.message) })

  return (
    <section aria-label="Chats" className="flex min-h-0 flex-col">
      <header className="flex flex-col gap-3 px-4 pt-4 pb-2">
        <div className="flex items-center justify-between gap-3">
          <h1 className="text-[1.375rem] font-bold tracking-tight">Messages</h1>
          <button
            type="button"
            onClick={onNewChat}
            aria-label="New message"
            title="New message"
            className={cn('flex size-9 cursor-pointer items-center justify-center rounded-full bg-accent text-white shadow-accent transition-colors hover:bg-accent-hover', focusRing)}
          >
            <PlusIcon size={18} />
          </button>
        </div>
        <label className="flex h-10 items-center gap-2.5 rounded-control bg-page px-3 text-muted focus-within:ring-2 focus-within:ring-focus-ring">
          <SearchIcon size={16} className="flex-none" />
          <span className="sr-only">Search chats and people</span>
          <input
            type="search"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder="Search chats and people"
            className="min-w-0 flex-1 bg-transparent text-[0.875rem] text-ink outline-none placeholder:text-muted"
          />
        </label>
        <div role="tablist" aria-label="Which chats" className="flex gap-1.5">
          {VIEWS.map((item) => (
            <button
              key={item.key}
              type="button"
              role="tab"
              aria-selected={view === item.key}
              onClick={() => setView(item.key)}
              className={cn(
                'flex h-8 cursor-pointer items-center gap-1.5 rounded-full px-3.5 text-[0.78125rem] font-semibold transition-colors',
                view === item.key ? 'bg-accent text-white' : 'bg-page text-ink-2 hover:bg-line-soft',
                focusRing,
              )}
            >
              {item.label}
              {item.key === 'unread' && unreadTotal > 0 && (
                <span className={cn('rounded-full px-1.5 text-[0.6875rem]', view === 'unread' ? 'bg-surface text-accent-ink' : 'bg-accent text-white')}>{unreadTotal}</span>
              )}
            </button>
          ))}
        </div>
      </header>
      <DesktopAlertsBanner />

      <div className="min-h-0 flex-1 overflow-y-auto">
        {loading ? (
          <ul className="flex flex-col" aria-busy="true">
            {[0, 1, 2, 3, 4, 5].map((index) => (
              <li key={index} className="flex items-center gap-3 px-4 py-3">
                <Skeleton className="size-10 rounded-full" />
                <span className="flex flex-1 flex-col gap-2">
                  <Skeleton className="h-3.5 w-32" />
                  <Skeleton className="h-3 w-48" />
                </span>
              </li>
            ))}
          </ul>
        ) : error ? (
          <EmptyState tone="rose" icon={ChatIcon} title="Could not load your chats" description="Check your connection and reload the page." />
        ) : (
          <>
            {shown.length > 0 && (
              <ul>
                {shown.map((chat) => (
                  <ConversationItem
                    key={chat.id}
                    chat={chat}
                    open={chat.id === activeId}
                    me={me}
                    typing={typingByChat[chat.id] ?? []}
                    onSelect={() => onSelect(chat.id)}
                    onPreferences={setPreferences(chat)}
                  />
                ))}
              </ul>
            )}
            {newPeople.length > 0 && (
              <div className="pt-2">
                <h2 className="px-4 pb-1 text-[0.6875rem] font-bold tracking-wide text-muted uppercase">People</h2>
                <ul>
                  {newPeople.slice(0, 8).map((person) => (
                    <li key={person.id}>
                      <button
                        type="button"
                        onClick={() => onStartWith(person)}
                        className={cn('flex w-full cursor-pointer items-center gap-3 px-4 py-2.5 text-left transition-colors hover:bg-page', focusRing)}
                      >
                        <ChatAvatar person={person} size="xl" />
                        <span className="flex min-w-0 flex-col">
                          <span className="truncate text-[0.90625rem] font-semibold">{person.name}</span>
                          <span className="truncate text-[0.75rem] text-muted">{person.team ? `${person.team} · ` : ''}Start a chat</span>
                        </span>
                      </button>
                    </li>
                  ))}
                </ul>
              </div>
            )}
            {shown.length === 0 && newPeople.length === 0 && (
              <EmptyState
                icon={ChatIcon}
                title={query ? 'No matches' : view === 'unread' ? 'You are all caught up' : view === 'groups' ? 'No groups yet' : 'No chats yet'}
                description={
                  query
                    ? 'Try another name.'
                    : view === 'all'
                      ? 'Start a chat with a colleague with the + button.'
                      : view === 'groups'
                        ? 'Make a group for a team or a project.'
                        : 'New messages show up here.'
                }
              />
            )}
          </>
        )}
      </div>
    </section>
  )
}
