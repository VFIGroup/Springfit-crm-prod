import { useId, useState } from 'react'
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import {
  useAddAiCredit,
  useAiCredit,
  useAiUsage,
  useRemoveAiCredit,
  useSaveAiSettings,
} from '../../api/whatsapp'
import { AlertIcon, CheckCircleIcon, ClockIcon, ExternalLinkIcon, PlusIcon, TrashIcon } from '../../components/icons'
import { useConfirm } from '../../components/confirm/useConfirm'
import { useToast } from '../../components/toast/useToast'
import { Button } from '../../components/ui/Button'
import { Card, CardHeader } from '../../components/ui/Card'
import { Dialog } from '../../components/ui/Dialog'
import { FormField } from '../../components/ui/FormField'
import { Input } from '../../components/ui/Input'
import { Pill } from '../../components/ui/Pill'
import { Select } from '../../components/ui/Select'
import { Skeleton } from '../../components/ui/Skeleton'
import { formatDate, formatDateTime } from '../../lib/format'
import { CHART } from '../people/ProfileCharts'

// ---- Number and date formats ----

const inr = (value) => {
  const number = Number(value ?? 0)
  const digits = number >= 100 ? 0 : 2
  return `₹${number.toLocaleString('en-IN', { minimumFractionDigits: digits, maximumFractionDigits: digits })}`
}
const usd = (value) =>
  `$${Number(value ?? 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
const count = (value) => Number(value ?? 0).toLocaleString('en-IN')
const dayFormat = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', timeZone: 'Asia/Kolkata' })
const dayLong = new Intl.DateTimeFormat('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'Asia/Kolkata' })
// The API's days are India dates ("2026-12-17").
const atNoon = (day) => new Date(`${day}T12:00:00+05:30`)
const todayInIndia = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date())

const PERIODS = [
  { days: 7, label: 'Last 7 days' },
  { days: 30, label: 'Last 30 days' },
  { days: 90, label: 'Last 90 days' },
]

const LEVELS = {
  unset: { label: 'Not tracked yet', tone: 'neutral', icon: ClockIcon },
  ok: { label: 'OK', tone: 'mint', icon: CheckCircleIcon },
  low: { label: 'Running low', tone: 'sun', icon: AlertIcon },
  critical: { label: 'Almost gone', tone: 'peach', icon: AlertIcon },
  empty: { label: 'Out of credit', tone: 'rose', icon: AlertIcon },
}

// ---- Credit ----

/** Add credit (a top-up) or match what the provider's console shows now (a sync). */
function CreditDialog({ provider, type, usdToInr, onClose }) {
  const add = useAddAiCredit()
  const toast = useToast()
  const id = useId()
  const [amount, setAmount] = useState('')
  const [date, setDate] = useState(todayInIndia)
  const [note, setNote] = useState('')
  const [error, setError] = useState('')
  const topup = type === 'topup'
  const parsed = Number(amount)

  async function submit(event) {
    event.preventDefault()
    setError('')
    if (amount.trim() === '' || !Number.isFinite(parsed) || parsed < 0 || (topup && parsed <= 0)) {
      setError(topup ? 'Enter the amount you added, more than $0.' : 'Enter the balance the console shows (it can be $0).')
      return
    }
    try {
      await add.mutateAsync({
        provider: provider.provider,
        type,
        amountUsd: parsed,
        // Today: leave it to the server (the exact moment); another day: that day.
        ...(date && date !== todayInIndia() && { at: atNoon(date).toISOString() }),
        ...(note.trim() && { note: note.trim() }),
      })
      toast.success(topup ? 'Credit added' : 'Balance matched to the console')
      onClose()
    } catch (failure) {
      setError(failure.message)
    }
  }

  return (
    <Dialog
      open
      onClose={onClose}
      busy={add.isPending}
      dismissOnBackdrop={false}
      title={topup ? `Add ${provider.label} credit` : `Match the ${provider.label} console balance`}
      description={
        topup
          ? 'Record credit you bought, so the CRM can work out what is left.'
          : 'Type the balance your provider’s console shows right now. The estimate starts again from it, which removes any drift.'
      }
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={add.isPending}>
            Cancel
          </Button>
          <Button type="submit" form={`${id}-form`} loading={add.isPending}>
            {topup ? 'Add credit' : 'Match balance'}
          </Button>
        </>
      }
    >
      <form id={`${id}-form`} onSubmit={submit} noValidate className="flex flex-col gap-4">
        {error && <p role="alert" className="rounded-control bg-rose px-3.5 py-2.5 text-[0.84375rem] font-medium text-rose-ink">{error}</p>}
        <FormField
          id={`${id}-amount`}
          label={topup ? 'Amount added (US dollars)' : 'Balance shown in the console (US dollars)'}
          hint={Number.isFinite(parsed) && parsed > 0 ? `About ${inr(parsed * usdToInr)}` : topup ? 'As charged, for example 10' : 'For example 7.35'}
        >
          <Input
            id={`${id}-amount`}
            type="number"
            inputMode="decimal"
            min="0"
            step="0.01"
            value={amount}
            onChange={(event) => setAmount(event.target.value)}
            data-autofocus
          />
        </FormField>
        <FormField id={`${id}-date`} label={topup ? 'Date added' : 'Date read'}>
          <Input id={`${id}-date`} type="date" max={todayInIndia()} value={date} onChange={(event) => setDate(event.target.value)} />
        </FormField>
        <FormField id={`${id}-note`} label="Note (optional)">
          <Input id={`${id}-note`} maxLength={200} value={note} onChange={(event) => setNote(event.target.value)} placeholder="e.g. Card payment" />
        </FormField>
      </form>
    </Dialog>
  )
}

function Stat({ label, children }) {
  return (
    <div className="flex min-w-0 flex-col gap-0.5">
      <span className="text-[0.71875rem] font-semibold text-muted">{label}</span>
      <span className="text-[0.90625rem] font-semibold text-ink tabular-nums">{children}</span>
    </div>
  )
}

function CreditCard({ provider, usdToInr, onDialog }) {
  const look = LEVELS[provider.level] ?? LEVELS.unset
  const Icon = look.icon
  const total = (provider.baseUsd ?? 0) + (provider.addedUsd ?? 0)
  const left = total > 0 ? Math.max(0, Math.min(1, provider.balanceUsd / total)) : 0

  return (
    <Card className="gap-4 py-5">
      <CardHeader
        title={`${provider.label} credit`}
        subtitle={provider.hasKey ? undefined : 'No API key on the server for this provider'}
        action={
          <Pill tone={look.tone} className="gap-1.5">
            <Icon size={13} />
            {look.label}
          </Pill>
        }
      />
      {!provider.configured ? (
        <p className="text-[0.84375rem] leading-relaxed text-ink-2">
          {provider.label} doesn’t tell apps how much credit is left, so the CRM estimates it: the credit you record, minus
          what the AI uses. Record what you bought to start.
        </p>
      ) : (
        <>
          <div className="flex flex-wrap items-end gap-x-6 gap-y-2">
            <div className="flex flex-col">
              <span className="text-[0.75rem] font-semibold text-muted">Estimated credit left</span>
              <span className="text-[2.25rem] leading-tight font-bold tracking-tight text-ink tabular-nums">{inr(provider.balanceInr)}</span>
              <span className="text-[0.8125rem] text-muted tabular-nums">about {usd(provider.balanceUsd)}</span>
            </div>
            <div className="grid flex-1 grid-cols-2 gap-x-6 gap-y-3 sm:grid-cols-4">
              <Stat label={provider.baseAt ? `Console balance, ${formatDate(provider.baseAt)}` : 'Credit added'}>
                {usd(provider.baseAt ? provider.baseUsd : provider.addedUsd)}
              </Stat>
              <Stat label={provider.baseAt ? 'Added since' : 'Used so far'}>
                {provider.baseAt ? usd(provider.addedUsd) : usd(provider.spentUsd)}
              </Stat>
              <Stat label={provider.baseAt ? 'Used since' : 'Pace a day'}>
                {provider.baseAt ? usd(provider.spentUsd) : inr(provider.burnPerDayInr)}
              </Stat>
              <Stat label="Days left at this pace">{typeof provider.daysLeft === 'number' ? `about ${provider.daysLeft}` : '—'}</Stat>
            </div>
          </div>
          <div>
            <div
              className="h-2 overflow-hidden rounded-full bg-line-soft"
              role="img"
              aria-label={`${Math.round(left * 100)}% of the recorded credit is left`}
            >
              <div className="h-full rounded-full" style={{ width: `${left * 100}%`, background: CHART.primary }} />
            </div>
            <p className="mt-1.5 text-[0.71875rem] text-muted">{Math.round(left * 100)}% of the credit recorded is left</p>
          </div>
        </>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" className="gap-1.5" onClick={() => onDialog({ provider, type: 'topup', usdToInr })}>
          <PlusIcon size={15} />
          Add credit
        </Button>
        <Button size="sm" variant="secondary" onClick={() => onDialog({ provider, type: 'sync', usdToInr })}>
          Match the console balance
        </Button>
        <a
          href={provider.billingLink}
          target="_blank"
          rel="noreferrer"
          className="ml-auto inline-flex items-center gap-1.5 text-[0.8125rem] font-semibold text-accent-ink hover:underline"
        >
          Open {provider.label} billing
          <ExternalLinkIcon size={14} />
        </a>
      </div>
      <p className="text-[0.75rem] leading-relaxed text-muted">
        An estimate: costs are worked out from the price list, so it can drift a little. Match the console balance now and then
        to keep it right.
      </p>
    </Card>
  )
}

/** When Developers and Super Admins get emailed. */
function WarningSetting({ lowBalanceUsd, usdToInr }) {
  const save = useSaveAiSettings()
  const toast = useToast()
  const id = useId()
  const [value, setValue] = useState(String(lowBalanceUsd))
  const parsed = Number(value)
  const valid = Number.isFinite(parsed) && parsed >= 0.5
  const changed = valid && parsed !== lowBalanceUsd

  async function submit(event) {
    event.preventDefault()
    try {
      await save.mutateAsync({ lowBalanceUsd: parsed })
      toast.success('Warning amount saved')
    } catch (error) {
      toast.error("Couldn't save", error.message)
    }
  }

  return (
    <Card className="gap-3 py-5">
      <CardHeader title="Low-credit emails" />
      <p className="text-[0.84375rem] leading-relaxed text-ink-2">
        Developers and Super Admins get an email when the estimated credit falls to this amount, again at a third of it, and when
        it runs out. While credit is short and the AI is on, a reminder goes out once a day. If the provider itself says the credit
        has run out, the email goes straight away.
      </p>
      <form onSubmit={submit} className="flex flex-wrap items-end gap-3">
        <FormField
          id={`${id}-low`}
          label="Email me when credit falls to (US dollars)"
          hint={valid ? `About ${inr(parsed * usdToInr)}` : 'At least $0.50'}
        >
          <Input
            id={`${id}-low`}
            type="number"
            inputMode="decimal"
            min="0.5"
            step="0.5"
            value={value}
            onChange={(event) => setValue(event.target.value)}
            className="w-40"
          />
        </FormField>
        <Button type="submit" variant="secondary" loading={save.isPending} disabled={!changed}>
          Save
        </Button>
      </form>
    </Card>
  )
}

function CreditHistory({ history, providers }) {
  const remove = useRemoveAiCredit()
  const confirm = useConfirm()
  const toast = useToast()
  if (history.length === 0) return null
  const label = (provider) => providers.find((item) => item.provider === provider)?.label ?? provider

  async function askRemove(entry) {
    const done = await confirm({
      title: 'Remove this entry?',
      body: `${entry.type === 'topup' ? 'Credit added' : 'Console balance'}: ${usd(entry.amountUsd)} on ${formatDate(entry.at)}. The estimate is worked out again without it.`,
      confirmLabel: 'Remove',
      tone: 'danger',
      action: () => remove.mutateAsync(entry.id),
    })
    if (done) toast.success('Entry removed')
  }

  return (
    <Card className="gap-3 py-5">
      <CardHeader title="Credit recorded" subtitle="Newest first" />
      <div className="overflow-x-auto">
        <table className="w-full min-w-[34rem] text-left text-[0.84375rem]">
          <caption className="sr-only">Credit recorded</caption>
          <thead className="text-[0.71875rem] font-semibold tracking-wide text-muted uppercase">
            <tr className="border-b border-line">
              <th className="py-2 pr-3">Date</th>
              <th className="px-3 py-2">Provider</th>
              <th className="px-3 py-2">What</th>
              <th className="px-3 py-2 text-right">Amount</th>
              <th className="px-3 py-2">By</th>
              <th className="py-2 pl-3">
                <span className="sr-only">Remove</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {history.map((entry) => (
              <tr key={entry.id} className="border-b border-line-soft">
                <td className="py-2.5 pr-3 whitespace-nowrap">{formatDate(entry.at)}</td>
                <td className="px-3 py-2.5">{label(entry.provider)}</td>
                <td className="px-3 py-2.5">
                  {entry.type === 'topup' ? 'Credit added' : 'Console balance'}
                  {entry.note && <span className="block text-[0.75rem] text-muted">{entry.note}</span>}
                </td>
                <td className="px-3 py-2.5 text-right font-semibold tabular-nums">
                  {usd(entry.amountUsd)}
                  <span className="block text-[0.71875rem] font-normal text-muted">{inr(entry.amountInr)}</span>
                </td>
                <td className="px-3 py-2.5 text-muted">{entry.by ?? '—'}</td>
                <td className="py-2.5 pl-3 text-right">
                  <button
                    type="button"
                    onClick={() => askRemove(entry)}
                    aria-label={`Remove the entry of ${usd(entry.amountUsd)} on ${formatDate(entry.at)}`}
                    className="cursor-pointer rounded-lg p-1.5 text-muted transition-colors hover:bg-rose hover:text-rose-ink"
                  >
                    <TrashIcon size={16} />
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Card>
  )
}

// ---- Usage ----

function Tile({ label, value, hint }) {
  return (
    <div className="flex min-w-0 flex-col gap-1 rounded-card border border-line bg-surface px-4.5 py-4 shadow-card">
      <span className="truncate text-[0.75rem] font-semibold text-muted">{label}</span>
      <span className="text-[1.75rem] leading-tight font-bold tracking-tight text-ink tabular-nums">{value}</span>
      {hint && <span className="truncate text-xs text-muted">{hint}</span>}
    </div>
  )
}

function DayTooltip({ active, payload }) {
  if (!active || !payload?.length) return null
  const row = payload[0].payload
  return (
    <div className="min-w-44 rounded-lg border border-line bg-surface px-3 py-2.5 text-[0.75rem] shadow-card">
      <p className="mb-1.5 font-semibold text-ink">{dayLong.format(atNoon(row.day))}</p>
      <div className="flex items-center gap-2 py-0.5">
        <span className="h-0.5 w-3 rounded-full" style={{ background: CHART.primary }} />
        <span className="flex-1 text-muted">Cost</span>
        <span className="font-semibold text-ink tabular-nums">{inr(row.costInr)}</span>
      </div>
      <div className="flex items-center gap-2 py-0.5">
        <span className="w-3" />
        <span className="flex-1 text-muted">Runs</span>
        <span className="font-semibold text-ink tabular-nums">{count(row.runs)}</span>
      </div>
      <div className="flex items-center gap-2 py-0.5">
        <span className="w-3" />
        <span className="flex-1 text-muted">Tokens</span>
        <span className="font-semibold text-ink tabular-nums">
          {count(row.tokensIn)} in · {count(row.tokensOut)} out
        </span>
      </div>
    </div>
  )
}

/** Cost per day: one series, so no legend; the table below carries every exact figure. */
function DailyCostChart({ rows }) {
  const [asTable, setAsTable] = useState(false)
  const data = rows.map((row) => ({ ...row, label: dayFormat.format(atNoon(row.day)) }))
  const empty = rows.every((row) => row.runs === 0)

  return (
    <Card className="gap-3 py-5">
      <CardHeader
        title="Cost per day"
        subtitle="Estimated, in rupees"
        action={
          <button
            type="button"
            onClick={() => setAsTable((value) => !value)}
            aria-pressed={asTable}
            className="cursor-pointer rounded-lg px-2.5 py-1.5 text-[0.78125rem] font-semibold text-accent-ink hover:bg-accent-tint"
          >
            {asTable ? 'Show the chart' : 'Show as a table'}
          </button>
        }
      />
      {empty ? (
        <p className="py-10 text-center text-[0.84375rem] text-muted">No AI activity in this period yet.</p>
      ) : asTable ? (
        <div className="max-h-80 overflow-auto">
          <table className="w-full text-left text-[0.84375rem]">
            <caption className="sr-only">AI cost per day</caption>
            <thead className="sticky top-0 bg-surface text-[0.71875rem] font-semibold tracking-wide text-muted uppercase">
              <tr className="border-b border-line">
                <th className="py-2 pr-3">Day</th>
                <th className="px-3 py-2 text-right">Runs</th>
                <th className="px-3 py-2 text-right">Tokens in</th>
                <th className="px-3 py-2 text-right">Tokens out</th>
                <th className="py-2 pl-3 text-right">Cost</th>
              </tr>
            </thead>
            <tbody>
              {[...rows].reverse().map((row) => (
                <tr key={row.day} className="border-b border-line-soft">
                  <td className="py-2 pr-3 whitespace-nowrap">{dayLong.format(atNoon(row.day))}</td>
                  <td className="px-3 py-2 text-right tabular-nums">{count(row.runs)}</td>
                  <td className="px-3 py-2 text-right tabular-nums">{count(row.tokensIn)}</td>
                  <td className="px-3 py-2 text-right tabular-nums">{count(row.tokensOut)}</td>
                  <td className="py-2 pl-3 text-right font-semibold tabular-nums">{inr(row.costInr)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="h-64" role="img" aria-label="Bar chart of the AI's estimated cost for each day">
          <ResponsiveContainer width="100%" height="100%">
            <BarChart data={data} barCategoryGap="22%" margin={{ top: 8, right: 4, left: -12, bottom: 0 }}>
              <CartesianGrid vertical={false} stroke={CHART.grid} />
              <XAxis
                dataKey="label"
                tickLine={false}
                axisLine={{ stroke: CHART.grid }}
                tick={{ fill: CHART.axis, fontSize: 11 }}
                interval={data.length > 14 ? Math.ceil(data.length / 10) - 1 : 0}
                tickMargin={8}
              />
              <YAxis
                tickLine={false}
                axisLine={false}
                tick={{ fill: CHART.axis, fontSize: 11 }}
                tickFormatter={(value) => `₹${value}`}
                allowDecimals
              />
              <Tooltip cursor={{ fill: 'rgba(75, 91, 160, 0.06)' }} content={<DayTooltip />} />
              <Bar dataKey="costInr" name="Cost" fill={CHART.primary} radius={[4, 4, 0, 0]} maxBarSize={22} animationDuration={600} />
            </BarChart>
          </ResponsiveContainer>
        </div>
      )}
    </Card>
  )
}

/** A ranked table with a thin share-of-cost bar under each name. */
function BreakdownTable({ title, subtitle, nameHeader, rows }) {
  const total = rows.reduce((sum, row) => sum + row.costUsd, 0)
  return (
    <Card className="gap-3 py-5">
      <CardHeader title={title} subtitle={subtitle} />
      {rows.length === 0 ? (
        <p className="py-6 text-center text-[0.84375rem] text-muted">Nothing yet in this period.</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[26rem] text-left text-[0.84375rem]">
            <caption className="sr-only">{title}</caption>
            <thead className="text-[0.71875rem] font-semibold tracking-wide text-muted uppercase">
              <tr className="border-b border-line">
                <th className="py-2 pr-3">{nameHeader}</th>
                <th className="px-3 py-2 text-right">Runs</th>
                <th className="px-3 py-2 text-right">Tokens in</th>
                <th className="px-3 py-2 text-right">Tokens out</th>
                <th className="py-2 pl-3 text-right">Cost</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.key || row.label} className="border-b border-line-soft align-top">
                  <td className="py-2.5 pr-3">
                    <span className="font-semibold text-ink">{row.label}</span>
                    <div className="mt-1.5 h-1 w-full max-w-40 overflow-hidden rounded-full bg-line-soft" aria-hidden="true">
                      <div
                        className="h-full rounded-full"
                        style={{ width: `${total > 0 ? (row.costUsd / total) * 100 : 0}%`, background: CHART.primary }}
                      />
                    </div>
                  </td>
                  <td className="px-3 py-2.5 text-right tabular-nums">{count(row.runs)}</td>
                  <td className="px-3 py-2.5 text-right tabular-nums">{count(row.tokensIn)}</td>
                  <td className="px-3 py-2.5 text-right tabular-nums">{count(row.tokensOut)}</td>
                  <td className="py-2.5 pl-3 text-right font-semibold tabular-nums">{inr(row.costInr)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Card>
  )
}

function ResultPill({ run }) {
  if (run.error) {
    return (
      <Pill tone="rose" size="sm" title={run.error}>
        Error
      </Pill>
    )
  }
  if (run.handedOver) return <Pill tone="peach" size="sm">Handed over</Pill>
  if (run.replied) return <Pill tone="mint" size="sm">Replied</Pill>
  return <Pill tone="neutral" size="sm">No reply needed</Pill>
}

function RecentRuns({ runs }) {
  return (
    <Card className="gap-3 py-5">
      <CardHeader title="Recent AI runs" subtitle="The last 30, newest first. No messages or phone numbers are shown." />
      {runs.length === 0 ? (
        <p className="py-6 text-center text-[0.84375rem] text-muted">The AI hasn’t run yet.</p>
      ) : (
        <div className="max-h-[26rem] overflow-auto">
          <table className="w-full min-w-[52rem] text-left text-[0.84375rem]">
            <caption className="sr-only">Recent AI runs</caption>
            <thead className="sticky top-0 bg-surface text-[0.71875rem] font-semibold tracking-wide text-muted uppercase">
              <tr className="border-b border-line">
                <th className="py-2 pr-3">When</th>
                <th className="px-3 py-2">What</th>
                <th className="px-3 py-2">Brand</th>
                <th className="px-3 py-2">Model</th>
                <th className="px-3 py-2">Started by</th>
                <th className="px-3 py-2">Result</th>
                <th className="px-3 py-2 text-right">Tokens in / out</th>
                <th className="px-3 py-2 text-right">Time</th>
                <th className="py-2 pl-3 text-right">Cost</th>
              </tr>
            </thead>
            <tbody>
              {runs.map((run) => (
                <tr key={run.id} className="border-b border-line-soft">
                  <td className="py-2 pr-3 whitespace-nowrap text-muted">{formatDateTime(run.at)}</td>
                  <td className="px-3 py-2">{run.purpose}</td>
                  <td className="px-3 py-2">{run.brand}</td>
                  <td className="px-3 py-2 whitespace-nowrap">{run.model}</td>
                  <td className="px-3 py-2 text-muted">{run.by ?? 'Automatic'}</td>
                  <td className="px-3 py-2">
                    <ResultPill run={run} />
                  </td>
                  <td className="px-3 py-2 text-right whitespace-nowrap tabular-nums">
                    {count(run.tokensIn)} / {count(run.tokensOut)}
                  </td>
                  <td className="px-3 py-2 text-right whitespace-nowrap text-muted tabular-nums">{run.seconds ? `${run.seconds} s` : '—'}</td>
                  <td className="py-2 pl-3 text-right font-semibold tabular-nums">{inr(run.costInr)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Card>
  )
}

// ---- The tab ----

/** WhatsApp → AI assistant → Usage & credit: what the AI costs, and how much credit is left. */
export function AiUsageTab() {
  const [days, setDays] = useState(30)
  const usage = useAiUsage(days)
  const credit = useAiCredit()
  const [dialog, setDialog] = useState(null)
  const periodLabel = PERIODS.find((period) => period.days === days)?.label.toLowerCase() ?? `last ${days} days`
  const report = usage.data

  return (
    <div className="flex flex-col gap-5">
      {/* Credit */}
      {credit.isPending && <Skeleton className="h-60 w-full rounded-section" />}
      {credit.isError && <p className="text-[0.875rem] text-rose-ink">Couldn't load the credit: {credit.error.message}</p>}
      {credit.data && (
        <>
          <div className="grid gap-4 xl:grid-cols-2">
            {credit.data.providers.map((provider) => (
              <CreditCard key={provider.provider} provider={provider} usdToInr={credit.data.usdToInr} onDialog={setDialog} />
            ))}
            <WarningSetting key={credit.data.lowBalanceUsd} lowBalanceUsd={credit.data.lowBalanceUsd} usdToInr={credit.data.usdToInr} />
          </div>
        </>
      )}

      {/* Usage */}
      <div className="flex flex-wrap items-end justify-between gap-3 pt-2">
        <div className="flex flex-col gap-1">
          <h2 className="text-[1.125rem] font-bold">What the AI has used</h2>
          <p className="text-[0.8125rem] text-muted">
            Tokens and estimated cost of every AI run: auto-replies, staff suggestions and tests. About ₹{report?.usdToInr ?? 85} to the dollar.
          </p>
        </div>
        <Select variant="filter" value={days} onChange={(event) => setDays(Number(event.target.value))} aria-label="Period" className="h-9">
          {PERIODS.map((period) => (
            <option key={period.days} value={period.days}>
              {period.label}
            </option>
          ))}
        </Select>
      </div>

      {usage.isPending && <Skeleton className="h-96 w-full rounded-section" />}
      {usage.isError && <p className="text-[0.875rem] text-rose-ink">Couldn't load the usage: {usage.error.message}</p>}
      {report && (
        <>
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <Tile label="Today" value={inr(report.totals.today.costInr)} hint={`${count(report.totals.today.runs)} runs`} />
            <Tile label="Last 7 days" value={inr(report.totals.week.costInr)} hint={`${count(report.totals.week.runs)} runs`} />
            <Tile
              label={`Cost, ${periodLabel}`}
              value={inr(report.totals.period.costInr)}
              hint={`${usd(report.totals.period.costUsd)} · ${count(report.totals.period.runs)} runs`}
            />
            <Tile
              label={`Tokens, ${periodLabel}`}
              value={count(report.totals.period.tokensIn + report.totals.period.tokensOut)}
              hint={`${count(report.totals.period.tokensIn)} read · ${count(report.totals.period.tokensOut)} written`}
            />
          </div>
          {report.totals.period.runs > 0 && (
            <p className="-mt-2 text-[0.78125rem] text-muted">
              {Math.round(report.totals.period.cachedShare * 100)}% of what the AI read came from the cache, which is billed at a
              fraction of the price.{report.totals.period.errors > 0 && ` ${count(report.totals.period.errors)} runs failed (they cost nothing).`}
            </p>
          )}
          <DailyCostChart rows={report.byDay} />
          <div className="grid gap-4 xl:grid-cols-2">
            <BreakdownTable title="By purpose" nameHeader="What" rows={report.byPurpose} />
            <BreakdownTable title="By brand" nameHeader="Brand" rows={report.byBrand} />
            <BreakdownTable title="By model" nameHeader="Model" rows={report.byModel} />
            <BreakdownTable
              title="Who started it"
              subtitle="Staff who asked for a suggestion or ran a test; auto-replies have no person"
              nameHeader="Person"
              rows={report.byPerson}
            />
          </div>
          <RecentRuns runs={report.recent} />
        </>
      )}

      {credit.data && <CreditHistory history={credit.data.history} providers={credit.data.providers} />}
      {dialog && <CreditDialog {...dialog} onClose={() => setDialog(null)} />}
    </div>
  )
}
