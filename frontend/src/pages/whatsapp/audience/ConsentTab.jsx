import { useState } from 'react'
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import { downloadCsv, useConsentAnalytics, useConsentEvents, useConsentPrompts } from '../../../api/audience'
import { useAuth } from '../../../auth/useAuth'
import { AlertIcon, ChatIcon, CheckCircleIcon, DownloadIcon, ShieldCheckIcon, XCircleIcon } from '../../../components/icons'
import { useToast } from '../../../components/toast/useToast'
import { Alert } from '../../../components/ui/Alert'
import { Button } from '../../../components/ui/Button'
import { Card, CardHeader } from '../../../components/ui/Card'
import { EmptyState } from '../../../components/ui/EmptyState'
import { Pagination } from '../../../components/ui/Pagination'
import { Pill } from '../../../components/ui/Pill'
import { Select } from '../../../components/ui/Select'
import { Skeleton } from '../../../components/ui/Skeleton'
import { P } from '../../../constants/permissions'
import { saveFile } from '../../../lib/api'
import { cn } from '../../../lib/cn'
import { formatDateTime } from '../../../lib/format'
import { focusRing } from '../../../lib/styles'
import { CHART, useChartMotion } from '../../dashboard/chartTheme'
import { ChartTooltipBox, LegendItem } from '../../dashboard/charts'
import { ConsentImports } from './ConsentImports'
import { ConsentSetup } from './ConsentSetup'
import { StatTile } from './audienceBits'
import { CONSENT_LABEL, CONSENT_TONE, cellClass, headClass, labelsFrom, number } from './audienceFormat'

const PAGE_SIZE = 25
const MINT = 'var(--color-mint-solid)'
const ROSE = 'var(--color-rose-solid)'
const dayLabel = (day) => new Date(`${day}T00:00:00`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })

/** Who may open which part (the server checks again). */
function sectionsFor(can, sees) {
  return [
    { key: 'overview', label: 'Overview' },
    sees && { key: 'history', label: 'History' },
    sees && { key: 'requests', label: 'Requests' },
    { key: 'setup', label: 'Wording & settings' },
    (can(P.AUDIENCE_CONSENT_IMPORT) || can(P.AUDIENCE_CONSENT_APPROVE)) && { key: 'imports', label: 'Consent imports' },
  ].filter(Boolean)
}

function SectionNav({ sections, value, onChange }) {
  return (
    <div role="tablist" aria-label="Consent" className="flex max-w-full gap-1 overflow-x-auto scrollbar-thin">
      {sections.map((section) => (
        <button
          key={section.key}
          type="button"
          role="tab"
          aria-selected={value === section.key}
          onClick={() => onChange(section.key)}
          className={cn(
            'h-9 flex-none cursor-pointer rounded-full border px-3.5 text-[0.8125rem] font-semibold whitespace-nowrap transition-colors',
            focusRing,
            value === section.key ? 'border-accent bg-accent-tint text-accent-ink' : 'border-line bg-surface text-ink-3 hover:text-ink',
          )}
        >
          {section.label}
        </button>
      ))}
    </div>
  )
}

/**
 * Audience → Consent: how many people agreed to WhatsApp marketing and how (overview), every
 * consent record (history), consent requests sent in chats, the brands' wording and switches, and
 * consent imports. Section in the URL (?section=).
 */
export function ConsentTab({ brand, config, params, update }) {
  const { can, user } = useAuth()
  const analytics = useConsentAnalytics({ brand: brand || undefined, days: Number(params.get('days') ?? 30) })
  // Evidence (history, requests, sources) is for people who see the whole audience or handle consent.
  const sees = analytics.data?.evidence ?? (user?.role?.scope === 'all' || can(P.AUDIENCE_CONSENT_MANAGE) || can(P.AUDIENCE_CONSENT_APPROVE))
  const sections = sectionsFor(can, sees)
  const section = sections.some((item) => item.key === params.get('section')) ? params.get('section') : 'overview'
  const go = (key) => update({ section: key === 'overview' ? null : key, page: null, status: null })

  return (
    <div className="flex min-w-0 flex-col gap-5">
      <SectionNav sections={sections} value={section} onChange={go} />
      {section === 'overview' && <ConsentOverview analytics={analytics} config={config} brand={brand} params={params} update={update} go={go} />}
      {section === 'history' && <ConsentHistory brand={brand} config={config} params={params} update={update} />}
      {section === 'requests' && <ConsentRequests brand={brand} config={config} params={params} update={update} />}
      {section === 'setup' && <ConsentSetup brand={brand} config={config} />}
      {section === 'imports' && <ConsentImports brand={brand} config={config} params={params} update={update} />}
    </div>
  )
}

