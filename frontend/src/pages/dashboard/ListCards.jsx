import { Link } from 'react-router'
import { CalendarIcon, ChevronRightIcon, InboxIcon, UsersIcon } from '../../components/icons'
import { Avatar } from '../../components/ui/Avatar'
import { Card, CardHeader } from '../../components/ui/Card'
import { EmptyState } from '../../components/ui/EmptyState'
import { Pill } from '../../components/ui/Pill'
import { TextLink } from '../../components/ui/TextLink'
import { cn } from '../../lib/cn'
import { formatTime } from '../../lib/format'
import { focusRing } from '../../lib/styles'
import { useNow } from '../../hooks/useNow'
import { formatAgo, formatDuration, minutesSince, toneFor } from '../leads/leadFormat'
import { CHART } from './chartTheme'

const count = (n) => n.toLocaleString('en-IN')
const leadLink = (id) => `/leads?lead=${id}`

/* ---------------- Team performance ---------------- */

/** People in the viewer's scope with the most sales, then the most leads, in the range. */
export function TeamCard({ team }) {
  const best = Math.max(...team.map((row) => row.conversion ?? 0), 1)
  return (
    <Card className="h-full gap-4 px-0 pb-3">
      <CardHeader className="px-6.5" title="Team performance" subtitle="Most sales first" />
      {team.length === 0 ? (
        <EmptyState icon={UsersIcon} title="No activity yet" description="Numbers show here once leads are assigned and worked." />
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full min-w-xl text-left text-[0.8125rem]">
            <caption className="sr-only">Team performance in this time</caption>
            <thead>
              <tr className="text-[0.6875rem] font-bold tracking-wider text-muted uppercase">
                <th scope="col" className="py-2 pr-3 pl-6.5 font-bold">Person</th>
                <th scope="col" className="px-3 py-2 text-right font-bold">Leads</th>
                <th scope="col" className="px-3 py-2 text-right font-bold">Worked</th>
                <th scope="col" className="px-3 py-2 text-right font-bold">Calls</th>
                <th scope="col" className="px-3 py-2 text-right font-bold">Sales</th>
                <th scope="col" className="py-2 pr-6.5 pl-3 font-bold">Conversion</th>
              </tr>
            </thead>
            <tbody>
              {team.map((row) => (
                <tr key={row.id} className="border-t border-line">
                  <td className="py-2.5 pr-3 pl-6.5">
                    <Link to={`/people/${row.id}`} className={cn('flex items-center gap-2.5 rounded-md font-semibold hover:text-accent-ink', focusRing)}>
                      <Avatar name={row.name} userId={row.id} tone={toneFor(row.id)} size="sm" />
                      <span className="truncate">{row.name}</span>
                    </Link>
                  </td>
                  <td className="px-3 py-2.5 text-right tabular-nums">{count(row.received)}</td>
                  <td className="px-3 py-2.5 text-right tabular-nums">{count(row.handled)}</td>
                  <td className="px-3 py-2.5 text-right tabular-nums">{count(row.calls)}</td>
                  <td className="px-3 py-2.5 text-right font-semibold tabular-nums">{count(row.sales)}</td>
                  <td className="py-2.5 pr-6.5 pl-3">
                    {row.conversion === null ? (
                      <span className="text-muted">–</span>
                    ) : (
                      <span className="flex items-center gap-2.5">
                        <span className="w-12 flex-none tabular-nums">{row.conversion}%</span>
                        <span aria-hidden="true" className="h-1.5 min-w-16 flex-1 overflow-hidden rounded-full bg-page">
                          <span
                            className="block h-full rounded-full transition-[width] duration-700 ease-out motion-reduce:transition-none"
                            style={{ width: `${(row.conversion / best) * 100}%`, background: CHART.series[1] }}
                          />
                        </span>
                      </span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Card>
  )
}

/* ---------------- Follow-ups due ---------------- */

/** "Overdue 2d" or "Today 4:30 pm". */
function DueBadge({ at, now }) {
  const overdueMinutes = minutesSince(at, now)
  const startOfToday = new Date(now)
  startOfToday.setHours(0, 0, 0, 0)
  if (new Date(at) < startOfToday) {
    return (
      <Pill tone="rose" size="sm" className="flex-none">
        Overdue {formatDuration(overdueMinutes)}
      </Pill>
    )
  }
  return (
    <Pill tone={overdueMinutes > 0 ? 'sun' : 'sky'} size="sm" className="flex-none">
      {formatTime(at)}
    </Pill>
  )
}

/** Call-backs that are due today or overdue, oldest first. Opening one opens the lead to call. */
export function FollowUpsCard({ followUps, lookups, showOwner }) {
  const { overdue, dueToday, leads } = followUps
  const now = useNow()
  return (
    <Card className="h-full gap-3">
      <CardHeader
        title="Follow-ups due"
        subtitle={
          overdue + dueToday === 0
            ? 'Nothing due today'
            : `${count(dueToday)} today${overdue ? ` · ${count(overdue)} overdue` : ''}`
        }
        action={<TextLink to="/leads?view=followups" className="text-[0.8125rem]">View all</TextLink>}
      />
      {leads.length === 0 ? (
        <EmptyState icon={CalendarIcon} title="All caught up" description="No call-backs are due today." className="py-8" />
      ) : (
        <ul className="-mx-2 flex flex-col">
          {leads.map((lead) => (
            <li key={lead.id}>
              <Link
                to={leadLink(lead.id)}
                className={cn('group flex items-center gap-3 rounded-xl px-2 py-2.5 transition-colors hover:bg-page', focusRing)}
              >
                <Avatar name={lead.name} tone={toneFor(lead.id)} size="sm" />
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className="truncate text-[0.875rem] font-semibold">{lead.name}</span>
                  <span className="truncate text-xs text-muted">
                    {lookups.brand(lead.brand)}
                    {showOwner && lead.owner ? ` · ${lead.owner.name}` : ''}
                  </span>
                </span>
                <DueBadge at={lead.nextFollowUpAt} now={now} />
                <ChevronRightIcon size={16} className="flex-none text-muted transition-transform group-hover:translate-x-0.5" />
              </Link>
            </li>
          ))}
        </ul>
      )}
    </Card>
  )
}

/* ---------------- Recent leads ---------------- */

/** The newest leads in scope. Opening one opens it on the Leads page. */
export function RecentLeadsCard({ leads, lookups }) {
  return (
    <Card className="h-full gap-3 px-0 pb-3">
      <CardHeader
        className="px-6.5"
        title="Recent leads"
        subtitle="Newest first"
        action={<TextLink to="/leads" className="text-[0.8125rem]">Open Leads</TextLink>}
      />
      {leads.length === 0 ? (
        <EmptyState icon={InboxIcon} title="No leads yet" description="New enquiries show here as they arrive." className="py-8" />
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full min-w-xl text-left text-[0.8125rem]">
            <caption className="sr-only">Newest leads</caption>
            <thead>
              <tr className="text-[0.6875rem] font-bold tracking-wider text-muted uppercase">
                <th scope="col" className="py-2 pr-3 pl-6.5 font-bold">Lead</th>
                <th scope="col" className="px-3 py-2 font-bold">Source</th>
                <th scope="col" className="px-3 py-2 font-bold">Status</th>
                <th scope="col" className="px-3 py-2 font-bold">Owner</th>
                <th scope="col" className="py-2 pr-6.5 pl-3 text-right font-bold">Received</th>
              </tr>
            </thead>
            <tbody>
              {leads.map((lead) => {
                const source = lookups.source(lead.source)
                const status = lookups.status(lead.status)
                return (
                  <tr key={lead.id} className="border-t border-line">
                    <td className="py-2.5 pr-3 pl-6.5">
                      <Link to={leadLink(lead.id)} className={cn('flex flex-col rounded-md hover:text-accent-ink', focusRing)}>
                        <span className="truncate font-semibold">{lead.name}</span>
                        <span className="truncate text-xs text-muted">
                          {lookups.brand(lead.brand)}
                          {lead.city ? ` · ${lead.city}` : ''}
                        </span>
                      </Link>
                    </td>
                    <td className="px-3 py-2.5">
                      <Pill tone={source.tone} size="sm">{source.label}</Pill>
                    </td>
                    <td className="px-3 py-2.5">
                      <Pill tone={status.tone} size="sm">{status.label}</Pill>
                    </td>
                    <td className="px-3 py-2.5 text-ink-2">{lead.owner?.name ?? <span className="text-muted">Unassigned</span>}</td>
                    <td className="py-2.5 pr-6.5 pl-3 text-right whitespace-nowrap text-muted">{formatAgo(lead.receivedAt)}</td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      )}
    </Card>
  )
}
