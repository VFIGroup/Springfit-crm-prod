import { Link } from 'react-router'
import { useDistributionStatus } from '../../api/distribution'
import { ShuffleIcon } from '../../components/icons'
import { cn } from '../../lib/cn'
import { focusRing } from '../../lib/styles'
import { STATUS_INFO } from './distributionFormat'

// Green: leads are being routed. Red: off. Amber: dry run, or on but outside office hours.
const LIGHTS = {
  live: '#34D399',
  off: '#F87171',
  dry_run: '#FBBF24',
  outside_hours: '#FBBF24',
}

/** Leads page header (Super Admin): the way into the distribution console, with its status. */
export function DistributionButton() {
  const status = useDistributionStatus().data?.status
  return (
    <Link
      to="/distribution"
      className={cn(
        'inline-flex h-11 items-center gap-2.5 rounded-control bg-night px-4 text-sm font-semibold text-night-ink shadow-card transition-colors hover:bg-night/90',
        focusRing,
      )}
    >
      <ShuffleIcon size={17} />
      Distribution
      {status && (
        <span className="relative flex size-2.5" title={STATUS_INFO[status]?.badge ?? status}>
          {status === 'live' && (
            <span className="absolute inset-0 rounded-full motion-safe:animate-ping-soft" style={{ background: LIGHTS.live }} />
          )}
          <span
            className="relative size-2.5 rounded-full"
            style={{ background: LIGHTS[status], boxShadow: `0 0 8px ${LIGHTS[status]}` }}
          />
          <span className="sr-only">{STATUS_INFO[status]?.badge ?? status}</span>
        </span>
      )}
    </Link>
  )
}
