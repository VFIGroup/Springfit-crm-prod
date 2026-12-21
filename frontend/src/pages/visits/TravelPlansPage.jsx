import { useImperativeHandle, useMemo, useRef, useState } from 'react'
import { useCheckTravelPlans, useDealers, useFieldPeople, useScheduleTravelPlans } from '../../api/visits'
import { PageHeader } from '../../components/PageHeader'
import { useToast } from '../../components/toast/useToast'
import {
  AlertIcon,
  CalendarIcon,
  CheckCircleIcon,
  CheckIcon,
  ChevronDownIcon,
  CloseIcon,
  FlagIcon,
  PlusIcon,
  StoreIcon,
  UploadIcon,
} from '../../components/icons'
import { Alert } from '../../components/ui/Alert'
import { Avatar } from '../../components/ui/Avatar'
import { Button } from '../../components/ui/Button'
import { ButtonLink } from '../../components/ui/ButtonLink'
import { Card, CardHeader } from '../../components/ui/Card'
import { Checkbox } from '../../components/ui/Checkbox'
import { Pill } from '../../components/ui/Pill'
import { SearchSelect } from '../../components/ui/SearchSelect'
import { Spinner } from '../../components/ui/Spinner'
import { cn } from '../../lib/cn'
import { readSpreadsheet } from '../../lib/spreadsheet'
import { focusRing } from '../../lib/styles'
import { LeadViewTabs } from '../leads/LeadViewTabs'
import { TravelPlanHistory } from './TravelPlanHistory'
import { NEW, SKIP, mergeDecisions, scheduleBody, stopOutcome, walkPlan } from './travelPlanLogic'
import { placeLine, shortDay } from './visitFormat'

const MAX_FILES = 20
// The server's proxy refuses request bodies over 1 MB. A monthly plan is about 10 KB.
const MAX_SEND_CHARS = 900_000
const ACCEPT = '.xlsx,.csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,text/csv'

const range = (from, to) => (!from ? '' : from === to ? shortDay(from) : `${shortDay(from)} – ${shortDay(to)}`)
const plural = (count, word, many = `${word}s`) => `${count} ${count === 1 ? word : many}`

/**
 * Travel plans: managers upload the monthly Excel plans field managers email in, check how each
 * executive and shop matched, and schedule all the visits at once. See docs/field-visits.md.
 */
