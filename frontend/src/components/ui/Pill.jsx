import { TONE_CLASSES } from '../../constants/tones'
import { cn } from '../../lib/cn'

const SIZES = {
  md: 'px-2.5 py-1 text-xs font-semibold', // table status/source pills
  sm: 'px-2.5 py-1 text-[0.71875rem] font-bold', // small badges
}

/** Rounded label in one of the soft-palette tones: <Pill tone="mint">Converted</Pill> */
export function Pill({ tone = 'neutral', size = 'md', className, ...props }) {
  return (
    <span
      className={cn(
        'inline-flex items-center rounded-full whitespace-nowrap',
        TONE_CLASSES[tone],
        SIZES[size],
        className,
      )}
      {...props}
    />
  )
}
