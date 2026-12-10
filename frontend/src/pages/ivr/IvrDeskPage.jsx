import { useQueryClient } from '@tanstack/react-query'
import { useCallback, useEffect, useRef, useState } from 'react'
import { useAssignDeskLead, useIvrLeads, useIvrOverview, useIvrSummary } from '../../api/ivr'
import { queryKeys } from '../../api/keys'
import { useAuth } from '../../auth/useAuth'
import { AlertIcon, PhoneIcon, TransferIcon, UserPlusIcon, UsersIcon } from '../../components/icons'
import { LiveDot } from '../../components/LiveDot'
import { PageHeader } from '../../components/PageHeader'
import { SearchField } from '../../components/SearchField'
import { useToast } from '../../components/toast/useToast'
import { Alert } from '../../components/ui/Alert'
import { Button } from '../../components/ui/Button'
import { Card } from '../../components/ui/Card'
import { Dialog } from '../../components/ui/Dialog'
import { EmptyState } from '../../components/ui/EmptyState'
import { Pagination } from '../../components/ui/Pagination'
import { Select } from '../../components/ui/Select'
import { Skeleton } from '../../components/ui/Skeleton'
import { Spinner } from '../../components/ui/Spinner'
import { P } from '../../constants/permissions'
import { useDebouncedValue } from '../../hooks/useDebouncedValue'
import { useUrlParams } from '../../hooks/useUrlParams'
import { cn } from '../../lib/cn'
import { focusRing } from '../../lib/styles'
import { useEventStream } from '../../lib/useEventStream'
import { Kpi } from '../distribution/StudioParts'
import { LeadDrawer } from '../leads/LeadDrawer'
import { LeadViewTabs } from '../leads/LeadViewTabs'
import { rangeBounds, useLeadLookups, useNow } from '../leads/leadFormat'
import { TimeRangeFilter } from '../leads/TimeRangeFilter'
import { DeskSettings } from './DeskSettings'
import { HandoverDialog } from './HandoverDialog'
import { IvrCallsTable } from './IvrCallsTable'
import { CALL_INFO, IVR_VIEW_INFO, formatTalk } from './ivrFormat'
import { PersonPicker } from './PersonPicker'

const PAGE_SIZE = 25
const FILTER_KEYS = ['q', 'brand', 'call', 'department', 'owner', 'range']
const REFRESH_AFTER_EVENT_MS = 600
const FLASH_MS = 3000

// ---------------------------------------------------------------------------------------------
// Header
// ---------------------------------------------------------------------------------------------

/** The signed-in person's place on the desk: taking calls, paused, next up. */
function StatusChip({ overview, manager }) {
  if (!overview) return null
  const { me, desk } = overview
  if (!me) {
    if (!manager) return null
    return (
      <span className="inline-flex items-center gap-2 rounded-full border border-line bg-surface px-3 py-1 text-[0.78125rem] font-semibold text-ink-2">
        <UsersIcon size={14} className="text-accent" />
        {desk.members.length === 0 ? 'Nobody on the desk yet' : `${desk.online} of ${desk.members.length} taking calls`}
      </span>
    )
  }
  const taking = me.inRotation && desk.autoAssign && (me.online || !desk.onlineOnly)
  return (
    <span
      className={cn(
        'inline-flex items-center gap-2 rounded-full px-3 py-1 text-[0.78125rem] font-semibold',
        taking ? 'bg-mint text-mint-ink' : 'bg-neutral text-neutral-ink',
      )}
    >
      {taking ? <LiveDot /> : <span className="size-2 rounded-full bg-neutral-ink/50" />}
      {!me.inRotation
        ? 'Paused · no new calls'
        : !desk.autoAssign
          ? 'Calls wait to be taken'
          : taking
            ? me.isNext
              ? 'Taking calls · you’re next'
              : 'Taking calls'
            : 'Offline · calls go to others'}
    </span>
  )
}

function PageTabs({ value, onChange }) {
  const tabs = [
    { key: 'calls', label: 'Calls' },
    { key: 'settings', label: 'Desk settings' },
  ]
  return (
    <div role="tablist" className="flex gap-1 rounded-control border border-line bg-surface p-1 shadow-xs">
      {tabs.map((tab) => (
        <button
          key={tab.key}
          type="button"
          role="tab"
          aria-selected={value === tab.key}
          onClick={() => onChange(tab.key)}
          className={cn(
            'flex h-8 cursor-pointer items-center rounded-[10px] px-3.5 text-[0.8125rem] font-semibold whitespace-nowrap transition-colors',
            focusRing,
            value === tab.key ? 'bg-accent text-white' : 'text-ink-3 hover:text-ink',
          )}
        >
          {tab.label}
        </button>
      ))}
    </div>
  )
}

