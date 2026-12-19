import { useEffect, useRef, useState } from 'react'
import { NavLink, useNavigate } from 'react-router'
import { useChatUnread } from '../api/chat'
import { useUnreadCount } from '../api/notifications'
import { useAuth } from '../auth/useAuth'
import { P } from '../constants/permissions'
import { cn } from '../lib/cn'
import { focusRing } from '../lib/styles'
import { BrandMark } from './BrandMark'
import { BellIcon, MenuIcon, MessagesIcon } from './icons'
import { MOBILE_MENU_ID } from './MobileNav'
import { SearchField } from './SearchField'
import { UserMenu } from './UserMenu'

const IS_MAC = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform ?? '')

/**
 * The bar across the top of every signed-in screen: lead search, Messages, Notifications and the
 * signed-in user. It sits above the content area (outside the part that scrolls), so it never
 * moves. On phones it also has the logo and the menu button.
 *
 * Keep it free of z-index and sticky positioning: it doesn't need either, and the sidebar's
 * collapse button overlaps its left edge.
 */
export function AppHeader({ menuOpen, onOpenMenu }) {
  const { can } = useAuth()

  return (
    <header className="flex h-16 flex-none items-center gap-3 border-b border-line bg-surface pr-3 pl-2 sm:pr-4 lg:gap-4 lg:pr-6 lg:pl-8">
      <div className="flex items-center gap-1 lg:hidden">
        <button
          type="button"
          onClick={onOpenMenu}
          aria-label="Open menu"
          aria-expanded={menuOpen}
          aria-controls={MOBILE_MENU_ID}
          className={cn(
            'flex size-11 cursor-pointer items-center justify-center rounded-control text-ink-2 transition-colors hover:bg-page',
            focusRing,
          )}
        >
          <MenuIcon />
        </button>
        <BrandMark compact className="sm:hidden" />
        <BrandMark className="hidden sm:flex" />
      </div>

      {can(P.LEAD_VIEW) && <LeadSearch />}

      <div className="ml-auto flex flex-none items-center gap-1.5 sm:gap-2">
        <MessagesLink />
        <NotificationsLink />
        <div aria-hidden="true" className="mx-1 hidden h-8 w-px bg-line sm:block" />
        <UserMenu />
      </div>
    </header>
  )
}

/** Searches leads: Enter opens the Leads page with the text. Ctrl/⌘ + K jumps here from anywhere. */
function LeadSearch() {
  const navigate = useNavigate()
  const inputRef = useRef(null)
  const [text, setText] = useState('')

  useEffect(() => {
    function onKeyDown(event) {
      if (event.key.toLowerCase() !== 'k' || !(event.metaKey || event.ctrlKey) || event.altKey || event.shiftKey) return
      if (document.querySelector('dialog[open]')) return
      event.preventDefault()
      inputRef.current?.focus()
      inputRef.current?.select()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [])

  function submit(event) {
    event.preventDefault()
    const query = text.trim()
    if (!query) return
    navigate(`/leads?q=${encodeURIComponent(query)}`)
    setText('')
    inputRef.current?.blur()
  }

  return (
    <form role="search" onSubmit={submit} className="hidden min-w-0 flex-1 md:flex">
      <SearchField
        ref={inputRef}
        label="Search leads"
        placeholder="Search leads by name, phone or city"
        value={text}
        onChange={(event) => setText(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Escape') {
            setText('')
            event.currentTarget.blur()
          }
        }}
        className="h-10 max-w-md bg-page shadow-none"
        endAdornment={
          <kbd
            aria-hidden="true"
            className="hidden flex-none rounded-md border border-line bg-surface px-1.5 py-0.5 font-sans text-[0.6875rem] font-semibold text-muted xl:block"
          >
            {IS_MAC ? '⌘K' : 'Ctrl K'}
          </kbd>
        }
      />
    </form>
  )
}

function MessagesLink() {
  const { data } = useChatUnread()
  const unread = data?.messages ?? 0
  return (
    <HeaderIconLink
      to="/messages"
      icon={MessagesIcon}
      label={unread ? `Messages, ${unread} unread` : 'Messages'}
      count={unread}
      badgeClassName="bg-lavender-solid"
    />
  )
}

function NotificationsLink() {
  const { data: unread = 0 } = useUnreadCount()
  return (
    <HeaderIconLink
      to="/notifications"
      icon={BellIcon}
      label={unread ? `Notifications, ${unread} unread` : 'Notifications'}
      count={unread}
      badgeClassName="bg-peach-solid"
    />
  )
}

/** Round icon link with a live count badge; tinted while its page is open. */
function HeaderIconLink({ to, icon: Icon, label, count, badgeClassName }) {
  return (
    <NavLink
      to={to}
      aria-label={label}
      title={label}
      className={({ isActive }) =>
        cn(
          'relative flex size-10 flex-none cursor-pointer items-center justify-center rounded-full text-ink-2 transition-colors hover:bg-page hover:text-ink',
          isActive && 'bg-accent-tint text-accent-ink hover:bg-accent-tint hover:text-accent-ink',
          focusRing,
        )
      }
    >
      <Icon size={20} />
      {count > 0 && (
        <span
          aria-hidden="true"
          className={cn(
            'absolute -top-0.5 -right-0.5 flex h-4.5 min-w-4.5 items-center justify-center rounded-full px-1 text-[0.625rem] font-bold text-white tabular-nums ring-2 ring-surface',
            badgeClassName,
          )}
        >
          {count > 99 ? '99+' : count}
        </span>
      )}
    </NavLink>
  )
}
