import { HotelIcon } from './icons'
import { Pill } from './ui/Pill'
import { cn } from '../lib/cn'

/**
 * Marks a hotel lead (from a hotel campaign: hotels, resorts, guest houses buying in bulk).
 * Shows nothing for retail leads. `compact` for table rows, the full label in the lead drawer.
 */
export function HotelBadge({ lead, compact = false, className }) {
  if (lead?.leadType !== 'hotel') return null
  return (
    <Pill
      tone="sun"
      title="Hotel lead: came from a hotel campaign"
      className={cn(
        'gap-1',
        compact && 'shrink-0 px-1.5 py-0.5 text-[0.65625rem] font-bold',
        className,
      )}
    >
      <HotelIcon size={compact ? 11 : 12} strokeWidth={2.2} />
      {compact ? 'Hotel' : 'Hotel lead'}
    </Pill>
  )
}
