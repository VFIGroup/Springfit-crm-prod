import { cn } from '../../lib/cn'

/** Multi-line text input matching <Input>. */
export function Textarea({ className, ...props }) {
  return (
    <textarea
      className={cn(
        'min-h-22 w-full resize-y rounded-control border border-field-line bg-field px-4 py-3 text-[0.90625rem] leading-relaxed text-ink outline-none transition-colors',
        'placeholder:text-muted focus:border-focus focus:bg-surface focus:ring-3 focus:ring-focus-ring',
        'aria-invalid:border-rose-ink disabled:cursor-not-allowed disabled:opacity-60',
        className,
      )}
      {...props}
    />
  )
}
