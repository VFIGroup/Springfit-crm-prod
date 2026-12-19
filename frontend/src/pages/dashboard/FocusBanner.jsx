import { useLeadSummary } from '../../api/leads'
import { ChevronRightIcon } from '../../components/icons'
import { ButtonLink } from '../../components/ui/ButtonLink'
import { useAuth } from '../../auth/useAuth'
import { P } from '../../constants/permissions'
import { formatCount, formatDuration, minutesSince } from '../leads/leadFormat'

/**
 * "Today's focus": new leads nobody has called yet. People who assign see the unassigned queue;
 * everyone else their own new leads (GET /leads/summary decides). Hidden when nothing waits.
 */
export function FocusBanner() {
  const { can } = useAuth()
  const { data } = useLeadSummary()
  const waiting = data?.waiting
  if (!waiting?.count) return null

  const queue = can(P.LEAD_ASSIGN)
  const oldest = waiting.oldestReceivedAt ? formatDuration(minutesSince(waiting.oldestReceivedAt)) : null

  return (
    <section className="flex flex-wrap items-center justify-between gap-4 rounded-section bg-accent-tint px-6 py-5 motion-safe:animate-card-in">
      <div className="flex grow basis-80 flex-col gap-1">
        <span className="text-[0.71875rem] font-bold tracking-widest text-accent-ink uppercase">Today’s focus</span>
        <h2 className="text-[1.25rem] font-bold tracking-[-0.015em]">
          {formatCount(waiting.count, waiting.capped)} new {waiting.count === 1 ? 'lead' : 'leads'}{' '}
          {queue ? 'waiting for an owner' : 'waiting for your first call'}
        </h2>
        {oldest && <span className="text-sm text-ink-3">The oldest one has waited {oldest}.</span>}
      </div>
      <ButtonLink to={queue ? '/leads?view=unassigned' : '/leads?view=new'} className="gap-2 rounded-xl px-4.5">
        {queue ? 'Open the queue' : 'Start calling'}
        <ChevronRightIcon size={17} />
      </ButtonLink>
    </section>
  )
}
