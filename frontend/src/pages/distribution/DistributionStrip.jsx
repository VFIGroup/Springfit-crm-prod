import { useDistributionOverview } from '../../api/distribution'
import { ChevronRightIcon } from '../../components/icons'
import { ButtonLink } from '../../components/ui/ButtonLink'
import { cn } from '../../lib/cn'
import { formatShift, formatWait, STATUS_INFO } from './distributionFormat'
import { AnimatedNumber, StatusOrb } from './StudioParts'

function Figure({ label, value, format }) {
  return (
    <div className="flex min-w-0 flex-col">
      <span className="truncate text-[0.6875rem] font-semibold tracking-wide text-muted uppercase">{label}</span>
      <AnimatedNumber value={value} format={format} className="text-xl leading-tight font-bold tracking-tight" />
    </div>
  )
}

/**
 * Leads page, Super Admin only: today at a glance and the way into the Distribution Studio.
 */
export function DistributionStrip() {
  const overview = useDistributionOverview()
  const data = overview.data
  if (!data) return <div className="h-[4.5rem] flex-none animate-pulse rounded-card border border-line bg-surface" aria-hidden="true" />

  const info = STATUS_INFO[data.status] ?? STATUS_INFO.off
  return (
    <section
      aria-label="Lead distribution"
      className={cn(
        'flex flex-none flex-wrap items-center gap-x-8 gap-y-3 rounded-card border bg-surface px-5 py-3.5 shadow-card',
        data.status === 'live' ? 'border-mint' : 'border-line',
      )}
    >
      <div className="flex items-center gap-3">
        <StatusOrb status={data.status} size="lg" />
        <div className="flex flex-col">
          <span className="text-[0.875rem] font-bold">Distribution {info.label.toLowerCase()}</span>
          <span className="text-xs text-muted">
            {data.status === 'outside_hours' && data.nextShiftAt
              ? `Resumes ${formatShift(data.nextShiftAt)}`
              : data.status === 'live'
                ? 'Sharing new leads automatically'
                : 'New leads wait for manual assignment'}
          </span>
        </div>
      </div>
      <div className="grid flex-1 grid-cols-2 gap-x-6 gap-y-2 sm:grid-cols-4">
        <Figure label="Received today" value={data.today.received} />
        <Figure label="Auto-assigned" value={data.today.assigned} />
        <Figure label="Waiting" value={data.today.waiting} />
        <Figure label="Avg to assign" value={data.today.avgAssignMs ?? '—'} format={formatWait} />
      </div>
      <ButtonLink to="/leads/distribution" variant={data.status === 'off' ? 'primary' : 'secondary'} className="gap-1.5">
        Distribution
        <ChevronRightIcon size={16} />
      </ButtonLink>
    </section>
  )
}
