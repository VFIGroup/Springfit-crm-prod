import { cn } from '../../lib/cn'

export function Label({ className, ...props }) {
  return <label className={cn('text-[0.8125rem] font-semibold text-ink-2', className)} {...props} />
}

/** Text input with the design's fill, border and focus ring. */
export function Input({ className, ...props }) {
  return (
    <input
      className={cn(
        'h-12.5 w-full rounded-control border border-field-line bg-field px-4 text-[0.90625rem] text-ink outline-none transition-colors',
        'placeholder:text-muted focus:border-focus focus:bg-surface focus:ring-3 focus:ring-focus-ring',
        'aria-invalid:border-rose-ink aria-invalid:focus:border-rose-ink aria-invalid:focus:ring-rose',
        className,
      )}
      {...props}
    />
  )
}
