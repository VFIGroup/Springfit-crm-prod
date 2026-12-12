import { Link } from 'react-router'
import { useUnreadCount } from '../api/notifications'
import { cn } from '../lib/cn'
import { focusRing } from '../lib/styles'
import { BellIcon } from './icons'

/** Bell link to the Notifications page with the live unread count. */
export function NotificationsButton() {
  const { data: unread = 0 } = useUnreadCount()
  return (
    <Link
      to="/notifications"
      aria-label={unread ? `Notifications (${unread} unread)` : 'Notifications'}
      className={cn(
        'relative flex size-11.5 cursor-pointer items-center justify-center rounded-control border border-line bg-surface text-ink-2 shadow-xs transition-colors hover:bg-page',
        focusRing,
      )}
    >
      <BellIcon />
      {unread > 0 && (
        <span className="absolute -top-1.5 -right-1.5 flex h-5 min-w-5 items-center justify-center rounded-full bg-peach-solid px-1.5 text-[0.6875rem] font-bold text-white tabular-nums ring-2 ring-surface">
          {unread > 99 ? '99+' : unread}
        </span>
      )}
    </Link>
  )
}
