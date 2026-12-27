import { useState } from 'react'
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import { downloadTemplateAnalytics, useMetaReportedCosts, useTemplateAnalytics } from '../../api/whatsapp'
import { ChartIcon, DownloadIcon } from '../../components/icons'
import { useToast } from '../../components/toast/useToast'
import { Alert } from '../../components/ui/Alert'
import { Button } from '../../components/ui/Button'
import { Card } from '../../components/ui/Card'
import { Checkbox } from '../../components/ui/Checkbox'
import { EmptyState } from '../../components/ui/EmptyState'
import { Input } from '../../components/ui/Input'
import { Pill } from '../../components/ui/Pill'
import { Select } from '../../components/ui/Select'
import { Skeleton } from '../../components/ui/Skeleton'
import { CATEGORY_LABELS, CATEGORY_TONES } from '../../components/whatsapp/template-labels'
import { saveFile } from '../../lib/api'
import { cn } from '../../lib/cn'
import { formatDateTime } from '../../lib/format'
import { CHART, useChartMotion } from '../dashboard/chartTheme'
import { ChartTooltipBox } from '../dashboard/charts'
import { knownSum } from './campaigns/campaignFormat'

// WhatsApp → Templates → Analytics: what the CRM's own template messages did (counted from the
// CRM's messages and their ticks; Meta's analytics are not switched on).

const RANGES = [
  { key: '7', label: 'Last 7 days' },
  { key: '30', label: 'Last 30 days' },
  { key: '90', label: 'Last 90 days' },
  { key: 'custom', label: 'Custom dates' },
]
const ORIGIN_LABELS = { chat: 'Chats', campaign: 'Campaigns', automation: 'Automations' }
const isoDay = (date) => date.toISOString().slice(0, 10)
const daysBefore = (day, n) => isoDay(new Date(Date.parse(`${day}T00:00:00Z`) - n * 24 * 60 * 60 * 1000))
const count = (value) => new Intl.NumberFormat('en-IN').format(value ?? 0)
const percent = (value) => (value === null || value === undefined ? '—' : `${value}%`)
// An amount nobody knows is a dash, never ₹0.
const money = (value) =>
  value === null || value === undefined ? '—' : `₹${new Intl.NumberFormat('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(value)}`
const missing = (n) => (n > 0 ? ` ${count(n)} without a known rate ${n === 1 ? 'is' : 'are'} not in the sum.` : '')
const META_REASONS = {
  not_reported: 'Meta doesn’t give an amount for this account.',
  currency: 'The account isn’t billed in rupees.',
  not_configured: 'No WhatsApp account of its own.',
  failed: 'Meta couldn’t be asked just now.',
}

/** The value and note of "Reported by Meta": never ₹0 for an amount Meta didn't give. */
function metaTile({ data, isPending, isError }) {
  if (isPending) return { value: '…', note: 'Asking Meta' }
  if (isError) return { value: 'Not available', note: 'Meta couldn’t be asked just now.' }
  if (data.total !== null) return { value: money(data.total), note: 'Whole account, replies and tests too. Approximate, before GST.' }
  const failed = data.brands.filter((item) => !item.available)
  return {
    value: 'Not available',
    note: data.brands.length > 1 ? `No amount for ${failed.map((item) => item.brandLabel).join(', ')}.` : (META_REASONS[failed[0]?.reason] ?? META_REASONS.not_reported),
  }
}

const dayLabel = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' })
const dayTitle = new Intl.DateTimeFormat('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' })

function Tile({ label, value, note }) {
  return (
    <Card className="flex flex-col gap-1 p-4">
      <span className="text-[0.78125rem] font-semibold text-muted">{label}</span>
      <span className="text-2xl font-bold tracking-tight tabular-nums">{value}</span>
      {note && <span className="text-[0.75rem] text-muted">{note}</span>}
    </Card>
  )
}

function DayTooltip({ active, payload }) {
  if (!active || !payload?.length) return null
  const day = payload[0].payload
  return (
    <ChartTooltipBox
      title={dayTitle.format(new Date(`${day.date}T00:00:00Z`))}
      rows={[
        { label: 'Sent', value: count(day.sent), color: CHART.series[0] },
        { label: 'Delivered', value: count(day.delivered) },
        { label: 'Read', value: count(day.read) },
        { label: 'Failed', value: count(day.failed) },
      ]}
    />
  )
}