// ---- Overview ----------------------------------------------------------------------------------

function DailyChart({ series }) {
  const motion = useChartMotion()
  const optIns = series.reduce((sum, day) => sum + day.optIns, 0)
  const optOuts = series.reduce((sum, day) => sum + day.optOuts, 0)
  return (
    <div className="flex flex-col gap-3">
      <div className="h-56 w-full" role="img" aria-label={`Opt-ins and opt-outs per day: ${optIns} opt-ins and ${optOuts} opt-outs in total`}>
        <ResponsiveContainer width="100%" height="100%">
          <BarChart data={series} margin={{ top: 8, right: 8, bottom: 0, left: -12 }} barGap={2}>
            <CartesianGrid stroke={CHART.grid} strokeDasharray="3 3" vertical={false} />
            <XAxis dataKey="day" tickFormatter={dayLabel} tick={{ fill: CHART.axis, fontSize: 11 }} tickLine={false} axisLine={false} minTickGap={24} />
            <YAxis allowDecimals={false} tick={{ fill: CHART.axis, fontSize: 11 }} tickLine={false} axisLine={false} width={44} />
            <Tooltip
              cursor={{ fill: 'var(--color-page)' }}
              content={({ active, payload }) =>
                active && payload?.length ? (
                  <ChartTooltipBox
                    title={dayLabel(payload[0].payload.day)}
                    rows={[
                      { label: 'Opt-ins', value: number(payload[0].payload.optIns), color: MINT },
                      { label: 'Opt-outs', value: number(payload[0].payload.optOuts), color: ROSE },
                    ]}
                  />
                ) : null
              }
            />
            <Bar dataKey="optIns" fill={MINT} radius={[3, 3, 0, 0]} maxBarSize={14} {...motion} />
            <Bar dataKey="optOuts" fill={ROSE} radius={[3, 3, 0, 0]} maxBarSize={14} {...motion} />
          </BarChart>
        </ResponsiveContainer>
      </div>
      <div className="flex flex-wrap gap-4">
        <LegendItem color={MINT} label="Opt-ins" value={number(optIns)} />
        <LegendItem color={ROSE} label="Opt-outs" value={number(optOuts)} />
      </div>
    </div>
  )
}

function SourceList({ rows, empty }) {
  if (!rows.length) return <p className="text-[0.8125rem] text-muted">{empty}</p>
  const max = Math.max(...rows.map((row) => row.count))
  return (
    <ul className="flex flex-col gap-2.5">
      {rows.map((row) => (
        <li key={row.source} className="flex flex-col gap-1">
          <span className="flex items-baseline justify-between gap-3 text-[0.8125rem]">
            <span className="min-w-0 text-ink-2">{row.label}</span>
            <span className="font-semibold tabular-nums">{number(row.count)}</span>
          </span>
          <span className="h-1.5 w-full overflow-hidden rounded-full bg-page" aria-hidden="true">
            <span className="block h-full rounded-full bg-accent" style={{ width: `${(row.count / max) * 100}%` }} />
          </span>
        </li>
      ))}
    </ul>
  )
}

