import { useState } from 'react'
import { Link, useSearchParams } from 'react-router'
import { usePlanOverview, usePlans } from '../../api/visits'
import { useAuth } from '../../auth/useAuth'
import { PageHeader } from '../../components/PageHeader'
import { SearchField } from '../../components/SearchField'
import { AlertIcon, ChevronRightIcon, PencilIcon, PlusIcon, RouteIcon, UsersIcon } from '../../components/icons'
import { Avatar } from '../../components/ui/Avatar'
import { Button } from '../../components/ui/Button'
import { EmptyState } from '../../components/ui/EmptyState'
import { Skeleton } from '../../components/ui/Skeleton'
import { P } from '../../constants/permissions'
import { cn } from '../../lib/cn'
import { formatRelativeTime } from '../../lib/format'
import { focusRing } from '../../lib/styles'
import { PlanStatusPill, WeekStrip } from './planBits'
import { useStartPlan } from './planFormat'

const panel = 'rounded-2xl border border-line bg-surface shadow-card'

/** Beat plans: your own weekly route, and (managers) plans waiting for approval and the team's plans. */
export function BeatPlansPage() {
  const { can, canAny, user } = useAuth()
  const manager = can(P.VISIT_MANAGE)
  // Team lists only make sense for people who see more than their own work.
  const viewer = canAny([P.VISIT_VIEW, P.VISIT_MANAGE]) && (manager || (user?.role?.scope ?? 'own') !== 'own')
  // Super Admin has every permission but doesn't visit shops.
  const field = can(P.VISIT_FIELD) && !user?.role?.isSystem
  const [params, setParams] = useSearchParams()
  const approvals = usePlans({ box: 'approvals' })
  const waiting = manager ? (approvals.data ?? []) : []
  const tab = viewer ? (params.get('tab') ?? (waiting.length ? 'approvals' : 'team')) : null

  return (
    <div className="flex flex-col gap-6">
      <PageHeader title="Beat plans" eyebrow="Which shops on which day of the week" />

      {field && <MyPlan />}

      {viewer && (
        <section className="flex flex-col gap-4">
          <div className="flex w-fit rounded-control border border-line bg-surface p-1 shadow-xs" role="tablist">
            {[
              manager && { key: 'approvals', label: 'Waiting for approval', count: waiting.length },
              { key: 'team', label: 'Team plans' },
            ]
              .filter(Boolean)
              .map((item) => (
                <button
                  key={item.key}
                  type="button"
                  role="tab"
                  aria-selected={tab === item.key}
                  onClick={() => setParams({ tab: item.key }, { replace: true })}
                  className={cn(
                    'flex h-9 cursor-pointer items-center gap-2 rounded-[0.65rem] px-3.5 text-sm font-semibold transition-colors',
                    tab === item.key ? 'bg-accent text-white' : 'text-ink-3 hover:text-ink',
                    focusRing,
                  )}
                >
                  {item.label}
                  {item.count > 0 && (
                    <span className={cn('rounded-full px-1.5 text-[0.75rem] tabular-nums', tab === item.key ? 'bg-surface/25' : 'bg-sun-solid text-white')}>
                      {item.count}
                    </span>
                  )}
                </button>
              ))}
          </div>
          {tab === 'approvals' && manager ? <ApprovalList query={approvals} /> : <TeamPlans />}
        </section>
      )}
    </div>
  )
}

