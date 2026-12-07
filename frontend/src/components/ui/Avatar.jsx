import { TONE_CLASSES } from '../../constants/tones'
import { cn } from '../../lib/cn'
import { getInitials } from '../../lib/format'

const SIZES = {
  sm: 'size-8.5 text-[0.6875rem]', // 34px, stacked "online" avatars
  md: 'size-9 text-xs', // 36px, tables
  lg: 'size-9.5 text-xs', // 38px, lists
  xl: 'size-10 text-[0.8125rem]', // 40px, signed-in user
}

/** Round initials badge. Pass `name` (initials are worked out) or `label` to show as-is. */
export function Avatar({ name, label, tone = 'lavender', size = 'md', className }) {
  return (
    <span
      aria-hidden="true"
      className={cn(
        'flex flex-none items-center justify-center rounded-full font-bold',
        TONE_CLASSES[tone],
        SIZES[size],
        className,
      )}
    >
      {label ?? getInitials(name)}
    </span>
  )
}
