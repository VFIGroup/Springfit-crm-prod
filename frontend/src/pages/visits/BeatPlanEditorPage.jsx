import { useMemo, useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router'
import { useDiscardPlan, usePlan, usePlanAction, useUpdatePlan } from '../../api/visits'
import { useConfirm } from '../../components/confirm/useConfirm'
import {
  AlertIcon,
  ArrowDownIcon,
  ArrowUpIcon,
  CheckIcon,
  ChevronLeftIcon,
  CloseIcon,
  GripIcon,
  PencilIcon,
  PlusIcon,
  RouteIcon,
  StoreIcon,
  TrashIcon,
} from '../../components/icons'
import { useToast } from '../../components/toast/useToast'
import { Alert } from '../../components/ui/Alert'
import { Button } from '../../components/ui/Button'
import { EmptyState } from '../../components/ui/EmptyState'
import { Pill } from '../../components/ui/Pill'
import { Skeleton } from '../../components/ui/Skeleton'
import { Textarea } from '../../components/ui/Textarea'
import { cn } from '../../lib/cn'
import { formatRelativeTime } from '../../lib/format'
import { focusRing } from '../../lib/styles'
import { MapView } from './MapView'
import { PickShopsDialog } from './PickShopsDialog'
import { PlanStatusPill } from './planBits'
import { WEEK, useStartPlan } from './planFormat'
import { ReasonDialog } from './ReasonDialog'
import { distanceM, hasLocation, placeLine, useVisitLookups } from './visitFormat'

const panel = 'rounded-2xl border border-line bg-surface shadow-card'

const emptyWeek = () => Object.fromEntries(WEEK.map((day) => [day.key, []]))

/** Orders a day's shops nearest-next, starting from the first one. Shops without a location go last. */
function bestOrder(stops) {
  const located = stops.filter(hasLocation)
  const rest = stops.filter((stop) => !hasLocation(stop))
  if (located.length < 3) return stops
  const ordered = [located.shift()]
  while (located.length) {
    const last = ordered.at(-1)
    let best = 0
    for (let index = 1; index < located.length; index += 1) {
      if (distanceM(last, located[index]) < distanceM(last, located[best])) best = index
    }
    ordered.push(...located.splice(best, 1))
  }
  return [...ordered, ...rest]
}

function routeKm(stops) {
  const located = stops.filter(hasLocation)
  let metres = 0
  for (let index = 1; index < located.length; index += 1) metres += distanceM(located[index - 1], located[index])
  return metres / 1000
}

/** The plan editor: shops per day of the week, their order and route, and the approval steps. */
export function BeatPlanEditorPage() {
  const { planId } = useParams()
  const plan = usePlan(planId)
  if (plan.isError) {
    return (
      <div className="flex flex-col gap-4">
        <BackLink />
        <EmptyState icon={AlertIcon} tone="rose" title="Can’t open this plan" description={plan.error.message} className={panel} />
      </div>
    )
  }
  if (!plan.data) {
    return (
      <div className="flex flex-col gap-4">
        <BackLink />
        <Skeleton className="h-24 rounded-2xl" />
        <Skeleton className="h-[28rem] rounded-2xl" />
      </div>
    )
  }
  // Remount the editor when the server copy changes, so local edits start from it.
  return <PlanEditor key={`${plan.data.id}:${plan.data.updatedAt}`} plan={plan.data} />
}

function BackLink() {
  return (
    <Link to="/beat-plans" className={cn('flex w-fit items-center gap-1 text-[0.8125rem] font-semibold text-muted hover:text-ink', focusRing)}>
      <ChevronLeftIcon size={16} /> Beat plans
    </Link>
  )
}

function PlanEditor({ plan }) {
  const { config } = useVisitLookups()
  const navigate = useNavigate()
  const toast = useToast()
  const confirm = useConfirm()
  const update = useUpdatePlan()
  const action = usePlanAction()
  const discard = useDiscardPlan()
  const { start: startRevision, busy: starting } = useStartPlan()
  const editable = plan.actions.edit
  const maxPerDay = config?.maxStopsPerDay ?? 40

  const [days, setDays] = useState(() => ({ ...emptyWeek(), ...plan.days }))
  const [note, setNote] = useState(plan.note)
  const [dirty, setDirty] = useState(false)
  const [showSunday, setShowSunday] = useState(plan.days.sun?.length > 0)
  const [selected, setSelected] = useState(() => WEEK.find((day) => plan.days[day.key]?.length)?.key ?? 'mon')
  const [picking, setPicking] = useState(false)
  const [reason, setReason] = useState(null) // 'approve' | 'reject'
  const [dragging, setDragging] = useState(null) // { day, index }
  const [focusStop, setFocusStop] = useState(null)

  const week = showSunday ? WEEK : WEEK.slice(0, 6)
  const stops = useMemo(() => days[selected] ?? [], [days, selected])

  // Compare with the active version this one replaces.
  const diff = useMemo(() => {
    if (!plan.previous || plan.status === 'active') return null
    const result = {}
    for (const day of WEEK) {
      const before = new Set((plan.previous.days[day.key] ?? []).map((stop) => stop.id))
      const after = new Set((days[day.key] ?? []).map((stop) => stop.id))
      result[day.key] = {
        added: new Set([...after].filter((id) => !before.has(id))),
        removed: (plan.previous.days[day.key] ?? []).filter((stop) => !after.has(stop.id)),
      }
    }
    return result
  }, [plan, days])
  const changes = diff ? Object.values(diff).reduce((sum, day) => sum + day.added.size + day.removed.length, 0) : 0

  const change = (updater) => {
    setDays((current) => updater(current))
    setDirty(true)
  }
  const move = (from, to) =>
    change((current) => {
      const list = [...current[selected]]
      const [item] = list.splice(from, 1)
      list.splice(to, 0, item)
      return { ...current, [selected]: list }
    })
  const remove = (index) => change((current) => ({ ...current, [selected]: current[selected].filter((_, at) => at !== index) }))
  const moveToDay = (from, dayKey) => {
    if (!from || from.day === dayKey) return
    const stop = days[from.day][from.index]
    if (days[dayKey].some((item) => item.id === stop.id)) {
      toast.info('Already on that day', stop.name)
      return
    }
    change((current) => ({
      ...current,
      [from.day]: current[from.day].filter((_, at) => at !== from.index),
      [dayKey]: [...current[dayKey], stop],
    }))
  }
  const addShops = (shops) => {
    const have = new Set(days[selected].map((stop) => stop.id))
    const fresh = shops.filter((shop) => !have.has(shop.id))
    if (days[selected].length + fresh.length > maxPerDay) {
      toast.error('Too many shops', `Up to ${maxPerDay} shops a day.`)
      return
    }
    change((current) => ({ ...current, [selected]: [...current[selected], ...fresh] }))
  }

  const body = () => ({
    stops: WEEK.flatMap((day) => (days[day.key] ?? []).map((stop) => ({ day: day.key, dealerId: stop.id }))),
    note,
  })
  const save = async ({ quiet = false } = {}) => {
    if (!dirty) return
    await update.mutateAsync({ id: plan.id, ...body() })
    if (!quiet) toast.success('Plan saved')
  }
  const run = async (name, extra) => {
    try {
      if (editable && dirty) await update.mutateAsync({ id: plan.id, ...body() })
      await action.mutateAsync({ id: plan.id, action: name, body: extra })
      const messages = {
        submit: ['Sent for approval', 'Your manager is notified.'],
        withdraw: ['Taken back', 'You can change it and send it again.'],
        approve: ['Plan approved', 'Visits for the coming days are on their calendar.'],
        reject: ['Sent back', `${plan.assignedTo?.name ?? 'They'} can see your comment.`],
      }
      toast.success(...messages[name])
      if (name === 'approve' || name === 'reject') navigate('/beat-plans')
    } catch (error) {
      toast.error('That didn’t work', error.message)
      throw error
    }
  }
  const remove_ = async () => {
    const done = await confirm({
      title: 'Delete this draft?',
      body: plan.previous ? 'The current approved plan stays as it is.' : 'The shops you added here are not saved anywhere else.',
      confirmLabel: 'Delete draft',
      tone: 'danger',
      action: () => discard.mutateAsync(plan.id),
    })
    if (done) {
      toast.success('Draft deleted')
      navigate('/beat-plans')
    }
  }

  const markers = useMemo(
    () =>
      stops
        .map((stop, index) => ({ stop, index }))
        .filter(({ stop }) => hasLocation(stop))
        .map(({ stop, index }) => ({
          id: stop.id,
          kind: 'stop',
          lat: stop.lat,
          lng: stop.lng,
          label: String(index + 1),
          tone: diff?.[selected]?.added.has(stop.id) ? 'lavender' : 'planned',
          selected: focusStop === stop.id,
          title: stop.name,
          onClick: () => setFocusStop(stop.id),
        })),
    [stops, diff, selected, focusStop],
  )
  const lines = useMemo(() => {
    const points = stops.filter(hasLocation).map((stop) => [stop.lat, stop.lng])
    return points.length > 1 ? [{ id: 'route', points, tone: 'accent', dashed: true }] : []
  }, [stops])
  const busy = update.isPending || action.isPending || discard.isPending
  const km = routeKm(stops)
  const noLocation = stops.filter((stop) => !hasLocation(stop)).length
  const total = WEEK.reduce((sum, day) => sum + (days[day.key]?.length ?? 0), 0)

  return (
    <div className="flex flex-col gap-5 pb-24">
      <BackLink />
      <header className="flex flex-wrap items-start justify-between gap-4">
        <div className="flex flex-col gap-1.5">
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="text-2xl font-bold tracking-tight">{plan.assignedTo?.name ?? 'Beat plan'}</h1>
            <PlanStatusPill status={plan.status} />
            <Pill tone="plain" size="sm" className="border border-line">
              Version {plan.version}
            </Pill>
          </div>
          <p className="text-[0.875rem] text-muted">
            {plan.shopCount} shop{plan.shopCount === 1 ? '' : 's'} a week
            {plan.status === 'active' && plan.activatedAt ? ` · approved ${formatRelativeTime(plan.activatedAt)}${plan.reviewedBy ? ` by ${plan.reviewedBy.name}` : ''}` : ''}
            {plan.status === 'pending' && plan.submittedAt ? ` · sent ${formatRelativeTime(plan.submittedAt)}` : ''}
            {diff && changes > 0 ? ` · ${changes} change${changes === 1 ? '' : 's'} from version ${plan.previous.version}` : ''}
          </p>
        </div>
        {plan.actions.revise && (
          <Button onClick={() => startRevision(plan.assignedTo?.id)} loading={starting}>
            <PencilIcon size={16} /> Change this plan
          </Button>
        )}
      </header>

      {plan.status === 'rejected' && plan.reviewComment && (
        <Alert tone="warning">
          Sent back by {plan.reviewedBy?.name ?? 'your manager'}: “{plan.reviewComment}”
        </Alert>
      )}
      {plan.status === 'pending' && !plan.actions.approve && (
        <Alert tone="info">Waiting for approval. Take it back if you need to change something.</Alert>
      )}

      <div className={cn(panel, 'flex flex-col overflow-hidden')}>
        {/* Day tabs. Drop a shop on a day to move it there. */}
        <div className="flex items-stretch gap-1 overflow-x-auto border-b border-line px-2 pt-2" role="tablist" aria-label="Days of the week">
          {week.map((day) => {
            const count = days[day.key]?.length ?? 0
            const dayDiff = diff?.[day.key]
            const changed = dayDiff && (dayDiff.added.size > 0 || dayDiff.removed.length > 0)
            return (
              <button
                key={day.key}
                type="button"
                role="tab"
                aria-selected={selected === day.key}
                onClick={() => setSelected(day.key)}
                onDragOver={(event) => editable && dragging && dragging.day !== day.key && event.preventDefault()}
                onDrop={(event) => {
                  event.preventDefault()
                  moveToDay(dragging, day.key)
                  setDragging(null)
                }}
                className={cn(
                  'relative flex min-w-[4.75rem] flex-1 cursor-pointer flex-col items-center gap-0.5 rounded-t-xl px-3 pt-2 pb-2.5 transition-colors',
                  selected === day.key ? 'bg-accent-tint text-accent-ink' : 'text-ink-3 hover:bg-page hover:text-ink',
                  focusRing,
                )}
              >
                <span className="text-[0.8125rem] font-semibold">{day.short}</span>
                <span className="text-lg leading-none font-bold tabular-nums">{count}</span>
                {changed && <span className="absolute top-1.5 right-2 size-2 rounded-full bg-lavender-solid" aria-label="Changed" />}
                {selected === day.key && <span className="absolute inset-x-3 bottom-0 h-0.5 rounded-full bg-accent" />}
              </button>
            )
          })}
          {!showSunday && (
            <button
              type="button"
              onClick={() => {
                setShowSunday(true)
                setSelected('sun')
              }}
              className={cn('flex cursor-pointer items-center gap-1 px-3 text-[0.8125rem] font-medium whitespace-nowrap text-muted hover:text-ink', focusRing)}
            >
              <PlusIcon size={14} /> Sunday
            </button>
          )}
        </div>

        <div className="grid lg:grid-cols-[minmax(0,1fr)_minmax(0,1.1fr)]">
          {/* The day's shops in visiting order. */}
          <div className="flex flex-col gap-3 p-4 sm:p-5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-col">
                <h2 className="font-bold">{WEEK.find((day) => day.key === selected)?.label}</h2>
                <span className="text-[0.75rem] text-muted">
                  {stops.length} shop{stops.length === 1 ? '' : 's'}
                  {km > 0 ? ` · about ${km < 10 ? km.toFixed(1) : Math.round(km)} km between them` : ''}
                </span>
              </div>
              {editable && (
                <div className="flex gap-2">
                  {stops.filter(hasLocation).length > 2 && (
                    <Button variant="ghost" size="sm" onClick={() => change((current) => ({ ...current, [selected]: bestOrder(current[selected]) }))} title="Nearest shop next, starting from the first one">
                      <RouteIcon size={15} /> Best order
                    </Button>
                  )}
                  <Button size="sm" onClick={() => setPicking(true)}>
                    <PlusIcon size={16} /> Add shops
                  </Button>
                </div>
              )}
            </div>

            {stops.length === 0 ? (
              <div className="flex flex-col items-center gap-2 rounded-xl border border-dashed border-line px-4 py-10 text-center">
                <StoreIcon size={22} className="text-muted" />
                <span className="text-[0.875rem] text-muted">{editable ? 'No shops on this day yet.' : 'No shops on this day.'}</span>
                {editable && (
                  <Button variant="secondary" size="sm" onClick={() => setPicking(true)}>
                    <PlusIcon size={16} /> Add shops
                  </Button>
                )}
              </div>
            ) : (
              <ol className="flex flex-col gap-1.5">
                {stops.map((stop, index) => {
                  const added = diff?.[selected]?.added.has(stop.id)
                  return (
                    <li
                      key={stop.id}
                      draggable={editable}
                      onDragStart={(event) => {
                        event.dataTransfer.effectAllowed = 'move'
                        setDragging({ day: selected, index })
                      }}
                      onDragEnd={() => setDragging(null)}
                      onDragOver={(event) => editable && dragging?.day === selected && event.preventDefault()}
                      onDrop={(event) => {
                        event.preventDefault()
                        if (dragging?.day === selected && dragging.index !== index) move(dragging.index, index)
                        setDragging(null)
                      }}
                      onMouseEnter={() => setFocusStop(stop.id)}
                      className={cn(
                        'group flex items-center gap-3 rounded-xl border px-3 py-2.5 transition-colors',
                        focusStop === stop.id ? 'border-focus bg-accent-tint/50' : 'border-line bg-surface',
                        dragging?.day === selected && dragging.index === index && 'opacity-40',
                      )}
                    >
                      {editable && <GripIcon size={16} className="flex-none cursor-grab text-muted" aria-hidden="true" />}
                      <span className="flex size-7 flex-none items-center justify-center rounded-full bg-accent text-[0.75rem] font-bold text-white tabular-nums">{index + 1}</span>
                      <span className="flex min-w-0 flex-1 flex-col">
                        <span className="flex items-center gap-2">
                          <span className="truncate text-[0.875rem] font-semibold">{stop.name}</span>
                          {added && <Pill tone="lavender" size="sm">New</Pill>}
                        </span>
                        <span className="truncate text-[0.75rem] text-muted">
                          {placeLine(stop) || stop.code}
                          {!hasLocation(stop) && ' · no location yet'}
                        </span>
                      </span>
                      {editable && (
                        <span className="flex flex-none items-center gap-0.5">
                          <IconButton label={`Move ${stop.name} up`} disabled={index === 0} onClick={() => move(index, index - 1)}>
                            <ArrowUpIcon size={15} />
                          </IconButton>
                          <IconButton label={`Move ${stop.name} down`} disabled={index === stops.length - 1} onClick={() => move(index, index + 1)}>
                            <ArrowDownIcon size={15} />
                          </IconButton>
                          <IconButton label={`Remove ${stop.name}`} onClick={() => remove(index)} danger>
                            <CloseIcon size={15} />
                          </IconButton>
                        </span>
                      )}
                    </li>
                  )
                })}
              </ol>
            )}

            {diff?.[selected]?.removed.length > 0 && (
              <div className="flex flex-col gap-1.5 rounded-xl bg-page px-3 py-2.5">
                <span className="text-[0.75rem] font-semibold text-muted">Removed from this day (were in version {plan.previous.version})</span>
                {diff[selected].removed.map((stop) => (
                  <span key={stop.id} className="flex items-center gap-2 text-[0.8125rem] text-muted line-through">
                    <TrashIcon size={13} className="flex-none" /> {stop.name}
                  </span>
                ))}
              </div>
            )}
            {editable && stops.length > 1 && <p className="text-[0.75rem] text-muted">Drag shops to change the order, or drop one on another day to move it.</p>}
          </div>

          {/* The day's route. */}
          <div className="flex flex-col gap-2 border-t border-line p-2 lg:border-t-0 lg:border-l">
            {markers.length > 0 ? (
              <MapView cooperative="touch" markers={markers} lines={lines} fitKey={`${selected}:${stops.length}`} className="h-80 lg:h-full lg:min-h-[26rem]" ariaLabel={`Route for ${selected}`} />
            ) : (
              <div className="flex h-60 items-center justify-center rounded-xl bg-page text-[0.8125rem] text-muted lg:h-full">
                {stops.length ? 'These shops have no location yet' : 'The route shows here'}
              </div>
            )}
            {noLocation > 0 && markers.length > 0 && (
              <span className="px-2 pb-1 text-[0.75rem] text-muted">
                {noLocation} shop{noLocation === 1 ? '' : 's'} not on the map yet (no location)
              </span>
            )}
          </div>
        </div>
      </div>

      <section className={cn(panel, 'flex flex-col gap-2 p-4 sm:p-5')}>
        <label htmlFor="plan-note" className="text-[0.875rem] font-semibold">
          Note for the reviewer
        </label>
        {editable ? (
          <Textarea
            id="plan-note"
            rows={2}
            maxLength={500}
            value={note}
            onChange={(event) => {
              setNote(event.target.value)
              setDirty(true)
            }}
            placeholder="e.g. Added the new shops in Kirti Nagar on Wednesday"
          />
        ) : (
          <p className="text-[0.875rem] text-ink-2">{plan.note || 'No note.'}</p>
        )}
      </section>

      <ActionBar
        plan={plan}
        dirty={dirty}
        busy={busy}
        total={total}
        onSave={() => save().catch((error) => toast.error('Couldn’t save', error.message))}
        onSubmit={() => run('submit').catch(() => {})}
        onWithdraw={() => run('withdraw').catch(() => {})}
        onApprove={() => setReason('approve')}
        onReject={() => setReason('reject')}
        onDiscard={remove_}
      />

      {picking && (
        <PickShopsDialog
          open
          onClose={() => setPicking(false)}
          person={plan.assignedTo}
          dayLabel={WEEK.find((day) => day.key === selected)?.label}
          already={days}
          day={selected}
          onAdd={addShops}
        />
      )}
      <ReasonDialog
        open={reason === 'approve'}
        title={`Approve ${plan.assignedTo?.name ?? 'this'}’s plan?`}
        description={plan.previous ? `It replaces version ${plan.previous.version} from tomorrow’s visits on.` : 'Visits for the coming days are created right away.'}
        label="Comment (optional)"
        placeholder="e.g. Looks good"
        confirmLabel="Approve"
        tone="primary"
        required={false}
        onSubmit={(comment) => run('approve', { comment })}
        onClose={() => setReason(null)}
      />
      <ReasonDialog
        open={reason === 'reject'}
        title="Send back for changes?"
        description={`${plan.assignedTo?.name ?? 'They'} sees your comment and can change the plan.`}
        label="What should change?"
        placeholder="e.g. Move the Tilak Nagar shops to Thursday"
        confirmLabel="Send back"
        onSubmit={(comment) => run('reject', { comment })}
        onClose={() => setReason(null)}
      />
    </div>
  )
}

function IconButton({ label, onClick, disabled, danger, children }) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      disabled={disabled}
      onClick={onClick}
      className={cn(
        'flex size-8 cursor-pointer items-center justify-center rounded-lg text-muted transition-colors disabled:cursor-default disabled:opacity-30',
        danger ? 'hover:bg-rose hover:text-rose-ink' : 'hover:bg-page hover:text-ink',
        focusRing,
      )}
    >
      {children}
    </button>
  )
}