export function TravelPlansPage() {
  const toast = useToast()
  const check = useCheckTravelPlans()
  const schedule = useScheduleTravelPlans()
  const people = useFieldPeople()
  const dealers = useDealers({ view: 'map' })
  const [files, setFiles] = useState([]) // [{ name, sheets }]
  const [result, setResult] = useState(null) // the check
  const [decisions, setDecisions] = useState({})
  const [picked, setPicked] = useState({}) // plan key -> person id
  const [excluded, setExcluded] = useState(() => new Set())
  const [problem, setProblem] = useState(null)
  const [reading, setReading] = useState(false)
  const [done, setDone] = useState(null)
  const shopsRef = useRef(null)

  const runCheck = async (nextFiles, nextPicked) => {
    setProblem(null)
    if (nextFiles.length === 0) {
      setResult(null)
      return
    }
    try {
      const data = await check.mutateAsync({ files: nextFiles, people: nextPicked })
      setResult(data)
      setDecisions((previous) => mergeDecisions(previous, data.shops))
    } catch (error) {
      setProblem(error.message)
    }
  }

  const addFiles = async (list) => {
    const chosen = [...list]
    if (chosen.length === 0) return
    setDone(null)
    setReading(true)
    setProblem(null)
    const read = []
    const errors = []
    for (const file of chosen) {
      try {
        read.push(await readSpreadsheet(file))
      } catch (error) {
        errors.push(error.message)
      }
    }
    setReading(false)
    const nextFiles = [...files.filter((file) => !read.some((item) => item.name === file.name)), ...read].slice(0, MAX_FILES)
    if (errors.length > 0) setProblem(errors.join(' '))
    if (read.length === 0) return
    if (JSON.stringify(nextFiles).length > MAX_SEND_CHARS) {
      setProblem('These files are too big to check together. Upload fewer files at a time.')
      return
    }
    // Plan keys follow file positions, so picks and exclusions start over when files change.
    setFiles(nextFiles)
    setPicked({})
    setExcluded(new Set())
    await runCheck(nextFiles, {})
    if (errors.length > 0) setProblem(errors.join(' '))
  }

  const removeFile = async (name) => {
    const nextFiles = files.filter((file) => file.name !== name)
    setFiles(nextFiles)
    setPicked({})
    setExcluded(new Set())
    await runCheck(nextFiles, {})
  }

  const startOver = () => {
    setFiles([])
    setResult(null)
    setDecisions({})
    setPicked({})
    setExcluded(new Set())
    setProblem(null)
  }

  const pickPerson = async (planKey, personId) => {
    const nextPicked = { ...picked, [planKey]: personId }
    setPicked(nextPicked)
    await runCheck(files, nextPicked)
  }

  // Every dealer the page knows about, for names and statuses.
  const dealerById = useMemo(() => {
    const map = new Map()
    for (const dealer of dealers.data?.dealers ?? []) map.set(dealer.id, dealer)
    for (const shop of result?.shops ?? []) {
      if (shop.dealer) map.set(shop.dealer.id, shop.dealer)
      for (const candidate of shop.candidates) if (!map.has(candidate.id)) map.set(candidate.id, candidate)
    }
    return map
  }, [dealers.data, result])

  const plans = useMemo(() => result?.plans ?? [], [result])
  const included = plans.filter((plan) => !excluded.has(plan.key))
  const walked = useMemo(() => {
    const context = { decisions, dealerById }
    return new Map(plans.map((plan) => [plan.key, walkPlan(plan, context)]))
  }, [plans, decisions, dealerById])

  const totals = included.reduce(
    (sum, plan) => {
      const { counts } = walked.get(plan.key)
      sum.visits += plan.person ? counts.visits : 0
      for (const key of counts.undecided) sum.undecided.add(key)
      if (plan.person) for (const key of counts.newStores) sum.newStores.add(key)
      if (!plan.person) sum.noPerson += 1
      if (plan.person && counts.visits > 0) sum.people.add(plan.person.id)
      return sum
    },
    { visits: 0, undecided: new Set(), newStores: new Set(), noPerson: 0, people: new Set() },
  )
  const blocker =
    totals.noPerson > 0
      ? `Pick the executive for ${plural(totals.noPerson, 'plan')}`
      : totals.undecided.size > 0
        ? `Pick the shop for ${plural(totals.undecided.size, 'name')}`
        : totals.visits === 0
          ? 'Nothing to schedule'
          : null

  const submit = async () => {
    try {
      const body = scheduleBody(included, result.shops, decisions, walked)
      const response = await schedule.mutateAsync(body)
      toast.success(
        `${plural(response.created, 'visit')} scheduled`,
        response.newStores ? `Including ${plural(response.newStores, 'store')} that aren’t dealers yet` : undefined,
      )
      setDone(response)
      startOver()
    } catch (error) {
      setProblem(error.message)
    }
  }

  const jumpToShop = (key) => {
    shopsRef.current?.show(key)
  }

  const busy = reading || check.isPending

  return (
    <div className="flex flex-col gap-5">
      <PageHeader
        title="Travel plans"
        eyebrow="Schedule a month of visits from the Excel plans managers send"
        actions={
          <ButtonLink to="/visits" variant="secondary">
            <CalendarIcon size={18} /> Visits
          </ButtonLink>
        }
      />

      {done && <ScheduledCard result={done} onClose={() => setDone(null)} />}

      {!result ? (
        <UploadZone onFiles={addFiles} busy={busy} />
      ) : (
        <Card className="gap-3 py-4">
          <div className="flex flex-wrap items-center gap-2">
            <span className="mr-1 text-sm font-semibold">
              {plural(plans.length, 'plan')} from {plural(files.length, 'file')}
            </span>
            {files.map((file) => (
              <span key={file.name} className="inline-flex max-w-72 items-center gap-1 rounded-full bg-page py-1 pr-1 pl-3 text-[0.8125rem]">
                <span className="truncate">{file.name}</span>
                <button
                  type="button"
                  onClick={() => removeFile(file.name)}
                  disabled={busy}
                  aria-label={`Remove ${file.name}`}
                  className={cn('flex size-6 cursor-pointer items-center justify-center rounded-full text-muted hover:bg-surface hover:text-ink', focusRing)}
                >
                  <CloseIcon size={14} />
                </button>
              </span>
            ))}
            <div className="ml-auto flex gap-2">
              <FilePicker onFiles={addFiles} disabled={busy} variant="secondary">
                <PlusIcon size={16} /> Add files
              </FilePicker>
              <Button variant="ghost" size="sm" onClick={startOver} disabled={busy}>
                Start over
              </Button>
            </div>
          </div>
          {busy && (
            <p className="flex items-center gap-2 text-[0.8125rem] text-muted">
              <Spinner size={14} /> Checking…
            </p>
          )}
        </Card>
      )}

      {problem && <Alert>{problem}</Alert>}
      {result?.problems.length > 0 && (
        <Alert tone="warning">
          {result.problems.map((item) => (
            <div key={`${item.file}-${item.sheet}`}>
              {item.file}
              {item.sheet ? ` · sheet “${item.sheet}”` : ''}: {item.message}. Skipped.
            </div>
          ))}
        </Alert>
      )}
      {result && plans.length === 0 && !busy && (
        <Alert tone="warning">No travel plans were found in these files. Check that each sheet has a heading row with a visit date and store names.</Alert>
      )}

      {plans.map((plan) => (
        <PlanCard
          key={plan.key}
          plan={plan}
          walked={walked.get(plan.key)}
          context={{ decisions, dealerById }}
          people={people.data ?? []}
          onPerson={(id) => pickPerson(plan.key, id)}
          busy={busy}
          showInclude={plans.length > 1}
          included={!excluded.has(plan.key)}
          onInclude={(value) =>
            setExcluded((current) => {
              const next = new Set(current)
              if (value) next.delete(plan.key)
              else next.add(plan.key)
              return next
            })
          }
          onJump={jumpToShop}
          today={result.today}
        />
      ))}

      {result && result.shops.length > 0 && (
        <ShopsPanel
          ref={shopsRef}
          shops={result.shops}
          decisions={decisions}
          onDecide={(key, value) => setDecisions((current) => ({ ...current, [key]: value }))}
          dealers={dealers.data?.dealers ?? []}
          dealerById={dealerById}
        />
      )}

      {result && plans.length > 0 && (
        <div className="sticky bottom-0 z-10 -mx-1 flex flex-wrap items-center gap-3 rounded-2xl border border-line bg-surface/95 px-5 py-3.5 shadow-card backdrop-blur">
          <div className="flex min-w-0 flex-col">
            <span className="font-bold">
              {plural(totals.visits, 'visit')} for {plural(totals.people.size, 'executive')}
            </span>
            <span className="text-[0.8125rem] text-muted">
              {totals.newStores.size > 0 ? `${plural(totals.newStores.size, 'new store')} (not dealers yet) · ` : ''}
              {blocker ?? 'Past days, Sundays and visits already scheduled are left out'}
            </span>
          </div>
          <div className="ml-auto flex gap-2">
            <Button variant="secondary" onClick={startOver} disabled={schedule.isPending}>
              Cancel
            </Button>
            <Button onClick={submit} disabled={Boolean(blocker) || busy} loading={schedule.isPending}>
              <CheckIcon size={18} /> Schedule {plural(totals.visits, 'visit')}
            </Button>
          </div>
        </div>
      )}

      {!result && <TravelPlanHistory />}
    </div>
  )
}

