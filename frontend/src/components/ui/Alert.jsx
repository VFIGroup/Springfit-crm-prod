import { cn } from '../../lib/cn'

const TONES = {
  error: 'bg-rose text-rose-ink',
  success: 'bg-mint text-mint-ink',
  info: 'bg-sky text-sky-ink',
  warning: 'bg-sun text-sun-ink',
}

/** Message box. Errors are announced to screen readers immediately. */
export function Alert({ tone = 'error', className, ...props }) {
  return (
    <div
      role={tone === 'error' ? 'alert' : 'status'}
      className={cn('rounded-control px-4 py-3 text-[0.84375rem] leading-snug font-medium', TONES[tone], className)}
      {...props}
    />
  )
}
