import { cn } from '../../lib/cn'

/** Grey placeholder shown while content loads. Size it with className (e.g. "h-4 w-32"). */
export function Skeleton({ className }) {
  return <span aria-hidden="true" className={cn('block animate-pulse rounded-lg bg-line-soft', className)} />
}