// ---- Upload ---------------------------------------------------------------------------------

function FilePicker({ onFiles, disabled, variant = 'primary', children }) {
  return (
    <label
      className={cn(
        'inline-flex h-9 cursor-pointer items-center gap-2 rounded-xl px-3.5 text-[0.8125rem] font-semibold',
        variant === 'primary' ? 'h-11 rounded-control bg-accent px-5 text-sm text-white shadow-accent hover:bg-accent-hover' : 'border border-field-line bg-surface text-ink hover:bg-page',
        disabled && 'pointer-events-none opacity-60',
        'has-focus-visible:ring-3 has-focus-visible:ring-focus-ring',
      )}
    >
      {children}
      <input
        type="file"
        multiple
        accept={ACCEPT}
        disabled={disabled}
        className="sr-only"
        onChange={(event) => {
          const list = [...(event.target.files ?? [])]
          event.target.value = ''
          onFiles(list)
        }}
      />
    </label>
  )
}

function UploadZone({ onFiles, busy }) {
  const [over, setOver] = useState(false)
  return (
    <Card
      className={cn('items-center gap-4 border-2 border-dashed py-12 text-center transition-colors', over ? 'border-focus bg-accent-tint/40' : 'border-line')}
      onDragOver={(event) => {
        event.preventDefault()
        setOver(true)
      }}
      onDragLeave={() => setOver(false)}
      onDrop={(event) => {
        event.preventDefault()
        setOver(false)
        onFiles(event.dataTransfer.files)
      }}
    >
      <span className="flex size-14 items-center justify-center rounded-2xl bg-accent-tint text-accent-ink">
        {busy ? <Spinner size={24} /> : <UploadIcon size={26} />}
      </span>
      <div className="flex max-w-xl flex-col gap-1.5">
        <h2 className="text-lg font-bold">{busy ? 'Reading the plans…' : 'Drop travel plans here'}</h2>
        <p className="text-[0.875rem] text-ink-2">
          Excel (.xlsx) or CSV, several files at once. The usual monthly format works as it is: one sheet per executive, a row per day
          with <b>VISIT DATE</b>, <b>VISIT CITY</b> and <b>NAME OF STORE 1…6</b>, each followed by <b>NEW/ROUTINE</b>.
        </p>
      </div>
      <FilePicker onFiles={onFiles} disabled={busy}>
        <UploadIcon size={18} /> Choose files
      </FilePicker>
      <p className="text-[0.78125rem] text-muted">Nothing is scheduled until you review it and press Schedule.</p>
    </Card>
  )
}

