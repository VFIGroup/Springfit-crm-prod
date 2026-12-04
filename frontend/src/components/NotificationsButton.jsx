import { cn } from '../lib/cn'
import { focusRing } from '../lib/styles'
import { BellIcon } from './icons'

/** Bell button with an "unread" dot. Not wired to real notifications yet. */
export function NotificationsButton({ hasUnread = false }) {
  return (
    <button
      type="button"
      aria-label={hasUnread ? 'Notifications (unread)' : 'Notifications'}
      className={cn(
        'relative flex size-11.5 cursor-pointer items-center justify-center rounded-control border border-line bg-surface text-ink-2 shadow-xs transition-colors hover:bg-page',
        focusRing,
      )}
    >
      <BellIcon />
      {hasUnread && (
        <span className="absolute top-2.75 right-3 size-2 rounded-full bg-src-google ring-2 ring-surface" />
      )}
    </button>
  )
}