/** The signed-in executive's active plan and the version in the works, if any. */
function MyPlan() {
  const { user } = useAuth()
  const plans = usePlans({ assignedTo: user.id })
  const { start, busy } = useStartPlan()
  const list = plans.data ?? []
  const active = list.find((plan) => plan.status === 'active')
  const open = list.find((plan) => ['draft', 'pending', 'rejected'].includes(plan.status))

  if (plans.isError) return <EmptyState icon={AlertIcon} tone="rose" title="Can’t load your plan" description={plans.error.message} className={panel} />
  if (!plans.data) return <Skeleton className="h-44 rounded-2xl" />

  return (
    <section className={cn(panel, 'flex flex-col gap-4 p-5 sm:p-6')}>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex flex-col gap-1">
          <h2 className="text-lg font-bold">My weekly plan</h2>
          <p className="text-[0.875rem] text-muted">
            {active ? `Version ${active.version} · ${active.shopCount} shop${active.shopCount === 1 ? '' : 's'} a week · approved ${formatRelativeTime(active.activatedAt)}` : 'You don’t have an approved plan yet.'}
          </p>
        </div>
        {!open && (
          <Button onClick={() => start()} loading={busy}>
            {active ? <PencilIcon size={16} /> : <PlusIcon size={18} />} {active ? 'Change my plan' : 'Make my plan'}
          </Button>
        )}
      </div>
      {active && (
        <Link to={`/beat-plans/${active.id}`} className={cn('flex items-center justify-between gap-4 rounded-xl bg-page px-4 py-3 hover:bg-accent-tint', focusRing)}>
          <WeekStrip perDay={active.perDay} />
          <span className="flex items-center gap-1 text-[0.8125rem] font-semibold text-accent-ink">
            See shops <ChevronRightIcon size={16} />
          </span>
        </Link>
      )}
      {open && (
        <Link to={`/beat-plans/${open.id}`} className={cn('flex flex-wrap items-center gap-3 rounded-xl border border-dashed border-line px-4 py-3 hover:bg-page', focusRing)}>
          <PlanStatusPill status={open.status} />
          <span className="flex-1 text-[0.875rem]">
            {open.status === 'pending'
              ? `Version ${open.version} sent ${formatRelativeTime(open.submittedAt)}. Your manager will review it.`
              : open.status === 'rejected'
                ? `Sent back${open.reviewComment ? `: “${open.reviewComment}”` : ''}. Make the changes and send it again.`
                : `Version ${open.version} is a draft. Send it for approval when it’s ready.`}
          </span>
          <ChevronRightIcon size={16} className="text-muted" />
        </Link>
      )}
    </section>
  )
}

function ApprovalList({ query }) {
  if (query.isError) return <EmptyState icon={AlertIcon} tone="rose" title="Can’t load plans" description={query.error.message} className={panel} />
  if (!query.data) return <Skeleton className="h-40 rounded-2xl" />
  if (query.data.length === 0) {
    return <EmptyState icon={RouteIcon} title="Nothing to approve" description="When someone sends a plan for approval, it shows up here." className={panel} />
  }
  return (
    <ul className="grid gap-3 md:grid-cols-2">
      {query.data.map((plan) => (
        <li key={plan.id}>
          <Link to={`/beat-plans/${plan.id}`} className={cn(panel, 'flex flex-col gap-3 p-4 transition-shadow hover:shadow-accent', focusRing)}>
            <div className="flex items-center gap-3">
              <Avatar name={plan.assignedTo?.name} userId={plan.assignedTo?.id} size="sm" />
              <div className="flex min-w-0 flex-1 flex-col">
                <span className="truncate font-semibold">{plan.assignedTo?.name}</span>
                <span className="text-[0.75rem] text-muted">
                  Version {plan.version} · sent {formatRelativeTime(plan.submittedAt)}
                  {plan.submittedBy && plan.submittedBy.id !== plan.assignedTo?.id ? ` by ${plan.submittedBy.name}` : ''}
                </span>
              </div>
              <span className="text-[0.8125rem] font-semibold text-accent-ink">Review</span>
            </div>
            <div className="flex items-end justify-between gap-3">
              <WeekStrip perDay={plan.perDay} />
              <span className="text-[0.8125rem] text-muted">{plan.shopCount} shops</span>
            </div>
            {plan.note && <p className="rounded-lg bg-page px-3 py-2 text-[0.8125rem] text-ink-2">{plan.note}</p>}
          </Link>
        </li>
      ))}
    </ul>
  )
}