export function TemplateAnalytics({ brand, brandLabel }) {
  const toast = useToast()
  const motion = useChartMotion()
  const [range, setRange] = useState('30')
  const [today] = useState(() => isoDay(new Date()))
  const [custom, setCustom] = useState(() => ({ from: daysBefore(today, 29), to: today }))
  const [allBrands, setAllBrands] = useState(false)
  const [origin, setOrigin] = useState('')
  const [exporting, setExporting] = useState(false)
  const period = range === 'custom' ? custom : { from: daysBefore(today, Number(range) - 1), to: today }
  const filters = { ...(allBrands ? {} : { brand }), ...period, ...(origin && { origin }) }
  const report = useTemplateAnalytics(filters)
  const data = report.data
  const reported = metaTile(useMetaReportedCosts({ ...(allBrands ? {} : { brand }), ...period }))

  async function onExport() {
    setExporting(true)
    try {
      const { blob, filename } = await downloadTemplateAnalytics(filters)
      saveFile(blob, filename)
    } catch (error) {
      toast.error('Couldn’t export the report', error.message)
    } finally {
      setExporting(false)
    }
  }

  return (
    <section aria-label="Template analytics" className="flex flex-col gap-4">
      <div className="flex flex-wrap items-end gap-2.5">
        <Select aria-label="Period" value={range} onChange={(event) => setRange(event.target.value)} wrapperClassName="w-full sm:w-auto">
          {RANGES.map((item) => (
            <option key={item.key} value={item.key}>
              {item.label}
            </option>
          ))}
        </Select>
        {range === 'custom' && (
          <>
            <Input type="date" aria-label="From" value={custom.from} max={custom.to} onChange={(event) => setCustom((c) => ({ ...c, from: event.target.value }))} className="w-full sm:w-44" />
            <Input type="date" aria-label="To" value={custom.to} min={custom.from} onChange={(event) => setCustom((c) => ({ ...c, to: event.target.value }))} className="w-full sm:w-44" />
          </>
        )}
        <Select aria-label="Sent from" value={origin} onChange={(event) => setOrigin(event.target.value)} wrapperClassName="w-full sm:w-auto">
          <option value="">Chats, campaigns and automations</option>
          {Object.entries(ORIGIN_LABELS).map(([key, label]) => (
            <option key={key} value={key}>
              {label} only
            </option>
          ))}
        </Select>
        <label className="flex h-10 cursor-pointer items-center gap-2 text-[0.84375rem]">
          <Checkbox checked={allBrands} onChange={(event) => setAllBrands(event.target.checked)} />
          All brands
        </label>
        <Button variant="secondary" className="sm:ml-auto" onClick={onExport} loading={exporting} disabled={!data}>
          <DownloadIcon className="size-4" aria-hidden="true" />
          Export CSV
        </Button>
      </div>

      {report.isPending && (
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          {[0, 1, 2, 3].map((index) => (
            <Skeleton key={index} className="h-24 w-full" />
          ))}
        </div>
      )}
      {report.isError && <Alert tone="error">{report.error.message}</Alert>}

      {data && (
        <div className={cn('flex flex-col gap-4', report.isFetching && 'opacity-70')}>
          <p className="text-[0.8125rem] text-muted" aria-live="polite">
            {allBrands ? 'All brands' : brandLabel} · {dayLabel.format(new Date(`${data.from}T00:00:00Z`))} to{' '}
            {dayLabel.format(new Date(`${data.to}T00:00:00Z`))} · templates sent by the CRM (not ConvertWay)
          </p>
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <Tile label="Sent" value={count(data.totals.sent)} note={data.totals.pending ? `${count(data.totals.pending)} waiting for a tick` : null} />
            <Tile label="Delivered" value={percent(data.totals.deliveredRate)} note={`${count(data.totals.delivered)} of ${count(data.totals.sent)}`} />
            <Tile label="Read" value={percent(data.totals.readRate)} note={`${count(data.totals.read)} of ${count(data.totals.delivered)} delivered`} />
            <Tile label="Failed" value={count(data.totals.failed)} note={data.totals.failedRate !== null ? `${percent(data.totals.failedRate)} of sent` : null} />
          </div>

          {data.totals.sent === 0 ? (
            <EmptyState icon={ChartIcon} title="No templates sent in this period" description="Numbers appear once the CRM sends templates." />
          ) : (
            <>
              <Card className="flex flex-col gap-3 p-5">
                <h3 className="text-[0.9375rem] font-bold">Templates sent per day</h3>
                <div className="h-56 w-full" role="img" aria-label={`Templates sent per day, ${data.from} to ${data.to}. The table below has the numbers.`}>
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart data={data.days} margin={{ top: 4, right: 4, left: 0, bottom: 0 }} barCategoryGap={2}>
                      <CartesianGrid vertical={false} stroke={CHART.grid} strokeDasharray="3 4" />
                      <XAxis
                        dataKey="date"
                        tickLine={false}
                        axisLine={false}
                        tick={{ fill: CHART.axis, fontSize: 11 }}
                        tickFormatter={(value) => dayLabel.format(new Date(`${value}T00:00:00Z`))}
                        minTickGap={24}
                      />
                      <YAxis allowDecimals={false} tickLine={false} axisLine={false} tick={{ fill: CHART.axis, fontSize: 11 }} width={40} />
                      <Tooltip cursor={{ fill: 'var(--color-page)' }} content={<DayTooltip />} />
                      <Bar dataKey="sent" fill={CHART.series[0]} radius={[4, 4, 0, 0]} maxBarSize={28} {...motion} />
                    </BarChart>
                  </ResponsiveContainer>
                </div>
              </Card>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
                <Tile label="Estimated" value={money(knownSum(data.costs.estimated, data.costs.estimatedUnknown))} note={`Worked out when sending, at the rate of the day.${missing(data.costs.estimatedUnknown)}`} />
                <Tile
                  label="Calculated"
                  value={money(knownSum(data.costs.recorded, data.costs.recordedUnknown + data.costs.unreported))}
                  note={`Delivered messages Meta calls chargeable × rate.${missing(data.costs.recordedUnknown)}${data.costs.unreported > 0 ? ` Meta hasn’t reported on ${count(data.costs.unreported)} yet.` : ''}`}
                />
                <Tile label="Reported by Meta" value={reported.value} note={reported.note} />
                <Tile label="Invoice" value="Not in the CRM" note="The billed amount is only in Meta’s billing pages." />
              </div>

              <Card className="flex flex-col gap-2 p-5">
                <h3 className="text-[0.9375rem] font-bold">Per template</h3>
                <div className="overflow-x-auto">
                  <table className="w-full min-w-[44rem] text-left text-[0.84375rem]">
                    <caption className="sr-only">Results per template</caption>
                    <thead className="bg-page text-[0.75rem] text-muted">
                      <tr>
                        <th scope="col" className="px-4 py-2 font-semibold">Template</th>
                        <th scope="col" className="px-3 py-2 text-right font-semibold">Sent</th>
                        <th scope="col" className="px-3 py-2 text-right font-semibold">Delivered</th>
                        <th scope="col" className="px-3 py-2 text-right font-semibold">Read</th>
                        <th scope="col" className="px-3 py-2 text-right font-semibold">Failed</th>
                        <th scope="col" className="px-3 py-2 text-right font-semibold">Estimated</th>
                        <th scope="col" className="px-4 py-2 text-right font-semibold">Calculated</th>
                      </tr>
                    </thead>
                    <tbody>
                      {data.templates.map((item) => (
                        <tr key={`${item.name}-${item.language}`} className="border-t border-line">
                          <td className="px-4 py-2.5">
                            <span className="flex flex-wrap items-center gap-1.5">
                              <span className="font-medium break-all">{item.name}</span>
                              <span className="text-[0.75rem] text-muted">{item.language}</span>
                              {item.category && (
                                <Pill size="sm" tone={CATEGORY_TONES[item.category] ?? 'neutral'}>
                                  {CATEGORY_LABELS[item.category] ?? item.category}
                                </Pill>
                              )}
                            </span>
                          </td>
                          <td className="px-3 py-2.5 text-right whitespace-nowrap tabular-nums">{count(item.sent)}</td>
                          <td className="px-3 py-2.5 text-right whitespace-nowrap tabular-nums">
                            {count(item.delivered)} <span className="text-muted">({percent(item.deliveredRate)})</span>
                          </td>
                          <td className="px-3 py-2.5 text-right whitespace-nowrap tabular-nums">
                            {count(item.read)} <span className="text-muted">({percent(item.readRate)})</span>
                          </td>
                          <td className={cn('px-3 py-2.5 text-right tabular-nums', item.failed > 0 && 'font-semibold text-rose-ink')}>{count(item.failed)}</td>
                          <td className="px-3 py-2.5 text-right whitespace-nowrap tabular-nums">{money(knownSum(item.estimated, item.estimatedUnknown))}</td>
                          <td className="px-4 py-2.5 text-right whitespace-nowrap tabular-nums">{money(knownSum(item.recorded, item.recordedUnknown))}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </Card>

              <Card className="flex flex-col gap-2 p-5">
                <h3 className="text-[0.9375rem] font-bold">Why messages failed</h3>
                {data.failures.length === 0 ? (
                  <p className="text-[0.84375rem] text-muted">No failures in this period.</p>
                ) : (
                  <ul className="flex flex-col divide-y divide-line">
                    {data.failures.map((item) => (
                      <li key={`${item.code}-${item.reason}`} className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5 py-2">
                        <span className="min-w-0 flex-1 text-[0.875rem] font-medium">{item.reason}</span>
                        {item.code && <span className="text-[0.75rem] text-muted">Meta {item.code}</span>}
                        <span className="text-[0.875rem] font-semibold tabular-nums">{count(item.count)}</span>
                        <span className="w-full text-[0.75rem] text-muted">
                          {item.templates.join(', ')} · last {formatDateTime(item.lastAt)}
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
              </Card>
            </>
          )}
        </div>
      )}
    </section>
  )
}
