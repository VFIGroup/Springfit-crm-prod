import { useEffect, useRef, useState } from 'react'
import { Link } from 'react-router'
import { useAuth } from '../auth/useAuth'
import { cn } from '../lib/cn'
import { focusRing } from '../lib/styles'
import { ChartIcon, ChevronsUpDownIcon, KeyIcon, LogoutIcon } from './icons'
import { P } from '../constants/permissions'
import { Avatar } from './ui/Avatar'
import { useSideTooltip } from './useSideTooltip'

const itemClass =
  'flex min-h-10 w-full cursor-pointer items-center gap-2.5 rounded-xl px-3 text-left text-sm font-medium text-ink-2 transition-colors hover:bg-page hover:text-ink'

/**
 * The signed-in user at the bottom of the sidebar. Opens a small menu upwards.
 *
 * @param {boolean} collapsed  Show only the avatar (collapsed sidebar)
 */
export function UserMenu({ collapsed = false, onNavigate }) {
  const { user, can, logout } = useAuth()
  const [open, setOpen] = useState(false)
  const containerRef = useRef(null)
  const { triggerProps, tooltip } = useSideTooltip(collapsed)

  // Close when clicking elsewhere or pressing Escape.
  useEffect(() => {
    if (!open) return undefined
    const closeOnOutsideClick = (event) => {
      if (!containerRef.current?.contains(event.target)) setOpen(false)
    }
    const closeOnEscape = (event) => {
      if (event.key === 'Escape') setOpen(false)
    }
    document.addEventListener('mousedown', closeOnOutsideClick)
    document.addEventListener('keydown', closeOnEscape)
    return () => {
      document.removeEventListener('mousedown', closeOnOutsideClick)
      document.removeEventListener('keydown', closeOnEscape)
    }
  }, [open])

  function close() {
    setOpen(false)
    onNavigate?.()
  }

  return (
    <div ref={containerRef} className="relative">
      {open && (
        <div
          role="menu"
          aria-label="Account"
          className={cn(
            'absolute bottom-full z-30 mb-2 flex flex-col gap-0.5 rounded-control border border-line bg-surface p-1.5 shadow-card',
            collapsed ? 'left-0 w-56' : 'inset-x-0',
          )}
        >
          {can(P.LEAD_VIEW) && (
            <Link role="menuitem" to={`/people/${user.id}`} onClick={close} className={cn(itemClass, focusRing)}>
              <ChartIcon size={18} />
              My performance
            </Link>
          )}
          <Link role="menuitem" to="/change-password" onClick={close} className={cn(itemClass, focusRing)}>
            <KeyIcon size={18} />
            Change password
          </Link>
          <button
            role="menuitem"
            type="button"
            onClick={() => {
              close()
              logout()
            }}
            className={cn(itemClass, 'text-rose-ink hover:bg-rose hover:text-rose-ink', focusRing)}
          >
            <LogoutIcon size={18} />
            Sign out
          </button>
        </div>
      )}

      <button
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((current) => !current)}
        {...triggerProps}
        className={cn(
          'flex w-full cursor-pointer items-center gap-3 overflow-hidden rounded-xl py-1.5 text-left transition-colors hover:bg-page',
          collapsed ? 'justify-center' : 'px-2.5',
          open && 'bg-page',
          focusRing,
        )}
      >
        <Avatar name={user.name} size="xl" />
        <span className={collapsed ? 'sr-only' : 'flex min-w-0 flex-1 flex-col gap-0.5'}>
          <span className="truncate text-sm font-semibold">{user.name}</span>
          <span className="truncate text-xs text-muted">{user.role?.name}</span>
        </span>
        {!collapsed && <ChevronsUpDownIcon size={18} className="flex-none text-muted" />}
        {!open && tooltip(user.name)}
      </button>
    </div>
  )
}
