import { cn } from '../../lib/cn'

/** Large white content card ("Card" pattern in index.css). */
export function Card({ className, ...props }) {
  return (
    <section
      className={cn(
        'flex min-w-0 flex-col rounded-section border border-line bg-surface px-6.5 py-6 shadow-card',
        className,
      )}
      {...props}
    />
  )
}

/** Card title with an optional subtitle on the left and an optional action on the right. */
export function CardHeader({ title, subtitle, action, className }) {
  return (
    <div className={cn('flex flex-wrap items-start justify-between gap-3', className)}>
      <div className="flex flex-col gap-1">
        {typeof title === 'string' ? <h2 className="text-[1.0625rem] font-bold">{title}</h2> : title}
        {subtitle && <span className="text-[0.8125rem] text-muted">{subtitle}</span>}
      </div>
      {action}
    </div>
  )
}

/** Small uppercase label above a group, e.g. "Lead sources". */
export function Eyebrow({ className, ...props }) {
  return (
    <span
      className={cn('text-[0.6875rem] font-bold tracking-widest text-muted uppercase', className)}
      {...props}
    />
  )
}
