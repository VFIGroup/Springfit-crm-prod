import { useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router'
import { CartesianGrid, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import {
  downloadCampaignReport,
  useCampaign,
  useCampaignMeta,
  useCampaignRecipients,
  useCancelCampaign,
  useDiscardCampaign,
  useDuplicateCampaign,
  usePauseCampaign,
  useSubmitCampaign,
  useUnscheduleCampaign,
} from '../../../api/campaigns'
import { useConfirm } from '../../../components/confirm/useConfirm'
import { PageHeader } from '../../../components/PageHeader'
import { SearchField } from '../../../components/SearchField'
import { useToast } from '../../../components/toast/useToast'
import {
  AlertIcon,
  CheckCircleIcon,
  ChevronLeftIcon,
  CopyPlusIcon,
  DownloadIcon,
  PauseIcon,
  PencilIcon,
  PlayIcon,
  SendIcon,
  TrashIcon,
  XCircleIcon,
} from '../../../components/icons'
import { Alert } from '../../../components/ui/Alert'
import { Button } from '../../../components/ui/Button'
import { Card, CardHeader } from '../../../components/ui/Card'
import { EmptyState } from '../../../components/ui/EmptyState'
import { Pagination } from '../../../components/ui/Pagination'
import { Pill } from '../../../components/ui/Pill'
import { Skeleton } from '../../../components/ui/Skeleton'
import { useDebouncedValue } from '../../../hooks/useDebouncedValue'
import { cn } from '../../../lib/cn'
import { CHART, useChartMotion } from '../../dashboard/chartTheme'
import { ChartTooltipBox, LegendItem } from '../../dashboard/charts'
import { LeadViewTabs } from '../../leads/LeadViewTabs'
import { ApprovalPill, CampaignStatusPill, KpiTile, ProgressBar, ServerModeBanner, TemplatePreview } from './CampaignBits'
import { ApprovalDialog, LaunchDialog, ResumeDialog } from './CampaignDialogs'
import {
  formatCount,
  formatDateTime,
  formatInr,
  formatPercent,
  formatRate,
  PURPOSE_LABELS,
  RECIPIENT_STATUS_INFO,
  STOP_REASONS,
} from './campaignFormat'

const RECIPIENT_VIEWS = [
  { key: '', label: 'All' },
  { key: 'sent', label: 'Sent' },
  { key: 'delivered', label: 'Delivered' },
  { key: 'read', label: 'Read' },
  { key: 'failed', label: 'Failed' },
  { key: 'unknown', label: 'Unconfirmed' },
  { key: 'pending', label: 'Waiting' },
  { key: 'skipped', label: 'Not sent' },
]
const KIND_LABELS = {
  recipient: 'Number can’t get messages',
  template: 'Template problem',
  rate_limit: 'Too fast',
  request: 'Request refused',
  meta_error: 'WhatsApp error',
  delivery: 'Not delivered',
  account: 'Account problem',
  payment: 'Payment problem',
  authorization: 'Access problem',
}
const hourFmt = new Intl.DateTimeFormat('en-IN', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short', hour: 'numeric' })

function Actions({ campaign, onDialog }) {
  const navigate = useNavigate()
  const toast = useToast()
  const confirm = useConfirm()
  const submit = useSubmitCampaign()
  const pause = usePauseCampaign()
  const unschedule = useUnscheduleCampaign()
  const cancel = useCancelCampaign()
  const duplicate = useDuplicateCampaign()
  const discard = useDiscardCampaign()
  const [downloading, setDownloading] = useState(false)
  const can = campaign.can ?? {}

  const run = async (fn, message) => {
    try {
      await fn()
      if (message) toast.success(message)
    } catch (error) {
      toast.error(error.message)
    }
  }

  const report = async () => {
    setDownloading(true)
    await run(() => downloadCampaignReport(campaign.id))
    setDownloading(false)
  }

  return (
    <div className="flex flex-wrap items-center gap-2">
      {campaign.launched?.at && campaign.stats.recipients > 0 && (
        <Button variant="secondary" onClick={report} loading={downloading}>
          <DownloadIcon size={18} /> Report (CSV)
        </Button>
      )}
      {can.duplicate && (
        <Button variant="secondary" onClick={() => run(async () => { const copy = await duplicate.mutateAsync(campaign.id); navigate(`/whatsapp/campaigns/${copy.id}/edit?step=1`) }, 'Copied to a new draft')} loading={duplicate.isPending}>
          <CopyPlusIcon size={18} /> Duplicate
        </Button>
      )}
      {can.discard && (
        <Button
          variant="ghost"
          onClick={async () => {
            const done = await confirm({ title: `Discard “${campaign.name}”?`, body: 'The draft and its recipient list are deleted. This can’t be undone.', confirmLabel: 'Discard', tone: 'danger', action: () => discard.mutateAsync(campaign.id) })
            if (done) { toast.success('Draft discarded'); navigate('/whatsapp/campaigns') }
          }}
        >
          <TrashIcon size={18} /> Discard
        </Button>
      )}
      {can.edit && (
        <Button variant="secondary" onClick={() => navigate(`/whatsapp/campaigns/${campaign.id}/edit?step=${Math.min(campaign.step ?? 1, 5)}`)}>
          <PencilIcon size={18} /> Edit
        </Button>
      )}
      {can.submit && campaign.approval.status !== 'approved' && (
        <Button onClick={() => run(() => submit.mutateAsync(campaign.id), 'Sent for approval')} loading={submit.isPending}>
          <SendIcon size={18} /> Send for approval
        </Button>
      )}
      {can.approve && (
        <>
          <Button variant="secondary" onClick={() => onDialog('reject')}><XCircleIcon size={18} /> Ask for changes</Button>
          <Button onClick={() => onDialog('approve')}><CheckCircleIcon size={18} /> Approve</Button>
        </>
      )}
      {can.launch && <Button onClick={() => onDialog('launch')}><SendIcon size={18} /> Launch</Button>}
      {can.unschedule && (
        <Button variant="secondary" onClick={async () => { const done = await confirm({ title: 'Move back to draft?', body: 'The schedule is removed. The approval stays as long as nothing changes.', confirmLabel: 'Move to draft', action: () => unschedule.mutateAsync(campaign.id) }); if (done) toast.success('Moved back to draft') }}>
          Unschedule
        </Button>
      )}
      {can.pause && (
        <Button variant="secondary" onClick={() => run(() => pause.mutateAsync({ id: campaign.id }), 'Paused')} loading={pause.isPending}>
          <PauseIcon size={18} /> Pause
        </Button>
      )}
      {can.resume && <Button onClick={() => onDialog('resume')}><PlayIcon size={18} /> Resume</Button>}
      {can.cancel && (
        <Button
          variant="danger"
          onClick={async () => {
            const done = await confirm({
              title: 'Cancel this campaign?',
              body: `${formatCount(campaign.stats.pending)} people still waiting won’t get it. Messages already sent stay sent. This can’t be undone; duplicate the campaign to send again.`,
              confirmLabel: 'Cancel campaign',
              cancelLabel: 'Keep it',
              tone: 'danger',
              action: () => cancel.mutateAsync({ id: campaign.id }),
            })
            if (done) toast.success('Campaign cancelled')
          }}
        >
          <XCircleIcon size={18} /> Cancel campaign
        </Button>
      )}
    </div>
  )
}

function StateBanner({ campaign }) {
  const { status, approval, paused, failure, schedule } = campaign
  if (status === 'paused') {
    return (
      <Alert tone="warning">
        <span className="font-semibold">Paused: {STOP_REASONS[paused.reason] ?? paused.reason}.</span>{' '}
        {paused.message}{paused.by && ` (${paused.by.name}, ${formatDateTime(paused.at)})`}
      </Alert>
    )
  }
  if (status === 'failed') return <Alert><span className="font-semibold">Stopped: {STOP_REASONS[failure?.reason] ?? failure?.reason}.</span> {failure?.message}</Alert>
  if (status === 'scheduled') return <Alert tone="info">Starts {formatDateTime(schedule.at)}. Every check runs again at that time.</Alert>
  if (status === 'cancelled') return <Alert tone="info">Cancelled by {campaign.cancelled.by?.name ?? 'someone'} {formatDateTime(campaign.cancelled.at)}.</Alert>
  if (status !== 'draft') return null
  if (approval.status === 'pending') return <Alert tone="info">Waiting for approval since {formatDateTime(approval.requestedAt)} ({approval.requestedBy?.name}).</Alert>
  if (approval.status === 'approved') return <Alert tone="success">Approved by {approval.decidedBy?.name} {formatDateTime(approval.decidedAt)}. Ready to launch.{approval.note && ` Note: “${approval.note}”`}</Alert>
  if (approval.status === 'rejected') return <Alert tone="warning">{approval.decidedBy?.name ?? 'The approver'} asked for changes{approval.note ? `: “${approval.note}”` : ''}.</Alert>
  return null
}

function Funnel({ stats }) {
  const total = stats.recipients || 1
  const rows = [
    { label: 'Recipients', value: stats.recipients },
    { label: 'Sent', value: stats.sent },
    { label: 'Delivered', value: stats.delivered, pct: stats.deliveryRate },
    { label: 'Read', value: stats.read, pct: stats.readRate },
  ]
  return (
    <ul className="flex flex-col gap-3" aria-label="Delivery funnel">
      {rows.map((row) => (
        <li key={row.label} className="grid grid-cols-[6.5rem_1fr_auto] items-center gap-3 text-[0.8125rem]">
          <span className="text-ink-2">{row.label}</span>
          <span className="h-3 overflow-hidden rounded-full bg-line-soft">
            <span className="block h-full rounded-full transition-[width] duration-500" style={{ width: `${Math.max((row.value / total) * 100, row.value ? 1.5 : 0)}%`, background: CHART.series[0] }} />
          </span>
          <span className="w-28 text-right font-semibold text-ink tabular-nums">
            {formatCount(row.value)}
            {row.pct !== undefined && <span className="ml-1.5 font-normal text-muted">{formatPercent(row.pct)}</span>}
          </span>
        </li>
      ))}
    </ul>
  )
}

function TimelineTooltip({ active, payload }) {
  if (!active || !payload?.length) return null
  const row = payload[0].payload
  return (
    <ChartTooltipBox
      title={row.full}
      rows={[
        { label: 'Sent', value: formatCount(row.sent), color: CHART.series[0] },
        { label: 'Delivered', value: formatCount(row.delivered), color: CHART.series[1] },
        { label: 'Read', value: formatCount(row.read), color: CHART.series[2] },
      ]}
    />
  )
}

function Timeline({ timeline }) {
  const motion = useChartMotion()
  const [table, setTable] = useState(false)
  const data = timeline.map((row) => ({ ...row, label: hourFmt.format(new Date(row.at)), full: `${hourFmt.format(new Date(row.at))} IST` }))
  if (data.length === 0) return <p className="py-8 text-center text-[0.8125rem] text-muted">Shows once messages are sent.</p>
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap gap-4">
          <LegendItem color={CHART.series[0]} label="Sent" />
          <LegendItem color={CHART.series[1]} label="Delivered" />
          <LegendItem color={CHART.series[2]} label="Read" />
        </div>
        <Button size="sm" variant="ghost" onClick={() => setTable((t) => !t)} aria-pressed={table}>{table ? 'Show chart' : 'Show table'}</Button>
      </div>
      {table ? (
        <div className="max-h-64 overflow-auto scrollbar-thin">
          <table className="w-full text-left text-[0.8125rem]">
            <caption className="sr-only">Messages per hour (IST), by when they were sent</caption>
            <thead><tr className="text-muted"><th scope="col" className="py-1.5">Hour (IST)</th><th scope="col" className="text-right">Sent</th><th scope="col" className="text-right">Delivered</th><th scope="col" className="text-right">Read</th></tr></thead>
            <tbody>
              {data.map((row) => (
                <tr key={row.at} className="border-t border-line-soft tabular-nums"><td className="py-1.5">{row.label}</td><td className="text-right">{formatCount(row.sent)}</td><td className="text-right">{formatCount(row.delivered)}</td><td className="text-right">{formatCount(row.read)}</td></tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="h-56" role="img" aria-label="Line chart of messages sent, delivered and read each hour">
          <ResponsiveContainer width="100%" height="100%">
            <LineChart data={data} margin={{ top: 8, right: 8, left: -12, bottom: 0 }}>
              <CartesianGrid vertical={false} stroke={CHART.grid} />
              <XAxis dataKey="label" tickLine={false} axisLine={{ stroke: CHART.grid }} tick={{ fill: CHART.axis, fontSize: 11 }} tickMargin={8} minTickGap={24} />
              <YAxis tickLine={false} axisLine={false} tick={{ fill: CHART.axis, fontSize: 11 }} allowDecimals={false} />
              <Tooltip cursor={{ stroke: CHART.cursor }} content={<TimelineTooltip />} />
              {['sent', 'delivered', 'read'].map((key, index) => (
                <Line key={key} type="monotone" dataKey={key} stroke={CHART.series[index]} strokeWidth={2} dot={data.length === 1 ? { r: 5, fill: CHART.series[index], stroke: CHART.surface, strokeWidth: 2 } : false} activeDot={{ r: 4, stroke: CHART.surface, strokeWidth: 2 }} {...motion} />
              ))}
            </LineChart>
          </ResponsiveContainer>
        </div>
      )}
    </div>
  )
}

function Recipients({ campaign }) {
  const [view, setView] = useState('')
  const [page, setPage] = useState(1)
  const [q, setQ] = useState('')
  const search = useDebouncedValue(q.replace(/\D/g, ''), 300)
  const live = campaign.status === 'running'
  const list = useCampaignRecipients(campaign.id, { status: view || undefined, q: search || undefined, page, limit: 25 }, { live })
  const s = campaign.stats
  const counts = {
    '': { count: s.recipients }, sent: { count: s.sent }, delivered: { count: s.delivered }, read: { count: s.read },
    failed: { count: s.failed }, unknown: { count: s.unknown }, pending: { count: s.pending + s.sending }, skipped: { count: s.skipped + s.cancelled },
  }
  const rows = list.data?.recipients
  return (
    <Card className="min-w-0 gap-4 px-0 pt-5 pb-3">
      <div className="flex flex-wrap items-center justify-between gap-3 px-5">
        <h2 className="text-[1rem] font-bold text-ink">Recipients</h2>
        <SearchField label="Search by last digits" placeholder="Last digits" inputMode="numeric" value={q} onChange={(e) => { setQ(e.target.value); setPage(1) }} className="h-10 w-44" />
      </div>
      <div className="px-5">
        <LeadViewTabs views={RECIPIENT_VIEWS} value={view} counts={counts} onChange={(key) => { setView(key); setPage(1) }} label="Recipient status" small />
      </div>
      {list.isError ? (
        <EmptyState icon={AlertIcon} tone="rose" title="Can’t load recipients" description={list.error.message} />
      ) : rows && rows.length === 0 ? (
        <p className="px-5 py-8 text-center text-[0.875rem] text-muted">{campaign.audience.frozen || campaign.stats.recipients ? 'Nobody here.' : 'The send list is built when the campaign is sent for approval.'}</p>
      ) : (
        <div className="overflow-x-auto px-2 scrollbar-thin">
          <table className={cn('w-full min-w-[48rem] border-separate border-spacing-0 text-left text-[0.84375rem]', list.isPlaceholderData && 'opacity-60')}>
            <caption className="sr-only">Recipients of {campaign.name}</caption>
            <thead>
              <tr>
                {['Number', 'Lead', 'Status', 'Last update (IST)', 'Details'].map((h) => (
                  <th key={h} scope="col" className="border-b border-line px-3 py-2.5 text-[0.71875rem] font-bold tracking-[0.08em] whitespace-nowrap text-muted uppercase first:pl-5">{h}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {!rows
                ? Array.from({ length: 6 }, (_, i) => <tr key={i}>{Array.from({ length: 5 }, (__, j) => <td key={j} className="border-b border-line-soft px-3 py-3 first:pl-5"><Skeleton className="h-4 w-3/4 rounded-md" /></td>)}</tr>)
                : rows.map((r) => {
                    const info = RECIPIENT_STATUS_INFO[r.status] ?? { label: r.status, tone: 'neutral' }
                    const last = r.readAt ?? r.deliveredAt ?? r.sentAt ?? r.failedAt
                    return (
                      <tr key={r.id}>
                        <td className="border-b border-line-soft px-3 py-2.5 pl-5 font-medium whitespace-nowrap text-ink tabular-nums">{r.phoneMasked}</td>
                        <td className="border-b border-line-soft px-3 py-2.5">
                          {r.lead ? <Link to={`/leads?lead=${r.lead.id}`} className="font-semibold text-accent-ink hover:underline">{r.lead.name}</Link> : <span className="text-muted">No lead</span>}
                        </td>
                        <td className="border-b border-line-soft px-3 py-2.5"><Pill size="sm" tone={info.tone}>{info.label}</Pill></td>
                        <td className="border-b border-line-soft px-3 py-2.5 whitespace-nowrap text-ink-2">{last ? formatDateTime(last).replace(' IST', '') : '–'}</td>
                        <td className="border-b border-line-soft px-3 py-2.5 text-[0.8125rem] text-ink-2">
                          {r.error ? <span className="text-rose-ink">{r.error.title ?? KIND_LABELS[r.error.kind] ?? 'Error'}{r.error.code ? ` (${r.error.code})` : ''}</span> : r.skipLabel ? r.skipLabel : r.status === 'unknown' ? 'Sent, but WhatsApp’s answer was lost. Never resent; updates when WhatsApp reports.' : r.attempts > 1 ? `${r.attempts} tries` : ''}
                        </td>
                      </tr>
                    )
                  })}
            </tbody>
          </table>
        </div>
      )}
      {list.data && <div className="px-5"><Pagination {...list.data.pagination} onPageChange={setPage} itemLabel="recipients" /></div>}
    </Card>
  )
}

/** WhatsApp → Campaigns → one campaign: what happens next, results and every recipient. */
export function CampaignDetailPage() {
  const { id } = useParams()
  const meta = useCampaignMeta()
  const query = useCampaign(id)
  const [dialog, setDialog] = useState(null)
  const campaign = query.data

  if (query.isError) {
    return <EmptyState icon={AlertIcon} tone="rose" title="Can’t open this campaign" description={query.error.message} action={<Link to="/whatsapp/campaigns" className="font-semibold text-accent-ink underline">Back to campaigns</Link>} />
  }
  if (!campaign || !meta.data) {
    return (
      <div className="flex flex-col gap-4" aria-busy="true">
        <Skeleton className="h-10 w-72" />
        <div className="grid grid-cols-2 gap-3 md:grid-cols-4">{Array.from({ length: 4 }, (_, i) => <Skeleton key={i} className="h-24 rounded-control" />)}</div>
        <Skeleton className="h-80 rounded-2xl" />
      </div>
    )
  }
  const s = campaign.stats
  const cost = campaign.cost
  const launched = Boolean(campaign.launched?.at)
  const notSent = s.skipped + s.cancelled
  return (
    <div className="flex flex-col gap-5">
      <PageHeader
        title={campaign.name}
        eyebrow={<Link to="/whatsapp/campaigns" className="inline-flex items-center gap-1 hover:text-accent-ink"><ChevronLeftIcon size={16} /> Campaigns</Link>}
        badge={
          <span className="flex flex-wrap items-center gap-1.5">
            <CampaignStatusPill status={campaign.status} />
            {campaign.status === 'draft' && <ApprovalPill approval={campaign.approval} />}
            {campaign.dryRun && <Pill tone="sun" size="sm">Dry run</Pill>}
          </span>
        }
        actions={<Actions campaign={campaign} onDialog={setDialog} />}
      />
      <p className="-mt-3 text-[0.84375rem] text-muted">
        {campaign.brandLabel} · {PURPOSE_LABELS[campaign.purpose]} · {campaign.template?.name ?? 'no template yet'} · created by {campaign.createdBy?.name ?? '–'} {formatDateTime(campaign.createdAt)}
      </p>
      {campaign.status === 'draft' && <ServerModeBanner meta={meta.data} />}
      <StateBanner campaign={campaign} />

      {(campaign.status === 'running' || campaign.status === 'paused') && (
        <div className="flex flex-col gap-1.5">
          <ProgressBar value={s.progress} label="Sending progress" />
          <p className="text-[0.78125rem] text-muted tabular-nums">{formatPercent(s.progress)} done · {formatCount(s.pending + s.sending)} waiting{campaign.status === 'running' ? ' · updates every few seconds' : ''}</p>
        </div>
      )}

      {!launched && (
        <section aria-label="Send list" className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          <KpiTile label="Recipients" value={formatCount(s.recipients || campaign.audience.summary?.eligible)} sub={s.recipients ? `List built ${formatDateTime(campaign.audience.frozenAt).replace(' IST', '')}` : 'Counted; the list is built when sent for approval'} />
          <KpiTile label="Left out" value={formatCount(campaign.audience.summary?.excludedTotal)} sub="No consent, opted out, repeats…" />
          <KpiTile label="Estimated cost" value={cost?.available ? formatInr(cost.estimate) : 'Unknown'} sub={cost?.available ? `${formatRate(cost.rate)} per message${cost.rates.length > 1 ? ' in India' : ''}` : cost?.unpriced ? `${formatCount(cost.unpriced)} without a rate` : 'No rate known'} />
          <KpiTile label="Template" value={campaign.template?.language?.toUpperCase() ?? '–'} sub={campaign.template?.name ?? 'Not chosen'} />
        </section>
      )}

      {launched && (
      <section aria-label="Results" className="grid grid-cols-2 gap-3 sm:grid-cols-4 xl:grid-cols-7">
        <KpiTile label="Recipients" value={formatCount(s.recipients || campaign.audience.summary?.eligible)} sub={s.recipients ? undefined : 'counted, list not built yet'} />
        <KpiTile label="Sent" value={formatCount(s.sent)} sub="Accepted by WhatsApp" />
        <KpiTile label="Delivered" value={formatCount(s.delivered)} sub={`${formatPercent(s.deliveryRate)} of sent`} />
        <KpiTile label="Read" value={formatCount(s.read)} sub={`${formatPercent(s.readRate)} of sent`} />
        <KpiTile label="Failed" value={formatCount(s.failed)} tone={s.failed ? 'text-rose-ink' : undefined} sub={s.failed ? `${formatPercent(s.failureRate)} of attempts` : undefined} />
        <KpiTile label="Unconfirmed" value={formatCount(s.unknown)} tone={s.unknown ? 'text-sun-ink' : undefined} sub="Never resent" title="WhatsApp’s answer was lost (timeout). The message is not sent again; delivery updates settle it." />
        <KpiTile label="Not sent" value={formatCount(notSent)} sub="Opted out, cancelled…" />
      </section>
      )}

      <div className="grid items-start gap-5 lg:grid-cols-[minmax(0,1fr)_22rem]">
        <div className="flex min-w-0 flex-col gap-5">
          {launched && (
          <Card className="gap-4 p-5">
            <CardHeader title="Delivery" />
            <Funnel stats={s} />
            <div className="border-t border-line-soft pt-4">
              <h3 className="mb-3 text-[0.875rem] font-bold text-ink">Per hour (IST)</h3>
              <Timeline timeline={campaign.timeline ?? []} />
            </div>
          </Card>
          )}
          {(campaign.failures?.length > 0 || campaign.skips?.length > 0) && (
            <Card className="gap-4 p-5">
              <CardHeader title="Why some didn’t get it" />
              <ul className="flex flex-col divide-y divide-line-soft">
                {campaign.failures.map((f) => (
                  <li key={`${f.code}-${f.kind}-${f.title}`} className="flex items-center justify-between gap-3 py-2 text-[0.84375rem]">
                    <span className="min-w-0"><span className="text-rose-ink">{f.title?.replace(/^\(#\d+\)\s*/, '') || KIND_LABELS[f.kind] || 'Failed'}</span>{f.code && <span className="text-muted"> · code {f.code}</span>}</span>
                    <span className="font-semibold tabular-nums">{formatCount(f.count)}</span>
                  </li>
                ))}
                {campaign.skips.map((k) => (
                  <li key={k.reason} className="flex items-center justify-between gap-3 py-2 text-[0.84375rem]">
                    <span className="text-ink-2">Not sent: {k.label}</span>
                    <span className="font-semibold tabular-nums">{formatCount(k.count)}</span>
                  </li>
                ))}
              </ul>
            </Card>
          )}
          <Recipients campaign={campaign} />
        </div>

        <aside className="flex flex-col gap-4 lg:sticky lg:top-4">
          <Card className="gap-3 p-4">
            <h2 className="text-[0.875rem] font-bold text-ink">Cost (₹, before GST)</h2>
            <dl className="flex flex-col gap-2 text-[0.84375rem]">
              <div className="flex justify-between gap-3"><dt className="text-muted">Estimated</dt><dd className="font-semibold tabular-nums">{formatInr(cost?.estimate) ?? 'Unknown'}</dd></div>
              <div className="flex justify-between gap-3" title="Delivered messages Meta calls chargeable × the rate they were sent at. A calculation, not Meta’s bill."><dt className="text-muted">Calculated from delivery reports</dt><dd className="font-semibold tabular-nums">{campaign.dryRun ? 'Dry run: none' : launched ? formatInr(cost?.recorded) ?? '–' : '–'}</dd></div>
              {launched && <div className="flex justify-between gap-3"><dt className="text-muted">Counted against the budget</dt><dd className="tabular-nums">{formatInr(cost?.spent) ?? 'Unknown'}</dd></div>}
              <div className="flex justify-between gap-3"><dt className="text-muted">Budget cap</dt><dd className="tabular-nums">{cost?.budgetCap ? formatInr(cost.budgetCap) : 'None'}</dd></div>
              <div className="flex justify-between gap-3"><dt className="text-muted">Rate{cost?.rates?.length > 1 ? ' (India)' : ''}</dt><dd className="tabular-nums">{cost?.rate ? `${formatRate(cost.rate)} / message` : 'Unknown'}</dd></div>
              {cost?.rates?.length > 1 && cost.rates.filter((row) => row.market !== 'India').map((row) => (
                <div key={row.market ?? 'unknown'} className="flex justify-between gap-3">
                  <dt className="text-muted">{row.market ?? 'Country not known'} ({formatCount(row.count)})</dt>
                  <dd className="tabular-nums">{row.inr === null ? 'No rate' : `${formatRate(row.inr)} / message`}</dd>
                </div>
              ))}
            </dl>
            {cost?.rateNote && <p className="text-[0.75rem] text-muted">Rate source: {cost.rateNote}</p>}
            {launched && !campaign.dryRun && (
              <p className="text-[0.75rem] text-muted">
                Meta has reported on {formatCount(cost?.priced ?? 0)} of {formatCount(campaign.stats.sent)} sent: {formatCount(cost?.billable ?? 0)} billable
                {cost?.billableOther > 0 && `, and ${formatCount(cost.billableOther)} charged as another category, at its rate`}.
                {cost?.recordedUnknown > 0 && ` ${formatCount(cost.recordedUnknown)} without a known rate are not in the sum.`}
              </p>
            )}
            <p className="text-[0.75rem] text-muted">These are the CRM’s own sums, not amounts from Meta. Meta’s invoice is the final word.</p>
          </Card>
          <Card className="gap-3 p-4">
            <h2 className="text-[0.875rem] font-bold text-ink">Message</h2>
            {campaign.template ? <TemplatePreview template={campaign.template} brand={campaign.brand} headerMedia={campaign.headerMedia} /> : <p className="text-[0.8125rem] text-muted">No template yet.</p>}
          </Card>
          <Card className="gap-2 p-4 text-[0.8125rem]">
            <h2 className="text-[0.875rem] font-bold text-ink">History</h2>
            <p><span className="text-muted">Created:</span> {formatDateTime(campaign.createdAt)} · {campaign.createdBy?.name}</p>
            {campaign.approval.requestedAt && <p><span className="text-muted">Sent for approval:</span> {formatDateTime(campaign.approval.requestedAt)} · {campaign.approval.requestedBy?.name}</p>}
            {campaign.approval.decidedAt && <p><span className="text-muted">{campaign.approval.status === 'rejected' ? 'Changes asked' : 'Approved'}:</span> {formatDateTime(campaign.approval.decidedAt)} · {campaign.approval.decidedBy?.name}</p>}
            {launched && <p><span className="text-muted">Launched:</span> {formatDateTime(campaign.launched.at)} · {campaign.launched.by?.name}</p>}
            {campaign.startedAt && <p><span className="text-muted">Started:</span> {formatDateTime(campaign.startedAt)}</p>}
            {campaign.completedAt && <p><span className="text-muted">Finished:</span> {formatDateTime(campaign.completedAt)}</p>}
            <p className="pt-1 text-[0.75rem] text-muted">Every step is in Admin → Activity logs.</p>
          </Card>
        </aside>
      </div>

      {(dialog === 'approve' || dialog === 'reject') && <ApprovalDialog campaign={campaign} decision={dialog} onClose={() => setDialog(null)} />}
      {dialog === 'launch' && <LaunchDialog campaign={campaign} meta={meta.data} onClose={() => setDialog(null)} />}
      {dialog === 'resume' && <ResumeDialog campaign={campaign} onClose={() => setDialog(null)} />}
    </div>
  )
}
