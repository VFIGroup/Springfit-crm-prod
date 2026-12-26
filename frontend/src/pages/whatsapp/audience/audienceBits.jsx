import { Pill } from '../../../components/ui/Pill'
import { cn } from '../../../lib/cn'
import { CONSENT_LABEL, CONSENT_TONE, EXCLUSION_LABEL } from './audienceFormat'

/** Small pieces shared by the Audience tabs: labels, consent / tag pills, stat tiles, table cells. */

export function ConsentPill({ status, className }) {
  return (
    <Pill size="sm" tone={CONSENT_TONE[status] ?? 'neutral'} className={className}>
      {CONSENT_LABEL[status] ?? status}
    </Pill>
  )
}

export function TagPill({ tag, className }) {
  return (
    <Pill size="sm" tone={tag.color ?? 'lavender'} className={cn(tag.archived && 'opacity-60', className)} title={tag.archived ? 'Archived tag' : undefined}>
      {tag.name}
    </Pill>
  )
}

/** "Eligible" or why not. */
export function EligibilityPill({ contact }) {
  if (contact.eligible) return <Pill size="sm" tone="mint">Eligible</Pill>
  return (
    <Pill size="sm" tone={contact.excludedBecause === 'suppressed' || contact.excludedBecause === 'opted_out' ? 'rose' : 'neutral'}>
      {EXCLUSION_LABEL[contact.excludedBecause] ?? 'Not eligible'}
    </Pill>
  )
}

/** A headline number with a label and an optional line under it. */
export function StatTile({ label, value, hint, tone = 'lavender', icon: Icon, loading }) {
  const tints = {
    lavender: 'bg-lavender text-lavender-ink',
    mint: 'bg-mint text-mint-ink',
    peach: 'bg-peach text-peach-ink',
    sky: 'bg-sky text-sky-ink',
    rose: 'bg-rose text-rose-ink',
    sun: 'bg-sun text-sun-ink',
    neutral: 'bg-neutral text-neutral-ink',
  }
  return (
    <section aria-label={label} className="flex min-w-0 flex-col gap-2 rounded-section border border-line bg-surface px-5 py-4 shadow-card">
      <div className="flex items-center justify-between gap-2">
        <span className="text-[0.8125rem] font-semibold text-ink-2">{label}</span>
        {Icon && (
          <span className={cn('flex size-8 flex-none items-center justify-center rounded-xl', tints[tone])}>
            <Icon size={16} />
          </span>
        )}
      </div>
      {loading ? (
        <span className="h-8 w-24 animate-pulse rounded-lg bg-page" />
      ) : (
        <span className="text-[1.75rem] leading-none font-bold tracking-tight tabular-nums">{value}</span>
      )}
      {hint && <span className="text-[0.78125rem] text-muted">{hint}</span>}
    </section>
  )
}
