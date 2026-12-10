import { Link } from 'react-router'
import { useDistributionStatus } from '../../api/distribution'
import { ChevronRightIcon, FlaskIcon, LockIcon, ShuffleIcon } from '../../components/icons'
import { ButtonLink } from '../../components/ui/ButtonLink'
import { cn } from '../../lib/cn'
import { focusRing } from '../../lib/styles'
import { STATUS_INFO } from './distributionFormat'

const BADGE_TONES = {
  off: 'bg-white/15 text-white',
  dry_run: 'bg-sky text-sky-ink',
  live: 'bg-src-web text-white',
  outside_hours: 'bg-sun text-sun-ink',
}

/** Leads page header (Super Admin): the way into the distribution console, with its status. */
export function DistributionButton() {
  const status = useDistributionStatus().data?.status
  return (
    <Link
      to="/distribution"
      className={cn(
        'inline-flex h-11 items-center gap-2.5 rounded-control bg-ink px-4 text-sm font-semibold text-white shadow-card transition-colors hover:bg-ink-2',
        focusRing,
      )}
    >
      <ShuffleIcon size={17} />
      Distribution
      {status && (
        <span className={cn('rounded-full px-2 py-0.5 text-[0.6875rem] font-bold', BADGE_TONES[status])}>
          {STATUS_INFO[status]?.badge ?? status}
        </span>
      )}
    </Link>
  )
}

/** Leads page (Super Admin): says plainly when new leads are not being routed. */
export function DistributionBanner() {
  const status = useDistributionStatus().data?.status
  if (status !== 'off' && status !== 'dry_run') return null
  const dryRun = status === 'dry_run'
  const Icon = dryRun ? FlaskIcon : LockIcon
  return (
    <section
      aria-label="Lead distribution"
      className="flex flex-none flex-wrap items-center gap-4 rounded-card border border-line bg-surface px-5 py-4 shadow-card sm:flex-nowrap"
    >
      <span
        className={cn(
          'flex size-10 flex-none items-center justify-center rounded-xl',
          dryRun ? 'bg-sky text-sky-ink' : 'bg-peach text-peach-ink',
        )}
      >
        <Icon size={19} />
      </span>
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="text-[0.9375rem] font-bold">
          {dryRun ? 'Distribution is in a dry run' : 'Auto-distribution is off'}
        </span>
        <span className="text-[0.8125rem] leading-snug text-muted">
          {dryRun
            ? 'The console shows who would get each new lead, but nothing is assigned. New leads stay in Unassigned.'
            : 'New leads stay in Unassigned until someone assigns them. Turn it on from a start date so older leads aren’t swept in.'}
        </span>
      </div>
      <ButtonLink to="/distribution" variant="secondary" className="flex-none gap-1.5">
        Open distribution console
        <ChevronRightIcon size={16} />
      </ButtonLink>
    </section>
  )
}
