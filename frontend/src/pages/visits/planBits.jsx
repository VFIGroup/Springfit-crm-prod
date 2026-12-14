import { Pill } from '../../components/ui/Pill'
import { cn } from '../../lib/cn'
import { WEEK } from './planFormat'
import { useVisitLookups } from './visitFormat'

export function PlanStatusPill({ status, className }) {
  const { planStatus } = useVisitLookups()
  const info = planStatus(status)
  return (
    <Pill tone={info.tone} size="sm" className={className}>
      {info.label}
    </Pill>
  )
}

/** Seven small bars: how many shops each day of the week has. */
export function WeekStrip({ perDay = {}, className }) {
  const max = Math.max(1, ...Object.values(perDay))
  const days = perDay.sun ? WEEK : WEEK.slice(0, 6)
  return (
    <div className={cn('flex items-end gap-1.5', className)} aria-label={days.map((day) => `${day.short} ${perDay[day.key] ?? 0}`).join(', ')}>
      {days.map((day) => {
        const count = perDay[day.key] ?? 0
        return (
          <span key={day.key} className="flex w-7 flex-col items-center gap-1" aria-hidden="true">
            <span className="text-[0.6875rem] font-semibold text-ink-2 tabular-nums">{count || ''}</span>
            <span className="flex h-7 w-full items-end overflow-hidden rounded-md bg-page">
              <span className={cn('w-full rounded-md', count ? 'bg-accent' : '')} style={{ height: `${(count / max) * 100}%` }} />
            </span>
            <span className="text-[0.6875rem] text-muted">{day.short.slice(0, 2)}</span>
          </span>
        )
      })}
    </div>
  )
}
