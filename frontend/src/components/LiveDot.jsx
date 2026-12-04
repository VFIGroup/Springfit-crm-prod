import { cn } from '../lib/cn'

/** Small green "live" indicator with a soft halo. */
export function LiveDot({ className }) {
  return (
    <span
      aria-hidden="true"
      className={cn('size-2 flex-none rounded-full bg-src-web ring-3 ring-mint', className)}
    />
  )
}
