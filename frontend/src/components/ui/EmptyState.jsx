import { cn } from '../../lib/cn'

/** Friendly "nothing here" / "something went wrong" block with an optional action. */
export function EmptyState({ icon: Icon, title, description, action, tone = 'lavender', className }) {
  const tile = tone === 'rose' ? 'bg-rose text-rose-ink' : 'bg-lavender text-lavender-ink'
  return (
    <div className={cn('flex flex-col items-center gap-3 px-6 py-14 text-center', className)}>
      {Icon && (
        <span className={cn('flex size-12 items-center justify-center rounded-control', tile)}>
          <Icon size={22} />
        </span>
      )}
      <div className="flex max-w-sm flex-col gap-1">
        <h3 className="text-base font-bold">{title}</h3>
        {description && <p className="text-[0.84375rem] leading-relaxed text-muted">{description}</p>}
      </div>
      {action && <div className="pt-1">{action}</div>}
    </div>
  )
}
