import { useState } from 'react'
import { useAuth } from '../auth/useAuth'
import { cn } from '../lib/cn'
import { focusRing } from '../lib/styles'
import { AccountDialog } from './AccountDialog'
import { ChevronDownIcon } from './icons'
import { Avatar } from './ui/Avatar'

/**
 * The signed-in user at the right end of the top bar (AppHeader). Opens their Account (profile,
 * appearance, password, performance, sign out). Phones show only the avatar.
 */
export function UserMenu() {
  const { user } = useAuth()
  const [open, setOpen] = useState(false)

  return (
    <>
      <button
        type="button"
        aria-haspopup="dialog"
        aria-label={`Account: ${user.name}`}
        title={`${user.name} · Account`}
        onClick={() => setOpen(true)}
        className={cn(
          'group flex max-w-60 flex-none cursor-pointer items-center gap-2.5 rounded-full p-1 text-left transition-colors hover:bg-page sm:pr-2.5',
          open && 'bg-page',
          focusRing,
        )}
      >
        <Avatar name={user.name} userId={user.id} size="md" />
        <span className="hidden min-w-0 flex-col sm:flex">
          <span className="truncate text-sm leading-tight font-semibold">{user.name}</span>
          <span className="truncate text-xs leading-tight text-muted">{user.role?.name}</span>
        </span>
        <ChevronDownIcon size={16} className="hidden flex-none text-muted sm:block" />
      </button>
      {open && <AccountDialog open onClose={() => setOpen(false)} />}
    </>
  )
}