/** Every field executive in scope: their active plan, and any version in the works. */
function TeamPlans() {
  const { can } = useAuth()
  const overview = usePlanOverview()
  const { start, busy, for: startingFor } = useStartPlan()
  const manager = can(P.VISIT_MANAGE)
  const [query, setQuery] = useState('')

  if (overview.isError) return <EmptyState icon={AlertIcon} tone="rose" title="Can’t load plans" description={overview.error.message} className={panel} />
  if (!overview.data) return <Skeleton className="h-64 rounded-2xl" />
  if (overview.data.length === 0) {
    return (
      <EmptyState
        icon={UsersIcon}
        title="No field executives yet"
        description="Give people the Field Sales Executive role (Roles and users) and they’ll show up here."
        className={panel}
      />
    )
  }
  const needle = query.trim().toLowerCase()
  const rows = overview.data.filter(
    ({ person }) => !needle || person.name.toLowerCase().includes(needle) || (person.team?.name ?? '').toLowerCase().includes(needle),
  )
  return (
    <div className={cn(panel, 'overflow-hidden')}>
      {overview.data.length > 8 && (
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-line px-5 py-3">
          <SearchField
            label="Find an executive"
            placeholder="Find an executive or team"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            className="h-10 basis-72 gap-2 px-3.5 [&_input]:text-[0.8125rem]"
          />
          <span className="text-[0.8125rem] text-muted">
            {needle ? `${rows.length} of ${overview.data.length}` : overview.data.length} executives
          </span>
        </div>
      )}
      <div className="overflow-x-auto">
        <table className="w-full min-w-[42rem] text-left text-sm">
          <thead className="border-b border-line bg-page/60 text-[0.75rem] text-muted">
            <tr>
              <th className="px-5 py-3 font-semibold">Executive</th>
              <th className="px-3 py-3 font-semibold">Active plan</th>
              <th className="px-3 py-3 font-semibold">In the works</th>
              <th className="px-5 py-3" />
            </tr>
          </thead>
          <tbody>
            {rows.length === 0 && (
              <tr>
                <td colSpan={4} className="px-5 py-8 text-center text-[0.8125rem] text-muted">Nobody matches “{query.trim()}”.</td>
              </tr>
            )}
            {rows.map(({ person, active, open }) => (
              <tr key={person.id} className="border-b border-line last:border-0">
                <td className="px-5 py-3">
                  <span className="flex items-center gap-3">
                    <Avatar name={person.name} userId={person.id} size="sm" />
                    <span className="flex min-w-0 flex-col">
                      <span className="truncate font-semibold">{person.name}</span>
                      <span className="text-[0.75rem] text-muted">{person.team?.name ?? person.title ?? ''}</span>
                    </span>
                  </span>
                </td>
                <td className="px-3 py-3">
                  {active ? (
                    <Link to={`/beat-plans/${active.id}`} className={cn('flex w-fit items-end gap-3 rounded-lg p-1 hover:bg-page', focusRing)}>
                      <WeekStrip perDay={active.perDay} />
                      <span className="text-[0.75rem] text-muted">
                        v{active.version}
                        <br />
                        {active.shopCount} shops
                      </span>
                    </Link>
                  ) : (
                    <span className="text-[0.8125rem] text-muted">No plan</span>
                  )}
                </td>
                <td className="px-3 py-3">
                  {open ? (
                    <Link to={`/beat-plans/${open.id}`} className={cn('flex w-fit flex-col gap-1 rounded-lg p-1 hover:bg-page', focusRing)}>
                      <PlanStatusPill status={open.status} />
                      <span className="text-[0.75rem] text-muted">Updated {formatRelativeTime(open.updatedAt)}</span>
                    </Link>
                  ) : (
                    <span className="text-[0.8125rem] text-muted">—</span>
                  )}
                </td>
                <td className="px-5 py-3 text-right">
                  {manager && !open && (
                    <Button variant="secondary" size="sm" onClick={() => start(person.id)} loading={busy && startingFor === person.id}>
                      {active ? 'Change plan' : 'Make plan'}
                    </Button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  )
}