// ---- One plan -------------------------------------------------------------------------------

function PlanCard({ plan, walked, context, people, onPerson, busy, showInclude, included, onInclude, onJump, today }) {
  const [showPast, setShowPast] = useState(false)
  const { counts } = walked
  const booked = useMemo(() => new Set(plan.booked), [plan.booked])
  const guessIds = new Set(plan.guesses.map((person) => person.id))
  const options = [
    ...plan.guesses.map((person) => ({ value: person.id, label: person.name, hint: person.team?.name, group: 'Best matches' })),
    ...people
      .filter((person) => !guessIds.has(person.id))
      .map((person) => ({ value: person.id, label: person.name, hint: person.team?.name, group: plan.guesses.length ? 'Everyone' : undefined })),
  ]
  const pastDays = plan.days.filter((day) => day.when === 'past')
  const shownDays = showPast ? plan.days : plan.days.filter((day) => day.when !== 'past')

  return (
    <Card className={cn('gap-4 p-0 py-0', !included && 'opacity-60')}>
      <header className="flex flex-wrap items-center gap-3 px-5 pt-5">
        {showInclude && <Checkbox checked={included} onChange={(event) => onInclude(event.target.checked)} aria-label={`Include ${plan.employee || 'this plan'}`} />}
        <Avatar name={plan.person?.name ?? plan.employee} userId={plan.person?.id} size="xl" />
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <div className="flex flex-wrap items-center gap-2">
            <SearchSelect
              label="Field executive"
              value={plan.person?.id ?? ''}
              onChange={onPerson}
              options={options}
              placeholder="Pick the executive"
              searchPlaceholder="Find a person"
              disabled={busy}
              minWidth={300}
              aria-invalid={!plan.person}
              wrapperClassName="w-64"
            />
            {plan.employee && <span className="text-[0.8125rem] text-muted">“{plan.employee}” in the sheet</span>}
          </div>
          <span className="truncate text-[0.8125rem] text-muted">
            {plan.fileName}
            {plan.sheet ? ` · sheet “${plan.sheet}”` : ''}
            {plan.from ? ` · ${range(plan.from, plan.to)}` : ''}
          </span>
        </div>
        <div className="flex flex-wrap gap-1.5">
          <Pill tone="lavender">{plural(counts.visits, 'visit')}</Pill>
          {counts.workDays > 0 && <Pill tone="plain" className="ring-1 ring-line">{plural(counts.workDays, 'day')}</Pill>}
          {counts.newStores.size > 0 && <Pill tone="sky">{plural(counts.newStores.size, 'new store')}</Pill>}
          {counts.undecided.size > 0 && <Pill tone="sun">{counts.undecided.size} to pick</Pill>}
        </div>
      </header>
      {!plan.person && (
        <Alert tone="warning" className="mx-5">
          {plan.guesses.length > 0
            ? `“${plan.employee}” could be more than one person. Pick the right executive.`
            : plan.employee
              ? `No field executive in your teams is called “${plan.employee}”. Pick who this plan is for.`
              : 'The sheet doesn’t say whose plan this is. Pick the executive.'}
        </Alert>
      )}

      <div className="overflow-x-auto border-t border-line">
        <table className="w-full min-w-[44rem] text-left text-sm">
          <thead>
            <tr className="text-[0.75rem] font-semibold text-muted">
              <th className="w-36 px-5 py-2.5">Day</th>
              <th className="w-36 px-3 py-2.5">City</th>
              <th className="px-3 py-2.5">Shops</th>
            </tr>
          </thead>
          <tbody>
            {pastDays.length > 0 && (
              <tr className="border-t border-line bg-page/50">
                <td colSpan={3} className="px-5 py-2">
                  <button type="button" onClick={() => setShowPast((value) => !value)} className={cn('flex cursor-pointer items-center gap-1.5 text-[0.8125rem] text-muted hover:text-ink', focusRing)}>
                    <ChevronDownIcon size={16} className={cn('transition-transform', !showPast && '-rotate-90')} />
                    {plural(pastDays.length, 'day')} already passed ({range(pastDays[0].date, pastDays.at(-1).date)}) — not scheduled
                  </button>
                </td>
              </tr>
            )}
            {shownDays.map((day) => (
              <tr key={day.line} className={cn('border-t border-line align-top', (day.off || day.when) && 'bg-page/50 text-muted')}>
                <td className="px-5 py-2.5 font-semibold whitespace-nowrap">
                  {day.date ? (day.date === today ? 'Today' : shortDay(day.date)) : <span className="text-rose-ink">{day.rawDate || 'No date'}</span>}
                  {day.when === 'bad_date' && <div className="text-[0.75rem] font-normal text-rose-ink">Date not readable</div>}
                  {day.when === 'too_far' && <div className="text-[0.75rem] font-normal">Over 90 days ahead</div>}
                </td>
                <td className="px-3 py-2.5">{day.off ?? day.city}</td>
                <td className="px-3 py-2">
                  {day.off ? (
                    <span className="text-[0.8125rem]">Day off</span>
                  ) : (
                    <div className="flex flex-wrap gap-1.5">
                      {day.stops.map((stop, index) => (
                        <StopChip key={index} stop={stop} outcome={stopOutcome(stop, day, { ...context, booked })} onJump={onJump} />
                      ))}
                    </div>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Card>
  )
}

function StopChip({ stop, outcome, onJump }) {
  const newTag = stop.purpose === 'new_shop' && <span className="ml-1 text-[0.625rem] font-bold tracking-wide opacity-70">NEW</span>
  const base = 'inline-flex max-w-72 items-center gap-1 rounded-full px-2.5 py-1 text-[0.78125rem] font-semibold'
  if (outcome.state === 'undecided') {
    return (
      <button type="button" onClick={() => onJump(stop.shop)} title="Pick which shop this is" className={cn(base, 'cursor-pointer bg-sun text-sun-ink hover:ring-2 hover:ring-sun-ink/30', focusRing)}>
        <AlertIcon size={13} className="flex-none" />
        <span className="truncate">{stop.name}</span>
        {newTag}
      </button>
    )
  }
  if (outcome.state === 'skipped') {
    return (
      <span title={outcome.reason} className={cn(base, 'bg-neutral/60 font-medium text-muted')}>
        <span className="truncate line-through">{stop.name}</span>
      </span>
    )
  }
  const isNew = outcome.state === 'new'
  const label = isNew ? stop.name : (outcome.dealer?.name ?? stop.name)
  return (
    <span
      title={isNew ? `New store, not a dealer yet: ${stop.name}${stop.note ? ` · ${stop.note}` : ''}` : `${outcome.dealer?.code ?? ''} ${label} · ${placeLine(outcome.dealer)}${stop.note ? ` · ${stop.note}` : ''}`}
      className={cn(base, isNew ? 'bg-sky text-sky-ink' : 'bg-mint text-mint-ink')}
    >
      {isNew ? <FlagIcon size={13} className="flex-none" /> : <CheckIcon size={13} className="flex-none" />}
      <span className="truncate">{label}</span>
      {newTag}
    </span>
  )
}

// ---- Shops ----------------------------------------------------------------------------------

const SHOP_TABS = [
  { key: 'choose', label: 'Look like a dealer' },
  { key: 'new', label: 'New stores' },
  { key: 'matched', label: 'Matched dealers' },
]

function ShopsPanel({ ref, shops, decisions, onDecide, dealers, dealerById }) {
  const relevant = shops.filter((shop) => shop.visits > 0)
  const counts = Object.fromEntries(SHOP_TABS.map((tab) => [tab.key, { count: relevant.filter((shop) => shop.kind === tab.key).length }]))
  const [tab, setTab] = useState(() => SHOP_TABS.find((item) => counts[item.key].count > 0)?.key ?? 'matched')
  const listRef = useRef(null)

  // Lets a "to pick" chip in a plan jump here and focus that shop's picker.
  useImperativeHandle(ref, () => ({
    show: (key) => {
      const shop = shops.find((item) => item.key === key)
      if (!shop) return
      setTab(shop.kind)
      requestAnimationFrame(() => {
        const row = listRef.current?.querySelector(`[data-shop="${CSS.escape(key)}"]`)
        row?.scrollIntoView({ behavior: 'smooth', block: 'center' })
        row?.querySelector('button[popovertarget]')?.focus({ preventScroll: true })
      })
    },
  }))

  const listed = relevant
    .filter((shop) => shop.kind === tab)
    .sort((a, b) => Number(Boolean(decisions[a.key])) - Number(Boolean(decisions[b.key])) || b.visits - a.visits || a.name.localeCompare(b.name))
  const hidden = shops.length - relevant.length

  return (
    <Card className="gap-4">
      <CardHeader
        title="Shops in these plans"
        subtitle="Every shop is visited by the name written in the plan, and nothing is added to Dealers. Names that match one of our dealers are linked to it. Where a name only looks like a dealer, you can link it with one click, or leave it as written."
      />
      <LeadViewTabs views={SHOP_TABS} value={tab} counts={counts} onChange={setTab} label="Shop groups" small />
      {listed.length === 0 ? (
        <p className="py-6 text-center text-sm text-muted">Nothing here.</p>
      ) : (
        <ul ref={listRef} className="flex flex-col divide-y divide-line rounded-xl border border-line">
          {listed.map((shop) => (
            <ShopRow key={shop.key} shop={shop} value={decisions[shop.key] ?? ''} onChange={(value) => onDecide(shop.key, value)} dealers={dealers} dealerById={dealerById} />
          ))}
        </ul>
      )}
      {hidden > 0 && <p className="text-[0.78125rem] text-muted">{plural(hidden, 'shop')} only on past days {hidden === 1 ? 'is' : 'are'} not shown.</p>}
    </Card>
  )
}

function ShopRow({ shop, value, onChange, dealers, dealerById }) {
  const candidateIds = new Set(shop.candidates.map((candidate) => candidate.id))
  const hint = (dealer) => [dealer.code, placeLine(dealer)].filter(Boolean).join(' · ')
  const options = [
    { value: NEW, label: 'Keep as written (new store)', hint: shop.city, group: 'Choices' },
    { value: SKIP, label: 'Don’t schedule these visits', group: 'Choices' },
    ...shop.candidates.map((dealer) => ({
      value: dealer.id,
      label: dealer.name,
      hint: `${hint(dealer)}${dealer.status === 'inactive' ? ' · inactive' : ''}`,
      keywords: dealer.code,
      group: 'Closest names',
    })),
    ...dealers
      .filter((dealer) => !candidateIds.has(dealer.id))
      .map((dealer) => ({ value: dealer.id, label: dealer.name, hint: hint(dealer), keywords: dealer.code, group: 'All shops' })),
  ]
  const chosen = value && value !== NEW && value !== SKIP ? dealerById.get(value) : null
  // One-click picks for unclear names: shops in the same city first (others only if none).
  const local = shop.candidates.filter((dealer) => dealer.sameCity)
  // Offered while the name is still kept as written (or undecided).
  const quick = shop.kind === 'choose' && (!value || value === NEW) ? (local.length > 0 ? local : shop.candidates).slice(0, 3) : []

  return (
    <li data-shop={shop.key} className={cn('flex flex-wrap items-center gap-3 px-4 py-3', !value && 'bg-sun/30')}>
      <span className={cn('flex size-9 flex-none items-center justify-center rounded-xl', !value ? 'bg-sun text-sun-ink' : value === NEW ? 'bg-sky text-sky-ink' : value === SKIP ? 'bg-neutral text-neutral-ink' : 'bg-mint text-mint-ink')}>
        {!value ? <AlertIcon size={17} /> : value === NEW ? <FlagIcon size={17} /> : value === SKIP ? <CloseIcon size={17} /> : <StoreIcon size={17} />}
      </span>
      <div className="flex min-w-0 flex-1 basis-60 flex-col">
        <span className="truncate font-semibold">{shop.name}</span>
        <span className="truncate text-[0.78125rem] text-muted">
          {shop.city || 'No city'} · {plural(shop.visits, 'visit')}
          {shop.aliases.length > 0 && ` · also written “${shop.aliases.join('”, “')}”`}
        </span>
        {quick.length > 0 && (
          <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
            <span className="text-[0.75rem] text-muted">{value === NEW ? 'Kept as written. Is it one of these dealers?' : 'Is it one of these dealers?'}</span>
            {quick.map((dealer) => (
              <button
                key={dealer.id}
                type="button"
                onClick={() => onChange(dealer.id)}
                className={cn('cursor-pointer rounded-full border border-line bg-surface px-2.5 py-1 text-[0.75rem] font-semibold hover:border-focus', focusRing)}
              >
                {dealer.name} <span className="font-normal text-muted">· {hint(dealer)}</span>
              </button>
            ))}
            {!value && (
              <button
                type="button"
                onClick={() => onChange(NEW)}
                className={cn('inline-flex cursor-pointer items-center gap-1 rounded-full border border-dashed border-sky-ink/40 bg-surface px-2.5 py-1 text-[0.75rem] font-semibold text-sky-ink hover:border-sky-ink', focusRing)}
              >
                <FlagIcon size={12} /> Not a dealer
              </button>
            )}
          </div>
        )}
        {chosen && shop.kind !== 'matched' && <span className="mt-0.5 truncate text-[0.75rem] text-mint-ink">→ {chosen.name} · {hint(chosen)}</span>}
      </div>
      <SearchSelect
        label={`Shop for ${shop.name}`}
        value={value}
        onChange={onChange}
        options={options}
        placeholder="Pick a shop"
        searchPlaceholder="Find a shop by name or code"
        minWidth={340}
        highlight={!value}
        wrapperClassName="w-72"
      />
    </li>
  )
}

// ---- After scheduling -----------------------------------------------------------------------

function ScheduledCard({ result, onClose }) {
  return (
    <Card className="gap-3 border-mint-ink/20">
      <div className="flex items-start gap-3">
        <span className="flex size-10 flex-none items-center justify-center rounded-xl bg-mint text-mint-ink">
          <CheckCircleIcon size={20} />
        </span>
        <div className="flex flex-1 flex-col gap-0.5">
          <h2 className="font-bold">
            {plural(result.created, 'visit')} scheduled{result.newStores ? ` · ${plural(result.newStores, 'new store')}` : ''}
          </h2>
          <span className="text-[0.8125rem] text-muted">Each executive got a notification and sees the visits in My day.</span>
        </div>
        <Button variant="ghost" size="sm" onClick={onClose} aria-label="Close">
          <CloseIcon size={16} />
        </Button>
      </div>
      <ul className="flex flex-col divide-y divide-line rounded-xl border border-line text-sm">
        {result.plans.map((entry, index) => {
          const skipped = [
            entry.skipped.duplicate && `${entry.skipped.duplicate} already scheduled`,
            entry.skipped.inactive && `${entry.skipped.inactive} inactive shop`,
            entry.skipped.past && `${entry.skipped.past} past`,
            entry.skipped.tooFar && `${entry.skipped.tooFar} too far ahead`,
          ].filter(Boolean)
          return (
            <li key={entry.id ?? `${entry.person.id}-${index}`} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-2.5">
              <span className="font-semibold">{entry.person.name}</span>
              <span className="text-muted">
                {plural(entry.created, 'visit')}
                {entry.from ? ` · ${range(entry.from, entry.to)}` : ''}
                {skipped.length ? ` · skipped: ${skipped.join(', ')}` : ''}
              </span>
              {entry.from && (
                <ButtonLink to={`/visits?view=week&day=${entry.from}&person=${entry.person.id}`} variant="ghost" size="sm" className="ml-auto">
                  See visits
                </ButtonLink>
              )}
            </li>
          )
        })}
      </ul>
    </Card>
  )
}