function ConsentOverview({ analytics, config, brand, params, update, go }) {
  const labels = labelsFrom(config)
  const data = analytics.data
  if (analytics.isError) return <EmptyState icon={AlertIcon} tone="rose" title="Can’t load consent" description={analytics.error.message} />
  const loading = !data
  const status = data?.status ?? []
  const sum = (key) => status.reduce((total, row) => total + row[key], 0)
  const total = sum('total')
  const days = data?.days ?? Number(params.get('days') ?? 30)

  return (
    <div className={cn('flex flex-col gap-5', analytics.isPlaceholderData && 'opacity-70')}>
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <StatTile label="Opted in" icon={CheckCircleIcon} tone="mint" loading={loading} value={number(sum('optedIn'))} hint={total ? `${Math.round((sum('optedIn') / total) * 1000) / 10}% of ${number(total)} contacts` : 'Valid consent only'} />
        <StatTile label="Eligible for campaigns" icon={ShieldCheckIcon} tone="sky" loading={loading} value={number(sum('eligible'))} hint="Opted in, a mobile, not on do not contact" />
        <StatTile label="Opted out" icon={XCircleIcon} tone="rose" loading={loading} value={number(sum('optedOut'))} hint={`${number(sum('suppressed'))} on the do-not-contact list`} />
        <StatTile label="No consent yet" icon={ChatIcon} tone="neutral" loading={loading} value={number(sum('unknown'))} hint="Can be asked in an open WhatsApp chat" />
      </div>

      {data?.evidence && data.pendingApprovals > 0 && (
        <Alert tone="warning">
          <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
            {number(data.pendingApprovals)} consent {data.pendingApprovals === 1 ? 'import is' : 'imports are'} waiting for a second person’s approval.
            <button type="button" className={cn('cursor-pointer font-semibold underline', focusRing)} onClick={() => go('imports')}>Review</button>
          </span>
        </Alert>
      )}

      {data?.evidence && (
        <>
          <div className="grid gap-5 xl:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
            <Card className="gap-4">
              <CardHeader
                title="Opt-ins and opt-outs"
                subtitle={`Per day, last ${days} days (India time)`}
                action={
                  <Select variant="filter" aria-label="Period" value={String(days)} onChange={(event) => update({ days: event.target.value === '30' ? null : event.target.value })} className="h-9 text-[0.8125rem]" wrapperClassName="w-32">
                    <option value="7">7 days</option>
                    <option value="30">30 days</option>
                    <option value="90">90 days</option>
                  </Select>
                }
              />
              <DailyChart series={data.series} />
            </Card>
            <Card className="gap-4">
              <CardHeader title="Consent requests" subtitle={`Sent in WhatsApp chats, last ${days} days`} />
              <dl className="grid grid-cols-2 gap-2.5">
                {[
                  ['Sent', data.prompts.sent],
                  ['Said yes', data.prompts.yes],
                  ['Said no', data.prompts.no],
                  ['Waiting', data.prompts.waiting],
                  ['No answer', data.prompts.noAnswer],
                  ['Failed', data.prompts.failed],
                ].map(([label, value]) => (
                  <div key={label} className="flex flex-col rounded-xl border border-line-soft bg-page/60 px-3.5 py-2.5">
                    <dt className="text-[0.75rem] font-semibold text-muted">{label}</dt>
                    <dd className="text-xl font-bold tabular-nums">{number(value)}</dd>
                  </div>
                ))}
              </dl>
              <p className="text-[0.8125rem] text-muted">
                {data.prompts.yesRate === null ? 'No requests sent yet.' : `${data.prompts.yesRate}% said yes.`}
                {data.prompts.auto > 0 && ` ${number(data.prompts.auto)} sent automatically.`}
                {data.refused > 0 && ` ${number(data.refused)} opt-ins were refused because the person had opted out.`}
              </p>
            </Card>
          </div>
          <div className="grid gap-5 md:grid-cols-2">
            <Card className="gap-4">
              <CardHeader title="How people opted in" subtitle={`Last ${days} days`} />
              <SourceList rows={data.optIns} empty="No opt-ins in this period." />
            </Card>
            <Card className="gap-4">
              <CardHeader title="How people opted out" subtitle={`Last ${days} days`} />
              <SourceList rows={data.optOuts} empty="No opt-outs in this period." />
            </Card>
          </div>
        </>
      )}

      <Card className="min-w-0 gap-4 px-0 pt-4 pb-2">
        <CardHeader className="px-5" title="By brand" subtitle="Consent is per brand: agreeing to one brand’s messages is not consent for another" />
        <div className="overflow-auto px-2 scrollbar-thin">
          <table aria-label="Consent by brand" className="w-full min-w-[40rem] border-separate border-spacing-0 text-left text-[0.84375rem]">
            <thead>
              <tr>
                <th scope="col" className={cn(headClass, 'pl-5')}>Brand</th>
                <th scope="col" className={cn(headClass, 'text-right')}>Contacts</th>
                <th scope="col" className={cn(headClass, 'text-right')}>Opted in</th>
                <th scope="col" className={cn(headClass, 'text-right')}>Eligible</th>
                <th scope="col" className={cn(headClass, 'text-right')}>Opted out</th>
                <th scope="col" className={cn(headClass, 'pr-5 text-right')}>No consent</th>
              </tr>
            </thead>
            <tbody>
              {loading
                ? Array.from({ length: brand ? 1 : 5 }, (_, index) => (
                    <tr key={index}><td colSpan={6} className={cn(cellClass, 'px-5')}><Skeleton className="h-5 rounded-md" /></td></tr>
                  ))
                : status.map((row) => (
                    <tr key={row.brand}>
                      <td className={cn(cellClass, 'pl-5 font-semibold')}>{labels.brand(row.brand)}</td>
                      <td className={cn(cellClass, 'text-right tabular-nums')}>{number(row.total)}</td>
                      <td className={cn(cellClass, 'text-right tabular-nums')}>{number(row.optedIn)}</td>
                      <td className={cn(cellClass, 'text-right tabular-nums')}>{number(row.eligible)}</td>
                      <td className={cn(cellClass, 'text-right tabular-nums')}>{number(row.optedOut)}</td>
                      <td className={cn(cellClass, 'pr-5 text-right tabular-nums text-muted')}>{number(row.unknown)}</td>
                    </tr>
                  ))}
            </tbody>
          </table>
        </div>
      </Card>
    </div>
  )
}