function KpiRow({ overview, manager }) {
  if (!overview) {
    return (
      <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-5">
        {Array.from({ length: 5 }, (_, index) => (
          <Skeleton key={index} className="h-[4.75rem] rounded-card" />
        ))}
      </div>
    )
  }
  const { today, toCallBack, waiting, desk } = overview
  return (
    <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-5">
      <Kpi compact label="Calls today" value={today.calls} hint={`${today.answered} answered · ${today.missed} missed`} />
      <Kpi
        compact
        label="To call back"
        value={toCallBack}
        hint={manager ? 'Missed, across the desk' : 'Your missed calls'}
        tone={toCallBack > 0 ? 'peach' : 'plain'}
      />
      <Kpi
        compact
        label="Waiting for someone"
        value={waiting}
        hint={
          waiting === 0
            ? 'Every call has someone'
            : desk.autoAssign
              ? 'Go out as people come online'
              : 'Take them from Unassigned'
        }
      />
      <Kpi
        compact
        label="Handed to sales today"
        value={today.handedOver}
        hint={manager ? 'Whole desk' : 'By you'}
        tone="accent"
      />
      <Kpi
        compact
        label="Average talk time"
        value={today.averageTalkSeconds ?? '—'}
        format={(seconds) => formatTalk(seconds) ?? '—'}
        hint="Answered calls today"
      />
    </div>
  )
}

// ---------------------------------------------------------------------------------------------
// Filters
// ---------------------------------------------------------------------------------------------

/** All / Answered / Missed / Voicemail, by each call's latest result, with how many of each. */
function CallTypeSwitch({ value, counts, onChange }) {
  const total = counts ? Object.values(counts).reduce((sum, count) => sum + count, 0) : null
  const options = [
    { key: '', label: 'All types', count: total },
    ...Object.entries(CALL_INFO).map(([key, info]) => ({ key, label: info.label, dot: info.dot, count: counts?.[key] })),
  ]
  return (
    <div role="radiogroup" aria-label="Call type" className="flex w-fit max-w-full flex-wrap gap-1">
      {options.map((option) => {
        const selected = value === option.key
        return (
          <button
            key={option.key || 'all'}
            type="button"
            role="radio"
            aria-checked={selected}
            onClick={() => onChange(option.key)}
            className={cn(
              'inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-full border px-2.5 text-[0.75rem] font-semibold transition-colors',
              focusRing,
              selected ? 'border-ink bg-ink text-white' : 'border-line bg-surface text-ink-2 hover:border-field-line',
            )}
          >
            {option.dot && <span className={cn('size-2 rounded-full', option.dot)} aria-hidden="true" />}
            {option.label}
            {typeof option.count === 'number' && (
              <span className={cn('tabular-nums', selected ? 'text-white/70' : 'text-muted')}>{option.count}</span>
            )}
          </button>
        )
      })}
    </div>
  )
}

function DeskFilters({ filters, onChange, searchText, onSearchText, lookups, members }) {
  const config = lookups.config
  const select = (key, label, options, allLabel) => (
    <Select
      variant="filter"
      aria-label={label}
      value={filters[key]}
      onChange={(event) => onChange({ [key]: event.target.value })}
      wrapperClassName="grow basis-36 sm:grow-0 xl:min-w-0 xl:flex-1 xl:basis-0"
      className={cn('h-9 truncate pr-9 pl-3.5 text-[0.8125rem]', filters[key] && 'border-focus/60 bg-lavender/40')}
    >
      <option value="">{allLabel}</option>
      {options.map((option) => (
        <option key={option.value} value={option.value}>
          {option.label}
        </option>
      ))}
    </Select>
  )
  return (
    <div className="flex flex-wrap items-center gap-2 xl:flex-nowrap">
      <SearchField
        label="Search calls"
        placeholder="Name or full phone number"
        value={searchText}
        onChange={(event) => onSearchText(event.target.value)}
        className="h-9 max-w-80 basis-64 gap-2 px-3.5 text-[0.8125rem] xl:max-w-none xl:min-w-0 xl:flex-[1.6] xl:basis-0 [&_input]:text-[0.8125rem]"
      />
      {select(
        'brand',
        'Filter by brand',
        (config?.brands ?? []).map((brand) => ({ value: brand.key, label: brand.label })),
        'All brands',
      )}
      {select(
        'department',
        'Filter by department',
        (config?.ivr?.departments ?? []).map((name) => ({ value: name, label: name })),
        'All departments',
      )}
      {members &&
        select(
          'owner',
          'Filter by who handles it',
          [{ value: 'none', label: 'Nobody yet' }, ...members.map((member) => ({ value: member.id, label: member.name }))],
          'Anyone',
        )}
      <TimeRangeFilter
        small
        subject="time of last call"
        value={filters.range}
        onChange={(range) => onChange({ range })}
        className="grow basis-44 sm:grow-0 xl:min-w-0 xl:flex-1 xl:basis-0"
      />
    </div>
  )
}

