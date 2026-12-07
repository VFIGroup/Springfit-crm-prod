import { Card, CardHeader } from '../../components/ui/Card'
import { SOURCE_COLOR } from '../../constants/tones'
import { cn } from '../../lib/cn'
import { leadsBySource } from '../../mocks/dashboard'

const SOURCES = ['Meta', 'Google', 'Website']
// Stacked top to bottom: Website on top, Meta at the base.
const STACK_ORDER = ['Website', 'Google', 'Meta']
// Plot is 200px tall; 194px is for bars, 6px for the two gaps between segments.
const BAR_SPACE = 194
const GRID_LINES = [0, 67, 133, 199]

function SourceLegend() {
  return (
    <div className="flex flex-wrap gap-2">
      {SOURCES.map((source) => (
        <span
          key={source}
          className="flex items-center gap-2 rounded-full bg-page px-3 py-1.5 text-[0.8125rem] font-medium text-ink-2"
        >
          <span className={cn('size-2.25 rounded-full', SOURCE_COLOR[source])} />
          {source}
        </span>
      ))}
    </div>
  )
}

/** Stacked daily bars per source for the last 7 days. */
export function LeadsBySourceCard() {
  const { total, axisMax, days, highlights } = leadsBySource
  const pxPerLead = BAR_SPACE / axisMax
  const axisLabels = [axisMax, (axisMax * 2) / 3, axisMax / 3, 0]

  return (
    <Card className="grow-2 basis-130 gap-5.5">
      <CardHeader title="Leads by source" subtitle={`Last 7 days · ${total} leads`} action={<SourceLegend />} />

      <div
        role="img"
        aria-label="Stacked bars of daily leads from Meta, Google and website forms over the last 7 days"
        className="flex gap-3"
      >
        <div
          aria-hidden="true"
          className="-mt-1.75 flex h-53.5 w-6.5 flex-col justify-between text-right text-[0.6875rem] text-muted"
        >
          {axisLabels.map((label) => (
            <span key={label}>{label}</span>
          ))}
        </div>

        <div className="flex min-w-0 flex-1 flex-col gap-2.5">
          <div className="relative h-50">
            {GRID_LINES.map((top) => (
              <div key={top} className="absolute inset-x-0 border-t border-line-soft" style={{ top }} />
            ))}
            <div className="absolute inset-0 flex items-end justify-around">
              {days.map((day) => (
                <div key={day.day} className="flex flex-col items-center gap-1.5">
                  <span className="text-[0.6875rem] font-semibold text-ink-2">
                    {SOURCES.reduce((sum, source) => sum + day[source], 0)}
                  </span>
                  <div className="flex w-8 flex-col gap-0.75">
                    {STACK_ORDER.map((source) => (
                      <span
                        key={source}
                        className={cn('block rounded-[7px]', SOURCE_COLOR[source])}
                        style={{ height: Math.round(day[source] * pxPerLead) }}
                      />
                    ))}
                  </div>
                </div>
              ))}
            </div>
          </div>
          <div aria-hidden="true" className="flex justify-around text-xs text-muted">
            {days.map((day) => (
              <span key={day.day} className="w-8 text-center">
                {day.day}
              </span>
            ))}
          </div>
        </div>
      </div>

      <div className="flex flex-wrap gap-3">
        {highlights.map((item) => (
          <div key={item.label} className="flex grow basis-35 flex-col gap-0.75 rounded-2xl bg-page px-4 py-3">
            <span className="text-xs text-muted">{item.label}</span>
            <span className="text-base font-bold">{item.value}</span>
          </div>
        ))}
      </div>
    </Card>
  )
}
