import { CheckCircleIcon, ClockIcon, PhoneIcon, UsersIcon } from '../../components/icons'
import { Pill } from '../../components/ui/Pill'
import { CHANGE_TONE, TONE_CLASSES } from '../../constants/tones'
import { cn } from '../../lib/cn'
import { kpiTrends, kpisByRange } from '../../mocks/dashboard'

// `bars`: [latest bar, earlier bars] for the mini chart.
const KPI_CARDS = [
  {
    key: 'newLeads',
    label: 'New leads',
    icon: UsersIcon,
    tone: 'lavender',
    bars: ['bg-focus', 'bg-focus/30'],
  },
  {
    key: 'contacted',
    label: 'Contacted',
    icon: PhoneIcon,
    iconSize: 18,
    tone: 'sky',
    bars: ['bg-sky-ink/60', 'bg-sky-ink/20'],
  },
  {
    key: 'converted',
    label: 'Converted',
    icon: CheckCircleIcon,
    tone: 'mint',
    bars: ['bg-src-web', 'bg-src-web/30'],
  },
  {
    key: 'firstResponse',
    label: 'First response',
    icon: ClockIcon,
    tone: 'peach',
    bars: ['bg-src-google', 'bg-src-google/40'],
  },
]

const BAR_MIN_HEIGHT = 6
const BAR_RANGE = 24

function TrendBars({ values, bars: [latestClass, earlierClass] }) {
  const max = Math.max(...values)
  return (
    <div aria-hidden="true" className="flex h-8 items-end gap-0.75">
      {values.map((value, index) => (
        <span
          key={index}
          className={cn('block w-1.5 rounded-[3px]', index === values.length - 1 ? latestClass : earlierClass)}
          style={{ height: Math.round((value / max) * BAR_RANGE) + BAR_MIN_HEIGHT }}
        />
      ))}
    </div>
  )
}

function KpiCard({ card, kpi, trend }) {
  const Icon = card.icon
  return (
    <div className="flex grow basis-55 flex-col gap-4.5 rounded-card border border-line bg-surface p-5 shadow-card">
      <div className="flex items-center justify-between gap-2.5">
        <div className="flex items-center gap-2.5">
          <span className={cn('flex size-9.5 items-center justify-center rounded-xl', TONE_CLASSES[card.tone])}>
            <Icon size={card.iconSize ?? 19} />
          </span>
          <span className="text-[0.84375rem] font-semibold text-ink-3">{card.label}</span>
        </div>
        <Pill tone={CHANGE_TONE[kpi.changeTone]} className="px-2.25 py-0.75 font-bold">
          {kpi.change}
        </Pill>
      </div>

      <div className="flex items-end justify-between gap-3">
        <div className="flex flex-col gap-1.5">
          <span className="text-[2rem] leading-none font-bold tracking-[-0.03em] tabular-nums">{kpi.value}</span>
          <span className="text-[0.78125rem] text-muted">{kpi.caption}</span>
        </div>
        <TrendBars values={trend} bars={card.bars} />
      </div>
    </div>
  )
}

/** The four headline numbers. They change with the selected date range. */
export function KpiCards({ range }) {
  const kpis = kpisByRange[range]
  return (
    <div className="flex flex-wrap gap-4">
      {KPI_CARDS.map((card) => (
        <KpiCard key={card.key} card={card} kpi={kpis[card.key]} trend={kpiTrends[card.key]} />
      ))}
    </div>
  )
}
