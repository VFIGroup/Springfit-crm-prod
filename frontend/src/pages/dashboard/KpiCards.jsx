import { ArrowDownIcon, ArrowUpIcon, CheckCircleIcon, PhoneIcon, PipelineIcon, UsersIcon } from '../../components/icons'
import { AnimatedNumber } from '../../components/ui/AnimatedNumber'
import { Pill } from '../../components/ui/Pill'
import { cn } from '../../lib/cn'
import { CHART } from './chartTheme'
import { Sparkline } from './charts'

const PREVIOUS_LABEL = {
  today: 'yesterday by now',
  '7d': 'the 7 days before',
  '30d': 'the 30 days before',
  '90d': 'the 90 days before',
}

/** The four headline numbers. Colours match the trend chart (new leads = slot 1, sales = slot 2). */
const TILES = [
  { key: 'received', label: 'New leads', icon: UsersIcon, color: CHART.series[0], tint: 'bg-lavender text-lavender-ink' },
  { key: 'calls', label: 'Calls made', icon: PhoneIcon, color: CHART.series[2], tint: 'bg-mint text-mint-ink' },
  { key: 'sales', label: 'Sales', icon: CheckCircleIcon, color: CHART.series[1], tint: 'bg-peach text-peach-ink' },
  { key: 'conversion', label: 'Conversion', icon: PipelineIcon, color: CHART.series[3], tint: 'bg-sky text-sky-ink' },
]

/**
 * Change against the period before. Counts: a percentage. Conversion: percentage points.
 * Returns null when there is nothing to compare with.
 */
function changeOf(key, kpi) {
  const { value, previous } = kpi
  if (value === null || previous === null || value === undefined || previous === undefined) return null
  if (key === 'conversion') {
    const points = Math.round((value - previous) * 10) / 10
    return { direction: Math.sign(points), text: `${Math.abs(points)} pts` }
  }
  if (previous === 0) return value > 0 ? { direction: 1, text: 'New' } : null
  const percent = Math.round(((value - previous) / previous) * 100)
  return { direction: Math.sign(percent), text: `${Math.abs(percent)}%` }
}

function ChangePill({ change, range }) {
  if (!change) return <span className="text-xs text-muted">Nothing to compare yet</span>
  const { direction, text } = change
  const Icon = direction > 0 ? ArrowUpIcon : ArrowDownIcon
  const words = direction === 0 ? 'no change' : `${direction > 0 ? 'up' : 'down'} ${text}`
  return (
    <span className="flex items-center gap-1.5">
      <Pill
        tone={direction > 0 ? 'mint' : direction < 0 ? 'rose' : 'neutral'}
        size="sm"
        className="flex items-center gap-0.5 px-2 py-0.5 font-bold"
      >
        {direction !== 0 && <Icon size={12} strokeWidth={2.4} />}
        <span aria-hidden="true">{direction === 0 ? '0%' : text}</span>
        <span className="sr-only">{words}</span>
      </Pill>
      <span className="text-xs text-muted">vs {PREVIOUS_LABEL[range]}</span>
    </span>
  )
}

/** Per-bucket values for a tile's sparkline (conversion per bucket, empty when nothing closed). */
function sparkData(key, series) {
  if (key !== 'conversion') return series.map((row) => ({ v: row[key] }))
  return series.map((row) => ({ v: row.sales + row.junk > 0 ? (row.sales / (row.sales + row.junk)) * 100 : null }))
}

/** New leads, calls, sales and conversion, each with its change and a small trend line. */
export function KpiCards({ data }) {
  return (
    <div className="grid gap-4 sm:grid-cols-2">
      {TILES.map((tile, index) => {
        const kpi = data.kpis[tile.key]
        const Icon = tile.icon
        const isRate = tile.key === 'conversion'
        return (
          <section
            key={tile.key}
            aria-label={tile.label}
            className="flex min-w-0 flex-col gap-3 rounded-section border border-line bg-surface px-5 pt-5 pb-3 shadow-card motion-safe:animate-card-in"
            style={{ animationDelay: `${index * 60}ms` }}
          >
            <div className="flex items-center gap-2.5">
              <span className={cn('flex size-9 flex-none items-center justify-center rounded-xl', tile.tint)}>
                <Icon size={18} />
              </span>
              <h2 className="text-[0.875rem] font-semibold text-ink-2">{tile.label}</h2>
            </div>
            <div className="flex flex-wrap items-end justify-between gap-x-3 gap-y-1.5">
              <p className="text-[1.875rem] leading-none font-bold tracking-[-0.02em]">
                {isRate && kpi.value === null ? (
                  <span className="text-muted">–</span>
                ) : (
                  <AnimatedNumber
                    value={kpi.value}
                    from={0}
                    decimals={isRate ? 1 : 0}
                    format={(n) => (isRate ? `${n.toFixed(1)}%` : n.toLocaleString('en-IN'))}
                  />
                )}
              </p>
              <ChangePill change={changeOf(tile.key, kpi)} range={data.range.key} />
            </div>
            {isRate && (
              <p className="-mt-1 text-xs text-muted">
                {kpi.closed ? `Of ${kpi.closed.toLocaleString('en-IN')} leads closed as sale or junk` : 'No leads closed in this time'}
              </p>
            )}
            <Sparkline data={sparkData(tile.key, data.series)} dataKey="v" color={tile.color} id={tile.key} />
          </section>
        )
      })}
    </div>
  )
}
