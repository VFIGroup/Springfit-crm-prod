import { useRef, useState } from 'react'
import { BellOffIcon, MoreIcon, PinIcon } from '../../components/icons'
import { Menu } from '../../components/ui/Menu'
import { cn } from '../../lib/cn'
import { focusRing } from '../../lib/styles'
import { ChatAvatar } from './ChatAvatar'
import { conversationTitle, listTime } from './chatFormat'

const firstName = (name = '') => name.split(/\s+/)[0]

/** One chat in the list: avatar, name, last message, time, and unread badge. */
export function ConversationItem({ chat, open, me, typing, onSelect, onPreferences }) {
  const [menuOpen, setMenuOpen] = useState(false)
  const menuButton = useRef(null)
  // The chat on screen is being read, so it never shows as unread.
  const unread = open ? 0 : chat.unread
  const last = chat.lastMessage
  const mine = last?.sender?.id === me

  let preview = last?.preview ?? ''
  if (last && last.sender && chat.type === 'group') preview = `${mine ? 'You' : firstName(last.sender.name)}: ${preview}`
  else if (last && mine) preview = `You: ${preview}`

  return (
    <li className="group/item relative">
      <button
        type="button"
        onClick={onSelect}
        aria-current={open ? 'true' : undefined}
        className={cn(
          'flex w-full cursor-pointer items-center gap-3 px-4 py-3 text-left transition-colors',
          open ? 'bg-accent-tint' : 'hover:bg-page',
          focusRing,
        )}
      >
        <ChatAvatar chat={chat} size="xl" />
        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="flex items-baseline justify-between gap-2">
            <span className={cn('truncate text-[0.90625rem]', unread > 0 ? 'font-bold' : 'font-semibold')}>{conversationTitle(chat)}</span>
            {last && (
              <time dateTime={last.at} className={cn('flex-none text-[0.71875rem]', unread > 0 && !chat.muted ? 'font-semibold text-accent-ink' : 'text-muted')}>
                {listTime(last.at)}
              </time>
            )}
          </span>
          <span className="flex items-center justify-between gap-2">
            {typing.length > 0 ? (
              <span className="truncate text-[0.8125rem] font-medium text-accent-ink italic">
                {chat.type === 'group' ? `${firstName(typing[0])} is typing…` : 'typing…'}
              </span>
            ) : (
              <span className={cn('truncate text-[0.8125rem]', unread > 0 ? 'font-medium text-ink-2' : 'text-muted')}>{preview || 'No messages yet'}</span>
            )}
            {/* On hover the options button takes this spot, so the badges step aside (the time stays visible). */}
            <span className={cn('flex flex-none items-center gap-1.5 text-muted group-focus-within/item:invisible group-hover/item:invisible', menuOpen && 'invisible')}>
              {chat.muted && <BellOffIcon size={14} aria-label="Muted" />}
              {chat.pinned && <PinIcon size={14} aria-label="Pinned" />}
              {unread > 0 && chat.mentions > 0 && (
                <span
                  className="flex size-5 items-center justify-center rounded-full bg-accent text-[0.6875rem] font-bold text-white"
                  aria-label="You were mentioned"
                  title="You were mentioned"
                >
                  @
                </span>
              )}
              {unread > 0 && (
                <span
                  className={cn(
                    'flex h-5 min-w-5 items-center justify-center rounded-full px-1.5 text-[0.6875rem] font-bold',
                    chat.muted && !chat.mentions ? 'bg-neutral text-neutral-ink' : 'bg-accent text-white',
                  )}
                  aria-label={`${unread} unread`}
                >
                  {unread > 99 ? '99+' : unread}
                </span>
              )}
            </span>
          </span>
        </span>
      </button>
      <button
        ref={menuButton}
        type="button"
        onClick={() => setMenuOpen((value) => !value)}
        aria-label={`Options for ${conversationTitle(chat)}`}
        aria-expanded={menuOpen}
        className={cn(
          'absolute right-3 bottom-2.5 hidden size-7 cursor-pointer items-center justify-center rounded-full bg-surface text-muted shadow-xs hover:text-ink focus-visible:flex group-hover/item:flex',
          menuOpen && 'flex',
          focusRing,
        )}
      >
        <MoreIcon size={16} />
      </button>
      <Menu
        anchorRef={menuButton}
        open={menuOpen}
        onClose={() => setMenuOpen(false)}
        items={[
          { key: 'pin', label: chat.pinned ? 'Unpin' : 'Pin to top', icon: PinIcon, onSelect: () => onPreferences({ pinned: !chat.pinned }) },
          { key: 'mute', label: chat.muted ? 'Unmute' : 'Mute', icon: BellOffIcon, onSelect: () => onPreferences({ muted: !chat.muted }) },
        ]}
      />
    </li>
  )
}
