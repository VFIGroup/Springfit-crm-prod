import { Link } from 'react-router'
import { useLinkPreview } from '../../api/chat'
import { ContactIcon, TicketIcon } from '../../components/icons'
import { Skeleton } from '../../components/ui/Skeleton'
import { TONE_CLASSES } from '../../constants/tones'
import { cn } from '../../lib/cn'
import { focusRing } from '../../lib/styles'

const ICONS = { ticket: TicketIcon, customer: ContactIcon }

/**
 * A card for a ticket or customer link inside a message. Clicking it opens the page here. It shows
 * only what the viewer is allowed to see; if they are not, nothing is drawn (the link stays a link).
 */
export function LinkPreview({ link }) {
  const preview = useLinkPreview(link)
  const Icon = ICONS[link.type]

  if (preview.isLoading) return <Skeleton className="h-14 w-64 max-w-full rounded-xl" />
  if (!preview.data) return null
  const card = preview.data

  return (
    <Link
      to={card.path}
      className={cn(
        'flex w-72 max-w-full items-center gap-3 rounded-xl border border-line bg-surface px-3 py-2.5 text-left text-ink no-underline transition-colors hover:bg-page',
        focusRing,
      )}
    >
      <span className="flex size-9 flex-none items-center justify-center rounded-lg bg-accent-tint text-accent-ink">
        <Icon size={18} />
      </span>
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="text-[0.6875rem] font-semibold tracking-wide text-muted uppercase">{card.kind}</span>
        <span className="line-clamp-2 text-[0.84375rem] font-semibold break-words">{card.title}</span>
        {card.subtitle && <span className="truncate text-[0.75rem] text-ink-3">{card.subtitle}</span>}
      </span>
      {card.badge && (
        <span className={cn('flex-none rounded-full px-2 py-0.5 text-[0.6875rem] font-semibold', TONE_CLASSES[card.badge.tone] ?? TONE_CLASSES.neutral)}>
          {card.badge.label}
        </span>
      )}
    </Link>
  )
}