/** Sticky bar with only the steps this person may take now. */
function ActionBar({ plan, dirty, busy, total, onSave, onSubmit, onWithdraw, onApprove, onReject, onDiscard }) {
  const { actions } = plan
  const any = actions.edit || actions.submit || actions.withdraw || actions.approve || actions.reject || actions.discard
  if (!any) return null
  return (
    <div className="sticky bottom-3 z-10 flex flex-wrap items-center gap-2 rounded-2xl border border-line bg-surface/95 p-3 shadow-card backdrop-blur">
      {actions.discard && (
        <Button variant="ghost" onClick={onDiscard} disabled={busy}>
          <TrashIcon size={16} /> Delete draft
        </Button>
      )}
      <span className="flex-1 text-[0.8125rem] text-muted">{dirty ? 'Unsaved changes' : ''}</span>
      {actions.edit && dirty && (
        <Button variant="secondary" onClick={onSave} disabled={busy}>
          Save
        </Button>
      )}
      {actions.withdraw && (
        <Button variant="secondary" onClick={onWithdraw} disabled={busy}>
          Take back
        </Button>
      )}
      {actions.reject && (
        <Button variant="secondary" onClick={onReject} disabled={busy}>
          Send back
        </Button>
      )}
      {actions.approve ? (
        <Button onClick={onApprove} disabled={busy || total === 0}>
          <CheckIcon size={16} /> Approve
        </Button>
      ) : (
        actions.submit && (
          <Button onClick={onSubmit} disabled={busy || total === 0} loading={busy}>
            Send for approval
          </Button>
        )
      )}
    </div>
  )
}
