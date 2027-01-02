import { cn } from '../../../lib/cn'

/** `value` 0…1. */
export function ProgressBar({ value, label, tone = 'accent', className }) {
  const percent = Math.round(Math.min(1, Math.max(0, value || 0)) * 100)
  return (
    <div
      role="progressbar"
      aria-label={label}
      aria-valuenow={percent}
      aria-valuemin={0}
      aria-valuemax={100}
      className={cn('h-2 w-full overflow-hidden rounded-full bg-neutral', className)}
    >
      <div className={cn('h-full rounded-full transition-[width]', tone === 'rose' ? 'bg-rose-ink' : 'bg-accent')} style={{ width: `${percent}%` }} />
    </div>
  )
}
