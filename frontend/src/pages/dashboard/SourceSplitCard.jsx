import { Card, CardHeader, Eyebrow } from '../../components/ui/Card'
import { SOURCE_COLOR } from '../../constants/tones'
import { cn } from '../../lib/cn'
import { brandSplit, sourceSplit } from '../../mocks/dashboard'

/** Share of leads per source, plus a per-brand breakdown. */
export function SourceSplitCard() {
  return (
    <Card className="grow basis-75 gap-4.5">
      <CardHeader title="Source split" subtitle="Share of leads, last 7 days" />

      {/* Segments grow in proportion to their share, so the gaps never push the bar past 100%. */}
      <div aria-hidden="true" className="flex h-3.5 gap-1">
        {sourceSplit.map((source) => (
          <span
            key={source.name}
            className={cn('block min-w-0 basis-0 rounded-full', SOURCE_COLOR[source.name])}
            style={{ flexGrow: source.percent }}
          />
        ))}
      </div>

      <div className="flex flex-col gap-3.5">
        {sourceSplit.map((source) => (
          <div key={source.name} className="flex items-center gap-3">
            <span className={cn('size-2.5 flex-none rounded-full', SOURCE_COLOR[source.name])} />
            <div className="flex min-w-0 flex-1 flex-col gap-0.5">
              <span className="text-sm font-semibold">{source.name}</span>
              <span className="text-xs text-muted">{source.via}</span>
            </div>
            <div className="flex flex-col items-end gap-0.5">
              <span className="text-sm font-bold">{source.count}</span>
              <span className="text-xs text-muted">{source.percent}%</span>
            </div>
          </div>
        ))}
      </div>

      <div className="flex flex-col gap-3 rounded-[18px] bg-page p-4">
        <Eyebrow>By brand</Eyebrow>
        {brandSplit.map((brand) => (
          <div key={brand.name} className="flex items-center gap-3 text-[0.8125rem]">
            <span className="w-32 flex-none font-semibold">{brand.name}</span>
            <div className="h-1.5 flex-1 rounded-full bg-field-line">
              <div className="h-1.5 rounded-full bg-focus/75" style={{ width: `${brand.percent}%` }} />
            </div>
            <span className="w-8.5 flex-none text-right font-semibold text-ink-2">{brand.count}</span>
          </div>
        ))}
      </div>
    </Card>
  )
}