// ---- History -----------------------------------------------------------------------------------

const EVENT_TEXT = (event) => {
  if (event.kind === 'suppression') return event.to === 'suppressed' ? 'Do not contact' : 'Do not contact lifted'
  if (event.kind === 'prompt') return event.to === 'declined' ? 'Said no to a request' : 'Consent request sent'
  if (event.from === event.to) return `${CONSENT_LABEL[event.to] ?? event.to} (unchanged)`
  return `${CONSENT_LABEL[event.from] ?? 'Unknown'} → ${CONSENT_LABEL[event.to] ?? event.to}`
}

function ConsentHistory({ brand, config, params, update }) {
  const { can } = useAuth()
  const toast = useToast()
  const labels = labelsFrom(config)
  const page = Number(params.get('page') ?? 1)
  const kind = params.get('kind') ?? ''
  const to = params.get('to') ?? ''
  const source = params.get('source') ?? ''
  const filters = { brand: brand || undefined, kind: kind || undefined, to: to || undefined, source: source || undefined }
  const events = useConsentEvents({ ...filters, page, limit: PAGE_SIZE })
  const [busy, setBusy] = useState(false)
  const list = events.data?.events ?? []

  async function report() {
    setBusy(true)
    try {
      const query = new URLSearchParams(Object.entries(filters).filter(([, value]) => value)).toString()
      const filename = `consent-records-${new Date().toISOString().slice(0, 10)}.csv`
      const { blob } = await downloadCsv(`/consent/events.csv${query ? `?${query}` : ''}`, filename)
      saveFile(blob, filename)
    } catch (error) {
      toast.error('Couldn’t download the report', error.message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <Card className="min-w-0 gap-4 px-0 pt-4 pb-3">
      <div className="flex flex-wrap items-center gap-2 px-5">
        <Select variant="filter" aria-label="Record" value={kind} onChange={(event) => update({ kind: event.target.value || null, page: null })} className="h-11 text-[0.8125rem]" wrapperClassName="w-44">
          <option value="">Every record</option>
          <option value="consent">Consent changes</option>
          <option value="prompt">Consent requests</option>
          <option value="suppression">Do not contact</option>
        </Select>
        <Select variant="filter" aria-label="Result" value={to} onChange={(event) => update({ to: event.target.value || null, page: null })} className="h-11 text-[0.8125rem]" wrapperClassName="w-36">
          <option value="">Any result</option>
          <option value="opted_in">Opted in</option>
          <option value="opted_out">Opted out</option>
        </Select>
        <Select variant="filter" aria-label="Source" value={source} onChange={(event) => update({ source: event.target.value || null, page: null })} className="h-11 text-[0.8125rem]" wrapperClassName="w-60">
          <option value="">Any source</option>
          {(config?.allConsentSources ?? []).map((item) => (
            <option key={item.key} value={item.key}>{item.label}</option>
          ))}
        </Select>
        {can(P.AUDIENCE_EXPORT) && (
          <Button variant="secondary" className="ml-auto h-11" onClick={report} loading={busy} title="Every matching record as a CSV, numbers masked. The download is logged.">
            {!busy && <DownloadIcon size={17} />} Consent report
          </Button>
        )}
      </div>
      <p className="px-5 text-[0.8125rem] text-muted">Every consent decision with its evidence: when, how, the exact words shown and a reference. Records can’t be changed or deleted.</p>

      {events.isError ? (
        <EmptyState icon={AlertIcon} tone="rose" title="Can’t load the history" description={events.error.message} />
      ) : events.data && list.length === 0 ? (
        <EmptyState icon={ShieldCheckIcon} tone="mint" title="No records" description="Consent changes, requests and do-not-contact entries show here." />
      ) : (
        <div className="overflow-auto px-2 scrollbar-thin">
          <table aria-label="Consent history" className={cn('w-full min-w-[64rem] border-separate border-spacing-0 text-left text-[0.84375rem]', events.isPlaceholderData && 'opacity-60')}>
            <thead>
              <tr>
                <th scope="col" className={cn(headClass, 'pl-5')}>When</th>
                <th scope="col" className={headClass}>Contact</th>
                {!brand && <th scope="col" className={headClass}>Brand</th>}
                <th scope="col" className={headClass}>Record</th>
                <th scope="col" className={headClass}>How</th>
                <th scope="col" className={cn(headClass, 'pr-5')}>Evidence</th>
              </tr>
            </thead>
            <tbody>
              {!events.data
                ? Array.from({ length: 6 }, (_, index) => (
                    <tr key={index}><td colSpan={6} className={cn(cellClass, 'px-5')}><Skeleton className="h-5 rounded-md" /></td></tr>
                  ))
                : list.map((event) => (
                    <tr key={event.id} className="align-top">
                      <td className={cn(cellClass, 'pl-5 whitespace-nowrap text-ink-2')}>
                        {formatDateTime(event.at)}
                        <span className="block text-[0.75rem] text-muted">{event.by}</span>
                      </td>
                      <td className={cellClass}>
                        <span className="block font-semibold">{event.contact.name || 'No name'}</span>
                        <span className="text-[0.78125rem] text-muted tabular-nums">{event.contact.phone}</span>
                      </td>
                      {!brand && <td className={cn(cellClass, 'text-ink-2')}>{labels.brand(event.brand)}</td>}
                      <td className={cellClass}>
                        <Pill size="sm" tone={event.kind === 'consent' ? (CONSENT_TONE[event.to] ?? 'neutral') : event.kind === 'suppression' ? 'rose' : 'sky'}>{EVENT_TEXT(event)}</Pill>
                        {event.outcome && <span className="mt-1 block max-w-64 text-[0.75rem] text-rose-ink">{event.outcome}</span>}
                      </td>
                      <td className={cn(cellClass, 'max-w-60 text-ink-2')}>
                        {event.kind === 'prompt' ? 'WhatsApp consent request' : event.sourceLabel}
                        {event.wordingVersion && <span className="block text-[0.75rem] text-muted">Wording v{event.wordingVersion}</span>}
                        {event.capturedAt && <span className="block text-[0.75rem] text-muted">Given {formatDateTime(event.capturedAt)}</span>}
                      </td>
                      <td className={cn(cellClass, 'max-w-80 pr-5 text-ink-2')}>
                        {event.wordingText && <span className="block text-[0.8125rem]">“{event.wordingText}”</span>}
                        {(event.evidence || event.note || event.reason) && <span className="block text-[0.8125rem] text-muted">{event.evidence || event.note || event.reason}</span>}
                        {event.reference && <span className="block text-[0.75rem] break-all text-muted">Ref {event.reference}</span>}
                      </td>
                    </tr>
                  ))}
            </tbody>
          </table>
        </div>
      )}
      {events.data && events.data.pagination.total > PAGE_SIZE && (
        <div className="px-5">
          <Pagination page={page} limit={PAGE_SIZE} total={events.data.pagination.total} totalPages={events.data.pagination.totalPages} onPageChange={(next) => update({ page: next > 1 ? String(next) : null })} itemLabel="records" />
        </div>
      )}
    </Card>
  )
}

// ---- Requests ----------------------------------------------------------------------------------

const PROMPT_STATUS = {
  sending: { label: 'Sending', tone: 'sky' },
  sent: { label: 'Waiting', tone: 'sky' },
  failed: { label: 'Failed', tone: 'rose' },
  answered_yes: { label: 'Said yes', tone: 'mint' },
  answered_no: { label: 'Said no', tone: 'neutral' },
  expired: { label: 'No answer', tone: 'neutral' },
}

function ConsentRequests({ brand, config, params, update }) {
  const labels = labelsFrom(config)
  const page = Number(params.get('page') ?? 1)
  const status = params.get('status') ?? ''
  const prompts = useConsentPrompts({ brand: brand || undefined, status: status || undefined, page, limit: PAGE_SIZE })
  const list = prompts.data?.prompts ?? []

  return (
    <Card className="min-w-0 gap-4 px-0 pt-4 pb-3">
      <div className="flex flex-wrap items-center gap-2 px-5">
        <Select variant="filter" aria-label="Answer" value={status} onChange={(event) => update({ status: event.target.value || null, page: null })} className="h-11 text-[0.8125rem]" wrapperClassName="w-40">
          <option value="">Any answer</option>
          <option value="answered_yes">Said yes</option>
          <option value="answered_no">Said no</option>
          <option value="sent">Waiting</option>
          <option value="failed">Failed</option>
        </Select>
      </div>
      <p className="px-5 text-[0.8125rem] text-muted">
        Requests with two reply buttons, sent in open WhatsApp chats from a lead’s chat (or automatically, if a brand switched that on). Only a “Yes” tap opts someone in.
      </p>
      {prompts.isError ? (
        <EmptyState icon={AlertIcon} tone="rose" title="Can’t load the requests" description={prompts.error.message} />
      ) : prompts.data && list.length === 0 ? (
        <EmptyState icon={ChatIcon} tone="lavender" title="No requests yet" description="Open a WhatsApp chat and use “Ask for marketing consent”." />
      ) : (
        <div className="overflow-auto px-2 scrollbar-thin">
          <table aria-label="Consent requests" className={cn('w-full min-w-[52rem] border-separate border-spacing-0 text-left text-[0.84375rem]', prompts.isPlaceholderData && 'opacity-60')}>
            <thead>
              <tr>
                <th scope="col" className={cn(headClass, 'pl-5')}>Sent</th>
                <th scope="col" className={headClass}>Contact</th>
                {!brand && <th scope="col" className={headClass}>Brand</th>}
                <th scope="col" className={headClass}>By</th>
                <th scope="col" className={headClass}>Answer</th>
                <th scope="col" className={cn(headClass, 'pr-5')}>Wording</th>
              </tr>
            </thead>
            <tbody>
              {!prompts.data
                ? Array.from({ length: 5 }, (_, index) => (
                    <tr key={index}><td colSpan={6} className={cn(cellClass, 'px-5')}><Skeleton className="h-5 rounded-md" /></td></tr>
                  ))
                : list.map((prompt) => {
                    const info = PROMPT_STATUS[prompt.status] ?? { label: prompt.status, tone: 'neutral' }
                    return (
                      <tr key={prompt.id}>
                        <td className={cn(cellClass, 'pl-5 whitespace-nowrap text-ink-2')}>{formatDateTime(prompt.sentAt)}</td>
                        <td className={cellClass}>
                          <span className="block font-semibold">{prompt.contact?.name || 'No name'}</span>
                          <span className="text-[0.78125rem] text-muted tabular-nums">{prompt.contact?.phone}</span>
                        </td>
                        {!brand && <td className={cn(cellClass, 'text-ink-2')}>{labels.brand(prompt.brand)}</td>}
                        <td className={cn(cellClass, 'text-ink-2')}>
                          {prompt.sentBy}
                          {prompt.resubscribeRequest && <span className="block text-[0.75rem] text-muted">After an opt-out, at their request</span>}
                        </td>
                        <td className={cellClass}>
                          <Pill size="sm" tone={info.tone}>{info.label}</Pill>
                          {prompt.answeredAt && <span className="block text-[0.75rem] text-muted">{formatDateTime(prompt.answeredAt)}</span>}
                          {prompt.error && <span className="block max-w-56 text-[0.75rem] text-rose-ink">{prompt.error}</span>}
                          {prompt.outcome === 'expired' && <span className="block text-[0.75rem] text-muted">Answered too late: not counted</span>}
                        </td>
                        <td className={cn(cellClass, 'pr-5 text-ink-2')}>Version {prompt.wordingVersion}</td>
                      </tr>
                    )
                  })}
            </tbody>
          </table>
        </div>
      )}
      {prompts.data && prompts.data.pagination.total > PAGE_SIZE && (
        <div className="px-5">
          <Pagination page={page} limit={PAGE_SIZE} total={prompts.data.pagination.total} totalPages={prompts.data.pagination.totalPages} onPageChange={(next) => update({ page: next > 1 ? String(next) : null })} itemLabel="requests" />
        </div>
      )}
    </Card>
  )
}