// ---------------------------------------------------------------------------------------------
// Drawer actions
// ---------------------------------------------------------------------------------------------

/** Manager: give a call to someone on the desk. */
function GiveCallDialog({ lead, members, onClose }) {
  const assign = useAssignDeskLead()
  const toast = useToast()
  const [userId, setUserId] = useState(null)
  const [error, setError] = useState('')
  const people = members
    .filter((member) => member.canTakeLeads && member.id !== lead.assignedTo?.id)
    .map((member) => ({ ...member, team: { name: member.online ? 'Online' : 'Offline' } }))

  async function submit(event) {
    event.preventDefault()
    setError('')
    try {
      await assign.mutateAsync({ leadId: lead.id, userId })
      toast.success('Call given out', `${lead.name} is with ${people.find((person) => person.id === userId)?.name}.`)
      onClose()
    } catch (err) {
      setError(err.message)
    }
  }

  return (
    <Dialog
      open
      onClose={onClose}
      busy={assign.isPending}
      title="Give this call to…"
      description="Someone on the IVR desk. They’re notified."
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={assign.isPending}>
            Cancel
          </Button>
          <Button type="submit" form="ivr-give-call" disabled={!userId} loading={assign.isPending}>
            <UserPlusIcon size={16} />
            Give call
          </Button>
        </>
      }
    >
      <form id="ivr-give-call" onSubmit={submit} className="flex flex-col gap-4">
        {error && <Alert>{error}</Alert>}
        <PersonPicker
          query={{ data: people, isPending: false, isError: false }}
          value={userId}
          onChange={setUserId}
          label="Desk member"
          emptyTitle="Nobody else on the desk"
          emptyText="Add people in Desk settings."
          sortFirst={(person) => person.online}
        />
      </form>
    </Dialog>
  )
}

// ---------------------------------------------------------------------------------------------
// Page
// ---------------------------------------------------------------------------------------------

function useDeskFilters(defaultView) {
  const [params, update] = useUrlParams({ keepPage: ['lead'] })
  const view = IVR_VIEW_INFO[params.get('view')] ? params.get('view') : defaultView
  return {
    tab: params.get('tab') === 'settings' ? 'settings' : 'calls',
    addPeople: params.get('add') === '1',
    openLeadId: params.get('lead'),
    filters: {
      view,
      q: params.get('q') ?? '',
      brand: params.get('brand') ?? '',
      call: params.get('call') ?? '',
      department: params.get('department') ?? '',
      owner: params.get('owner') ?? '',
      range: params.get('range') ?? '',
      page: Math.max(1, Number(params.get('page')) || 1),
    },
    update,
  }
}

