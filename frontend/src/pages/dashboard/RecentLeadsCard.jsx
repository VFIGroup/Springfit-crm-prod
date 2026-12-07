import { Avatar } from '../../components/ui/Avatar'
import { Button } from '../../components/ui/Button'
import { Card, CardHeader } from '../../components/ui/Card'
import { Pill } from '../../components/ui/Pill'
import { TextLink } from '../../components/ui/TextLink'
import { AVATAR_TONES, SOURCE_TONE, STATUS_TONE } from '../../constants/tones'
import { cn } from '../../lib/cn'
import { recentLeads } from '../../mocks/dashboard'

const COLUMNS = ['Lead', 'Source', 'Brand', 'City', 'Interest', 'Status', 'Owner', 'Received']
const ROW_GRID =
  'grid grid-cols-[1.7fr_0.9fr_1.2fr_0.9fr_1.4fr_1.1fr_0.9fr_0.8fr] items-center gap-3 px-3.5'

function CardTitle() {
  return (
    <div className="flex items-center gap-2.5">
      <h2 className="text-[1.0625rem] font-bold">Recent leads</h2>
      <Pill tone="mint" className="gap-1.5 py-0.75">
        <span className="size-1.75 rounded-full bg-src-web" />
        Live
      </Pill>
    </div>
  )
}

/** Latest leads. The table scrolls sideways on narrow screens. */
export function RecentLeadsCard() {
  return (
    <Card className="gap-4 px-0 pt-6 pb-2">
      <CardHeader
        className="items-center px-6.5"
        title={<CardTitle />}
        subtitle="Arriving from Meta, Google and website forms"
        action={
          <TextLink to="/leads" className="text-[0.8125rem]">
            View all leads
          </TextLink>
        }
      />

      <div className="overflow-x-auto px-3">
        <div role="table" aria-label="Recent leads" className="min-w-240">
          <div
            role="row"
            className={cn(
              ROW_GRID,
              'rounded-xl bg-page py-2.75 text-[0.71875rem] font-bold tracking-[0.08em] text-muted uppercase',
            )}
          >
            {COLUMNS.map((column) => (
              <span key={column} role="columnheader">
                {column}
              </span>
            ))}
          </div>

          {recentLeads.map((lead, index) => (
            <div
              key={lead.id}
              role="row"
              className={cn(
                ROW_GRID,
                'rounded-xl border-b border-line-soft py-2.5 text-[0.84375rem] transition-colors hover:bg-page/60',
              )}
            >
              <div role="cell" className="flex min-w-0 items-center gap-2.5">
                <Avatar name={lead.name} tone={AVATAR_TONES[index % AVATAR_TONES.length]} />
                <div className="flex min-w-0 flex-col gap-0.5">
                  <span className="font-semibold">{lead.name}</span>
                  <span className="text-xs text-muted">{lead.phone}</span>
                </div>
              </div>
              <div role="cell">
                <Pill tone={SOURCE_TONE[lead.source]}>{lead.source}</Pill>
              </div>
              <div role="cell">{lead.brand}</div>
              <div role="cell">{lead.city}</div>
              <div role="cell" className="text-ink-2">
                {lead.interest}
              </div>
              <div role="cell">
                <Pill tone={STATUS_TONE[lead.status]}>{lead.status}</Pill>
              </div>
              <div role="cell">
                {lead.owner ?? (
                  <Button variant="soft" aria-label={`Assign ${lead.name}`} className="rounded-xl px-4 text-[0.8125rem]">
                    Assign
                  </Button>
                )}
              </div>
              <div role="cell" className="text-muted">
                {lead.received}
              </div>
            </div>
          ))}
        </div>
      </div>
    </Card>
  )
}
