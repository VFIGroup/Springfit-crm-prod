import { Card, CardHeader } from '../../components/ui/Card'
import { cn } from '../../lib/cn'
import { funnel } from '../../mocks/dashboard'

// Earlier stages fade from the accent colour; the final (won) stage is green.
const STAGE_FILLS = ['bg-accent', 'bg-accent/78', 'bg-accent/58', 'bg-accent/40']
const WON_FILL = 'bg-src-web'

/** How far this week's leads progressed through the pipeline. */
export function FunnelCard() {
  const lastIndex = funnel.stages.length - 1

  return (
    <Card className="grow basis-95 gap-5">
      <CardHeader title="Funnel" subtitle={`How far this week’s ${funnel.total} leads got`} />
      <div className="flex flex-col gap-4">
        {funnel.stages.map((stage, index) => (
          <div key={stage.name} className="flex flex-col gap-2">
            <div className="flex justify-between text-[0.84375rem]">
              <span className="font-semibold">{stage.name}</span>
              <span className="text-muted">
                <b className="font-bold text-ink">{stage.count}</b> · {stage.percent}%
              </span>
            </div>
            <div className="h-2.5 rounded-full bg-line-soft">
              <div
                className={cn('h-2.5 rounded-full', index === lastIndex ? WON_FILL : STAGE_FILLS[index])}
                style={{ width: `${stage.percent}%` }}
              />
            </div>
          </div>
        ))}
      </div>
    </Card>
  )
}