export function IvrDeskPage() {
  const { can, user } = useAuth()
  const manager = can(P.IVR_DESK_MANAGE)
  const lookups = useLeadLookups()
  const now = useNow()
  const toast = useToast()
  const queryClient = useQueryClient()
  const defaultView = 'open'
  const { tab: requestedTab, addPeople, openLeadId, filters, update } = useDeskFilters(defaultView)
  const tab = manager ? requestedTab : 'calls'

  const overview = useIvrOverview()
  const summary = useIvrSummary()
  const take = useAssignDeskLead()
  const [dialog, setDialog] = useState(null) // { type: 'handover' | 'give', lead }

  // Search box: types freely, updates the URL once the user pauses.
  const [searchText, setSearchText] = useState(filters.q)
  const debouncedSearch = useDebouncedValue(searchText.trim(), 350)
  useEffect(() => {
    if (debouncedSearch !== filters.q) update({ q: debouncedSearch })
  }, [debouncedSearch]) // eslint-disable-line react-hooks/exhaustive-deps

  // Rounded to the minute, so rolling ranges ("last 6 hours") don't refetch on every render.
  const { from, to } = rangeBounds(filters.range, new Date(Math.floor(now / 60_000) * 60_000))
  const list = useIvrLeads({
    view: filters.view,
    from: from?.toISOString(),
    to: to?.toISOString(),
    search: filters.q || undefined,
    brand: filters.brand || undefined,
    // "To call back" is missed calls and voicemail only: the call-type switch doesn't apply there.
    call: filters.view === 'to_call_back' ? undefined : filters.call || undefined,
    department: filters.department || undefined,
    ownerId: filters.owner || undefined,
    page: filters.page,
    limit: PAGE_SIZE,
  })
  const { leads = [], pagination } = list.data ?? {}
  const updating = list.isFetching && !list.isPending && list.isPlaceholderData
  const hasFilters = FILTER_KEYS.some((key) => filters[key])

  // ---- Live: new calls, assignments and handovers refresh the desk; new rows flash ----
  const [freshIds, setFreshIds] = useState(() => new Set())
  const refreshTimer = useRef(null)
  const refreshSoon = useCallback(() => {
    clearTimeout(refreshTimer.current)
    refreshTimer.current = setTimeout(() => {
      queryClient.invalidateQueries({ queryKey: queryKeys.ivr })
    }, REFRESH_AFTER_EVENT_MS)
  }, [queryClient])
  useEffect(() => () => clearTimeout(refreshTimer.current), [])

  const onEvent = useCallback(
    (event, { reconnected }) => {
      if (event.type === 'ready') {
        if (reconnected) queryClient.invalidateQueries({ queryKey: queryKeys.ivr })
        return
      }
      const leadId = event.lead?.id
      if (leadId) {
        queryClient.invalidateQueries({ queryKey: queryKeys.lead(leadId) })
        queryClient.invalidateQueries({ queryKey: queryKeys.ivrCalls(leadId) })
        queryClient.invalidateQueries({ queryKey: queryKeys.leadActivity(leadId) })
      }
      if (event.type === 'new_call' && leadId) {
        setFreshIds((current) => new Set(current).add(leadId))
        setTimeout(
          () =>
            setFreshIds((current) => {
              const next = new Set(current)
              next.delete(leadId)
              return next
            }),
          FLASH_MS,
        )
      }
      refreshSoon()
    },
    [queryClient, refreshSoon],
  )
  useEventStream('/ivr/stream', onEvent)

  async function takeCall(lead) {
    try {
      await take.mutateAsync({ leadId: lead.id })
      toast.success('The call is yours', `Call ${lead.name} back from the details.`)
      update({ lead: lead.id })
    } catch (error) {
      toast.error('Couldn’t take it', error.message)
    }
  }

  function clearFilters() {
    setSearchText('')
    update(Object.fromEntries(FILTER_KEYS.map((key) => [key, ''])))
  }

  const data = overview.data
  const members = data?.desk.members ?? []
  const views = Object.entries(IVR_VIEW_INFO).map(([key, info]) => ({ key, ...info }))
  const counts = Object.fromEntries(
    Object.entries(summary.data?.counts ?? {}).map(([key, count]) => [key, { count }]),
  )

  /** Take / Give / Hand over, in the drawer's Owner section. */
  function deskActions(lead) {
    if (lead.desk !== 'ivr' || !lead.isOpen) return null
    const mine = lead.assignedTo?.id === user.id
    return (
      <>
        {!lead.assignedTo && (
          <Button variant="soft" size="sm" className="h-8 gap-1.5 rounded-lg" loading={take.isPending} onClick={() => takeCall(lead)}>
            <PhoneIcon size={15} />
            Take
          </Button>
        )}
        {manager && (
          <Button variant="ghost" size="sm" className="h-8 gap-1.5 rounded-lg" onClick={() => setDialog({ type: 'give', lead })}>
            <UserPlusIcon size={15} />
            {lead.assignedTo ? 'Reassign' : 'Give to…'}
          </Button>
        )}
        {(mine || manager) && (
          <Button size="sm" className="h-8 gap-1.5 rounded-lg" onClick={() => setDialog({ type: 'handover', lead })}>
            <TransferIcon size={15} />
            Hand over
          </Button>
        )}
      </>
    )
  }

  const noMembers = data && members.length === 0

  return (
    <div data-layout={tab === 'calls' ? 'fill' : undefined} className="flex flex-col gap-4 lg:min-h-0 lg:flex-1">
      <PageHeader
        title="IVR desk"
        eyebrow="Phone calls from the brands’ IVR lines, worked apart from Leads"
        compact
        badge={<StatusChip overview={data} manager={manager} />}
        actions={
          manager && (
            <>
              <Button
                variant={noMembers ? 'primary' : 'secondary'}
                size="sm"
                className="h-9 gap-1.5"
                onClick={() => update({ tab: 'settings', add: '1' })}
              >
                <UserPlusIcon size={15} />
                Add people
              </Button>
              <PageTabs value={tab} onChange={(next) => update({ tab: next === 'calls' ? '' : next, add: '' })} />
            </>
          )
        }
      />

      {overview.isError && !data && (
        <Alert>
          Couldn’t load the desk: {overview.error.message}{' '}
          <button type="button" className="font-bold underline" onClick={() => overview.refetch()}>
            Try again
          </button>
        </Alert>
      )}

      {tab === 'settings' && data ? (
        <DeskSettings overview={data} startAdding={addPeople} onAddingClosed={() => update({ add: '' })} />
      ) : tab === 'settings' ? (
        <Skeleton className="h-64 rounded-card" />
      ) : (
        <>
          <KpiRow overview={data} manager={manager} />

          <Card className="gap-3 px-0 pt-3 pb-3 lg:min-h-0 lg:flex-1">
            <div className="flex flex-col gap-3 px-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <LeadViewTabs
                  small
                  label="Call views"
                  views={views}
                  value={filters.view}
                  counts={counts}
                  onChange={(view) => update({ view: view === defaultView ? '' : view })}
                />
                <div className="flex items-center gap-2" title={IVR_VIEW_INFO[filters.view].hint}>
                  {updating && <Spinner size={15} className="text-accent" />}
                  {filters.view !== 'to_call_back' ? (
                    <CallTypeSwitch
                      value={filters.call}
                      counts={list.data?.callCounts}
                      onChange={(call) => update({ call })}
                    />
                  ) : (
                    <span className="text-[0.78125rem] font-medium text-muted">{IVR_VIEW_INFO[filters.view].hint}</span>
                  )}
                </div>
              </div>
              <DeskFilters
                filters={filters}
                onChange={update}
                searchText={searchText}
                onSearchText={setSearchText}
                lookups={lookups}
                members={manager ? members : null}
              />
            </div>

            {list.isError ? (
              <EmptyState
                icon={AlertIcon}
                tone="rose"
                title="Couldn’t load calls"
                description={list.error.message}
                action={
                  <Button variant="secondary" onClick={() => list.refetch()}>
                    Try again
                  </Button>
                }
              />
            ) : (
              <IvrCallsTable
                leads={leads}
                isPending={list.isPending || lookups.isPending}
                updating={updating}
                lookups={lookups}
                now={now}
                onOpen={(lead) => update({ lead: lead.id })}
                onTake={takeCall}
                taking={take.isPending ? take.variables?.leadId : null}
                freshIds={freshIds}
                activeId={openLeadId}
                hasFilters={hasFilters}
                onClearFilters={clearFilters}
                emptyHint={IVR_VIEW_INFO[filters.view].empty}
                firstSerial={(filters.page - 1) * PAGE_SIZE + 1}
              />
            )}

            {pagination && pagination.total > 0 && (
              <div className="border-t border-line-soft px-5 pt-3">
                <Pagination
                  {...pagination}
                  itemLabel={pagination.total === 1 ? 'call' : 'calls'}
                  onPageChange={(page) => update({ page: page > 1 ? String(page) : '' })}
                />
              </div>
            )}
          </Card>
        </>
      )}

      {openLeadId && (
        <LeadDrawer
          key={openLeadId}
          leadId={openLeadId}
          lookups={lookups}
          onClose={() => update({ lead: '' })}
          deskActions={deskActions}
          notFoundHint="It may have been handed over to sales: then only they and their managers can open it."
        />
      )}

      {dialog?.type === 'handover' && (
        <HandoverDialog
          lead={dialog.lead}
          brandLabel={lookups.brand(dialog.lead.brand)}
          onClose={() => setDialog(null)}
          onDone={() => {
            setDialog(null)
            update({ lead: '' })
          }}
        />
      )}
      {dialog?.type === 'give' && (
        <GiveCallDialog lead={dialog.lead} members={members} onClose={() => setDialog(null)} />
      )}
    </div>
  )
}
