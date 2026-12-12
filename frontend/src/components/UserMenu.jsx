import { useState } from 'react'
import { useAuth } from '../auth/useAuth'
import { cn } from '../lib/cn'
import { focusRing } from '../lib/styles'
import { AccountDialog } from './AccountDialog'
import { ChevronRightIcon } from './icons'
import { Avatar } from './ui/Avatar'
import { useSideTooltip } from './useSideTooltip'

/**
 * The signed-in user at the bottom of the sidebar. Opens their Account (profile, password,
 * performance, sign out).
 *
 * @param {boolean} collapsed  Show only the avatar (collapsed sidebar)
 */
export function UserMenu({ collapsed = false, onNavigate }) {
  const { user } = useAuth()
  const [open, setOpen] = useState(false)
  const { triggerProps, tooltip } = useSideTooltip(collapsed)

  return (
    <>
      <button
        type="button"
        aria-haspopup="dialog"
        aria-label={`Account: ${user.name}`}
        onClick={() => setOpen(true)}
        {...triggerProps}
        className={cn(
          'group flex w-full cursor-pointer items-center gap-3 overflow-hidden rounded-xl py-1.5 text-left transition-colors hover:bg-page',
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
        {!collapsed && (
          <ChevronRightIcon
            size={17}
            className="flex-none text-muted transition-transform group-hover:translate-x-0.5"
          />
        )}
        {!open && tooltip(`${user.name} · Account`)}
      </button>
      {open && <AccountDialog open onClose={() => setOpen(false)} onNavigate={onNavigate} />}
    </>
  )
}
