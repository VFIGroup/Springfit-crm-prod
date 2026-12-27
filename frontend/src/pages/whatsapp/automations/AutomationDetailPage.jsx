import { useState } from 'react'
import { useNavigate, useParams, useSearchParams } from 'react-router'
import {
  useAutomation,
  useAutomationAction,
  useAutomationFailures,
  useAutomationMeta,
  useAutomationRuns,
  useAutomationTemplates,
  useDuplicateAutomation,
} from '../../../api/automations'
import { useAuth } from '../../../auth/useAuth'
import { PageHeader } from '../../../components/PageHeader'
import { AlertIcon, ChevronLeftIcon, CopyPlusIcon, PauseIcon, PencilIcon, PlayIcon } from '../../../components/icons'
import { useToast } from '../../../components/toast/useToast'
import { Alert } from '../../../components/ui/Alert'
import { Button } from '../../../components/ui/Button'
import { Card, CardHeader } from '../../../components/ui/Card'
import { Checkbox } from '../../../components/ui/Checkbox'
import { ConfirmDialog } from '../../../components/ui/ConfirmDialog'
import { Dialog } from '../../../components/ui/Dialog'
import { EmptyState } from '../../../components/ui/EmptyState'
import { FormField } from '../../../components/ui/FormField'
import { Pagination } from '../../../components/ui/Pagination'
import { Pill } from '../../../components/ui/Pill'
import { Select } from '../../../components/ui/Select'
import { Skeleton } from '../../../components/ui/Skeleton'
import { Textarea } from '../../../components/ui/Textarea'
import { P } from '../../../constants/permissions'
import { cn } from '../../../lib/cn'
import { focusRing } from '../../../lib/styles'
import { AutomationModeBanner, AutomationStatusPill, ChecksList, FlowView, KpiTile } from './AutomationBits'
import { formatCount, formatDateTime, formatInr, HISTORY_LABELS, knownSum, RUN_STATUS_INFO, SEND_STATUS_INFO } from './automationFormat'
import { JourneyDialog } from './JourneyDialog'
import { PreviewPanel } from './PreviewPanel'

const TABS = [
  { key: 'flow', label: 'Flow' },
  { key: 'journeys', label: 'Journeys' },
  { key: 'failures', label: 'Failures and skips' },
  { key: 'preview', label: 'Preview', needs: P.AUTOMATION_CREATE },
  { key: 'history', label: 'History' },
]
const cell = 'border-b border-line-soft px-3 py-2.5 align-middle'

function NoteDialog({ title, description, confirmLabel, required, tone, onConfirm, onClose, busy, error }) {
  const [note, setNote] = useState('')
  return (
    <Dialog
      open
      onClose={onClose}
      title={title}
      description={description}
      busy={busy}
      dismissOnBackdrop={false}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={busy}>Cancel</Button>
          <Button variant={tone === 'danger' ? 'danger' : 'primary'} onClick={() => onConfirm(note.trim())} loading={busy} disabled={required && note.trim().length === 0}>
            {confirmLabel}
          </Button>
        </>
      }
    >
      <FormField id="action-note" label={required ? 'Note' : 'Note (optional)'}>
        <Textarea id="action-note" rows={3} maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} data-autofocus />
      </FormField>
      {error && <Alert className="mt-3">{error.message}</Alert>}
    </Dialog>
  )
}

function ActivateDialog({ automation, serverMode, onConfirm, onClose, busy, error }) {
  const liveAllowed = serverMode === 'live'
  const [mode, setMode] = useState(liveAllowed && automation.readiness.live.ready ? 'live' : 'dry_run')
  const [confirmed, setConfirmed] = useState(false)
  const check = mode === 'live' ? automation.readiness.live : automation.readiness.dryRun
  return (
    <Dialog
      open
      onClose={onClose}
      title={`Switch on “${automation.name}”?`}
      description="From now on, every matching event starts a journey. Nothing that happened before is enrolled."
      size="lg"
      busy={busy}
      dismissOnBackdrop={false}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={busy}>Cancel</Button>
          <Button onClick={() => onConfirm(mode)} loading={busy} disabled={!confirmed || !check.ready}>
            {mode === 'live' ? 'Switch on (live)' : 'Switch on (dry run)'}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4">
        <fieldset className="grid gap-2 sm:grid-cols-2">
          <legend className="sr-only">Mode</legend>
          {[
            { key: 'dry_run', label: 'Dry run', text: 'Runs every step and records what it would send. Sends and charges nothing.' },
            { key: 'live', label: 'Live', text: liveAllowed ? 'Sends real WhatsApp messages from the brand’s number.' : 'This server doesn’t send automations.' },
          ].map((option) => (
            <label key={option.key} className={cn('flex cursor-pointer items-start gap-3 rounded-control border px-3.5 py-3', mode === option.key ? 'border-accent bg-accent-tint' : 'border-line', option.key === 'live' && !liveAllowed && 'cursor-not-allowed opacity-60')}>
              <input type="radio" name="mode" value={option.key} checked={mode === option.key} disabled={option.key === 'live' && !liveAllowed} onChange={() => setMode(option.key)} className="mt-1 accent-[var(--color-accent)]" />
              <span className="flex flex-col gap-0.5">
                <span className="text-[0.875rem] font-semibold text-ink">{option.label}</span>
                <span className="text-[0.78125rem] text-ink-2">{option.text}</span>
              </span>
            </label>
          ))}
        </fieldset>
        <ChecksList checks={check.checks} />
        <label className="flex items-start gap-2 text-[0.84375rem] text-ink">
          <Checkbox checked={confirmed} onChange={(e) => setConfirmed(e.target.checked)} />
          {mode === 'live'
            ? 'I understand this sends real WhatsApp messages to customers, and that each one may be charged.'
            : 'I understand this starts journeys for real events (nothing is sent).'}
        </label>
        {error && <Alert>{error.message}</Alert>}
      </div>
    </Dialog>
  )
}

function Journeys({ automation, onOpen }) {
  const [status, setStatus] = useState('')
  const [page, setPage] = useState(1)
  const runs = useAutomationRuns(automation.id, { status: status || undefined, page, limit: 20 })
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <Select variant="filter" aria-label="Journey status" value={status} onChange={(e) => { setStatus(e.target.value); setPage(1) }} className="h-10 text-[0.8125rem]" wrapperClassName="w-44">
          <option value="">All journeys</option>
          {Object.entries(RUN_STATUS_INFO).map(([key, info]) => <option key={key} value={key}>{info.label}</option>)}
        </Select>
        <span className="text-[0.78125rem] text-muted">{automation.waiting} waiting now</span>
      </div>
      {runs.isError ? (
        <Alert>{runs.error.message}</Alert>
      ) : !runs.data ? (
        <Skeleton className="h-40 rounded-control" />
      ) : runs.data.items.length === 0 ? (
        <p className="py-6 text-center text-[0.84375rem] text-muted">No journeys yet. They start when the trigger happens while it is on.</p>
      ) : (
        <>
          <ul aria-label="Journeys" className="flex flex-col divide-y divide-line-soft rounded-control border border-line">
            {runs.data.items.map((run) => (
              <li key={run.id}>
                <button type="button" onClick={() => onOpen(run.id)} className={cn('flex w-full flex-wrap items-center justify-between gap-2 px-3.5 py-2.5 text-left hover:bg-page', focusRing)}>
                  <span className="flex min-w-0 flex-col">
                    <span className="text-[0.84375rem] font-semibold text-ink">{run.who?.title ?? run.phoneMasked}</span>
                    <span className="text-[0.75rem] text-muted">
                      {run.phoneMasked} · started {formatDateTime(run.createdAt)}
                      {run.status === 'waiting' && run.nextAt && <> · next step {formatDateTime(run.nextAt)}</>}
                      {run.endLabel && <> · {run.endLabel}</>}
                    </span>
                  </span>
                  <span className="flex items-center gap-1.5">
                    {run.dryRun && <Pill tone="lavender" size="sm">Dry run</Pill>}
                    <Pill tone={RUN_STATUS_INFO[run.status]?.tone ?? 'neutral'} size="sm">{RUN_STATUS_INFO[run.status]?.label ?? run.status}</Pill>
                  </span>
                </button>
              </li>
            ))}
          </ul>
          <Pagination {...runs.data.pagination} onPageChange={setPage} itemLabel="journeys" />
        </>
      )}
    </div>
  )
}

function Failures({ automation, onOpen }) {
  const [page, setPage] = useState(1)
  const failures = useAutomationFailures(automation.id, { page, limit: 20 })
  if (failures.isError) return <Alert>{failures.error.message}</Alert>
  if (!failures.data) return <Skeleton className="h-40 rounded-control" />
  const { groups, items, pagination } = failures.data
  if (items.length === 0) return <p className="py-6 text-center text-[0.84375rem] text-muted">Nothing failed or was skipped.</p>
  return (
    <div className="flex flex-col gap-4">
      <section aria-label="By reason" className="grid gap-2 sm:grid-cols-2 xl:grid-cols-3">
        {groups.map((group) => (
          <div key={`${group.status}-${group.reason}-${group.code}`} className="flex flex-col gap-1 rounded-control border border-line px-3.5 py-2.5">
            <span className="flex items-center justify-between gap-2">
              <Pill tone={SEND_STATUS_INFO[group.status]?.tone ?? 'neutral'} size="sm">{SEND_STATUS_INFO[group.status]?.label ?? group.status}</Pill>
              <span className="text-[1.125rem] font-bold text-ink tabular-nums">{formatCount(group.count)}</span>
            </span>
            <span className="text-[0.8125rem] text-ink-2">{group.label}{group.code ? ` (${group.code})` : ''}</span>
            <span className="text-[0.75rem] text-muted">Last {formatDateTime(group.last)}</span>
          </div>
        ))}
      </section>
      <div className="overflow-x-auto scrollbar-thin">
        <table aria-label="Failures and skips" className="w-full min-w-[40rem] border-separate border-spacing-0 text-left text-[0.8125rem]">
          <thead>
            <tr>
              {['Who', 'What happened', 'Template', 'When'].map((label) => (
                <th key={label} scope="col" className="border-b border-line px-3 py-2 text-[0.71875rem] font-bold tracking-[0.08em] text-muted uppercase">{label}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {items.map((item) => (
              <tr key={item.id} className="hover:bg-page">
                <td className={cell}>
                  <button type="button" onClick={() => onOpen(item.runId)} className={cn('rounded text-left font-semibold text-ink hover:text-accent-ink', focusRing)}>
                    {item.who?.title ?? 'Journey'}
                  </button>
                  {item.who?.detail && <span className="block text-[0.75rem] text-muted">{item.who.detail}</span>}
                </td>
                <td className={cell}>
                  <Pill tone={SEND_STATUS_INFO[item.status]?.tone ?? 'neutral'} size="sm">{SEND_STATUS_INFO[item.status]?.label ?? item.status}</Pill>
                  <span className="mt-1 block text-ink-2">{item.label}{item.dryRun ? ' (dry run)' : ''}</span>
                </td>
                <td className={cn(cell, 'text-ink-2')}>{item.template ?? '–'}</td>
                <td className={cn(cell, 'text-ink-2')}>{formatDateTime(item.at)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <Pagination {...pagination} onPageChange={setPage} itemLabel="entries" />
    </div>
  )
}

function History({ automation }) {
  if (!automation.history?.length) return <p className="py-6 text-center text-[0.84375rem] text-muted">No history yet.</p>
  return (
    <ol aria-label="History" className="flex flex-col gap-3 border-l border-line pl-4">
      {automation.history.map((entry, index) => (
        <li key={index} className="relative flex flex-col">
          <span aria-hidden className="absolute top-1.5 -left-[1.3rem] size-2 rounded-full bg-accent" />
          <span className="text-[0.84375rem] font-semibold text-ink">
            {HISTORY_LABELS[entry.action] ?? entry.action}
            {entry.version && <span className="font-normal text-muted"> · version {entry.version}</span>}
          </span>
          <span className="text-[0.75rem] text-muted">{entry.by ?? 'The system'} · {formatDateTime(entry.at)}</span>
          {entry.note && <span className="mt-0.5 text-[0.8125rem] text-ink-2">“{entry.note}”</span>}
        </li>
      ))}
    </ol>
  )
}

/** WhatsApp → Automations → one automation. */
export function AutomationDetailPage() {
  const { id } = useParams()
  const navigate = useNavigate()
  const toast = useToast()
  const { can } = useAuth()
  const [params, setParams] = useSearchParams()
  const meta = useAutomationMeta()
  const query = useAutomation(id)
  const automation = query.data
  // Only builders list templates; others see each step's saved template name.
  const templates = useAutomationTemplates(automation?.brand, { enabled: can(P.AUTOMATION_CREATE) })
  const action = useAutomationAction(id)
  const duplicate = useDuplicateAutomation()
  const [dialog, setDialog] = useState(null)
  const [runId, setRunId] = useState(null)
  const tabs = TABS.filter((tab) => !tab.needs || can(tab.needs))
  const tab = tabs.find((item) => item.key === params.get('tab'))?.key ?? 'flow'

  if (query.isError) {
    return <EmptyState icon={AlertIcon} tone="rose" title="Can’t open this automation" description={query.error.message} action={<Button variant="secondary" onClick={() => navigate('/whatsapp/automations')}>Back to automations</Button>} />
  }
  if (!automation || !meta.data) return <Skeleton className="h-[30rem] rounded-section" />

  const triggerInfo = meta.data.triggers.find((trigger) => trigger.key === automation.trigger.type)
  const stats = automation.stats ?? {}
  const run = async (name, body, message) => {
    try {
      await action.mutateAsync({ action: name, body })
      toast.success(message)
      setDialog(null)
    } catch (error) {
      if (!dialog) toast.error('Couldn’t do that', error.message)
    }
  }
  const pct = (part) => (stats.sent ? `${Math.round((part / stats.sent) * 1000) / 10}% of sent` : undefined)

  return (
    <div className="flex flex-col gap-5">
      <PageHeader
        title={automation.name}
        eyebrow={`${automation.brandLabel} · ${automation.trigger.label} · version ${automation.version}`}
        actions={
          <>
            <Button variant="ghost" onClick={() => navigate('/whatsapp/automations')}><ChevronLeftIcon size={18} /> All automations</Button>
            {automation.can.edit && <Button variant="secondary" onClick={() => navigate(`/whatsapp/automations/${id}/edit`)}><PencilIcon size={16} /> Edit</Button>}
            {automation.can.duplicate && (
              <Button
                variant="secondary"
                loading={duplicate.isPending}
                onClick={async () => {
                  try {
                    const copy = await duplicate.mutateAsync(id)
                    toast.success('Copied as a new draft')
                    navigate(`/whatsapp/automations/${copy.id}/edit`)
                  } catch (error) {
                    toast.error('Couldn’t copy it', error.message)
                  }
                }}
              >
                <CopyPlusIcon size={16} /> Duplicate
              </Button>
            )}
            {automation.can.submit && <Button onClick={() => setDialog('submit')}>Send for approval</Button>}
            {automation.can.approve && <Button onClick={() => setDialog('approve')}>Review</Button>}
            {automation.can.activate && <Button onClick={() => setDialog('activate')}><PlayIcon size={16} /> Switch on</Button>}
            {automation.can.pause && <Button variant="secondary" onClick={() => setDialog('pause')}><PauseIcon size={16} /> Pause</Button>}
            {automation.can.resume && <Button onClick={() => setDialog('resume')}><PlayIcon size={16} /> Resume</Button>}
            {automation.can.archive && <Button variant="ghost" onClick={() => setDialog('archive')}>Archive</Button>}
          </>
        }
      />
      <AutomationModeBanner serverMode={meta.data.serverMode} />

      <div className="flex flex-wrap items-center gap-2">
        <AutomationStatusPill status={automation.status} mode={automation.mode} />
        {automation.approval.state === 'rejected' && <Pill tone="rose">Changes asked{automation.approval.note ? `: “${automation.approval.note}”` : ''}</Pill>}
        {automation.approval.current && <Pill tone="mint" size="sm">Approved by {automation.approval.decidedBy}</Pill>}
        {automation.status === 'paused' && automation.pauseReason && <Pill tone="sun" size="sm">{automation.pauseReason}</Pill>}
        {automation.description && <span className="text-[0.84375rem] text-ink-2">{automation.description}</span>}
      </div>
      {triggerInfo?.availability !== 'available' && (
        <Alert tone="warning">{triggerInfo?.label} isn’t available: {triggerInfo?.needs ?? 'the CRM doesn’t have this data.'} It can’t be sent for approval or switched on.</Alert>
      )}

      <section aria-label="Numbers" className="grid grid-cols-2 gap-3 sm:grid-cols-4 xl:grid-cols-8">
        <KpiTile label="Journeys started" value={formatCount(stats.triggered)} sub={`${automation.waiting} waiting`} />
        <KpiTile label="Sent" value={formatCount(stats.sent)} />
        <KpiTile label="Delivered" value={formatCount(stats.delivered)} sub={pct(stats.delivered)} />
        <KpiTile label="Read" value={formatCount(stats.read)} sub={pct(stats.read)} />
        <KpiTile label="Failed" value={formatCount(stats.failed)} sub={stats.unconfirmed ? `+${stats.unconfirmed} unconfirmed` : undefined} tone={stats.failed ? 'text-rose-ink' : undefined} />
        <KpiTile label="Not sent" value={formatCount(stats.skipped)} sub={stats.dryRun ? `${formatCount(stats.dryRun)} dry runs` : undefined} />
        <KpiTile label="Conversions" value={stats.measured ? formatCount(stats.conversions) : '–'} sub={stats.measured ? formatInr(stats.revenue) : 'Not measured for order updates'} />
        <KpiTile label="Estimated cost" value={formatInr(knownSum(stats.estimatedCost, stats.costUnknown)) ?? '–'} sub={stats.costUnknown ? `${formatCount(stats.costUnknown)} without a rate, not in the sum` : stats.recordedCost ? `${formatInr(stats.recordedCost)} calculated from delivery reports` : undefined} />
      </section>

      {['draft', 'pending_approval', 'approved', 'paused'].includes(automation.status) && (
        <Card className="gap-4">
          <CardHeader title="Before it can be switched on" subtitle="Dry run: runs every step and sends nothing. Live: sends real messages." />
          <div className="grid gap-5 md:grid-cols-2">
            <section aria-label="Dry run checks" className="flex flex-col gap-2">
              <h3 className="text-[0.8125rem] font-bold text-ink">Dry run {automation.readiness.dryRun.ready ? '· ready' : ''}</h3>
              <ChecksList checks={automation.readiness.dryRun.checks} />
            </section>
            <section aria-label="Live checks" className="flex flex-col gap-2">
              <h3 className="text-[0.8125rem] font-bold text-ink">Live {automation.readiness.live.ready ? '· ready' : ''}</h3>
              <ChecksList checks={automation.readiness.live.checks} />
            </section>
          </div>
        </Card>
      )}

      <div role="tablist" aria-label="Automation sections" className="flex w-fit max-w-full gap-1 overflow-x-auto rounded-control border border-line bg-surface p-1 shadow-xs scrollbar-thin">
        {tabs.map((item) => (
          <button
            key={item.key}
            type="button"
            role="tab"
            aria-selected={tab === item.key}
            onClick={() => setParams((current) => { const next = new URLSearchParams(current); next.set('tab', item.key); return next }, { replace: true })}
            className={cn('flex h-10 flex-none items-center rounded-[10px] px-4 text-[0.84375rem] font-semibold whitespace-nowrap', focusRing, tab === item.key ? 'bg-accent-tint text-accent-ink' : 'text-ink-3 hover:text-ink')}
          >
            {item.label}
          </button>
        ))}
      </div>

      <Card className="min-w-0 gap-4" role="tabpanel">
        {tab === 'flow' && (
          <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_18rem]">
            <FlowView trigger={automation.trigger} triggerInfo={triggerInfo} steps={automation.steps} context={{ templates: templates.data ?? [], fields: meta.data.conditionFields }} className="rounded-section bg-page p-4" />
            <dl className="flex flex-col gap-3 text-[0.8125rem]">
              <div><dt className="font-semibold text-muted">Quiet hours</dt><dd className="text-ink">{automation.quietHours?.enabled ? `${automation.quietHours.start}–${automation.quietHours.end} IST` : 'None'}</dd></div>
              <div><dt className="font-semibold text-muted">Don’t repeat within</dt><dd className="text-ink">{automation.frequency?.cooldownHours ? `${automation.frequency.cooldownHours} hours` : 'No limit'}</dd></div>
              <div><dt className="font-semibold text-muted">Allowed templates</dt><dd className="text-ink">{triggerInfo?.categories.map((c) => c.toLowerCase()).join(' or ')}</dd></div>
              {automation.activatedAt && <div><dt className="font-semibold text-muted">Switched on</dt><dd className="text-ink">{formatDateTime(automation.activatedAt)}{automation.activatedBy ? ` by ${automation.activatedBy}` : ''}</dd></div>}
              <div><dt className="font-semibold text-muted">Created</dt><dd className="text-ink">{formatDateTime(automation.createdAt)}{automation.createdBy ? ` by ${automation.createdBy}` : ''}</dd></div>
            </dl>
          </div>
        )}
        {tab === 'journeys' && <Journeys automation={automation} onOpen={setRunId} />}
        {tab === 'failures' && <Failures automation={automation} onOpen={setRunId} />}
        {tab === 'preview' && <PreviewPanel automation={automation} />}
        {tab === 'history' && <History automation={automation} />}
      </Card>

      {dialog === 'submit' && (
        <NoteDialog title="Send for approval?" description="Someone with approval rights checks it. Changing it afterwards brings it back to draft." confirmLabel="Send for approval" busy={action.isPending} error={action.error} onClose={() => setDialog(null)} onConfirm={(note) => run('submit', note ? { note } : {}, 'Sent for approval')} />
      )}
      {dialog === 'approve' && (
        <ApproveDialog automation={automation} busy={action.isPending} error={action.error} onClose={() => setDialog(null)} onDecide={(decision, note) => run('approval', { decision, ...(note && { note }) }, decision === 'approve' ? 'Approved' : 'Changes asked')} />
      )}
      {dialog === 'activate' && (
        <ActivateDialog automation={automation} serverMode={meta.data.serverMode} busy={action.isPending} error={action.error} onClose={() => setDialog(null)} onConfirm={(mode) => run('activate', { mode, confirm: true }, mode === 'live' ? 'Switched on (live)' : 'Switched on (dry run)')} />
      )}
      {dialog === 'pause' && (
        <NoteDialog title="Pause this automation?" description="No new journeys start and waiting ones hold. Events while paused aren’t picked up later." confirmLabel="Pause" busy={action.isPending} error={action.error} onClose={() => setDialog(null)} onConfirm={(note) => run('pause', note ? { note } : {}, 'Paused')} />
      )}
      {dialog === 'resume' && (
        <ConfirmDialog open title="Resume this automation?" confirmLabel="Resume" busy={action.isPending} error={action.error?.message} onClose={() => setDialog(null)} onConfirm={() => run('resume', {}, 'Resumed')}>
          Its checks run again first. Journeys that were holding carry on; anything too late is skipped, never sent late.
        </ConfirmDialog>
      )}
      {dialog === 'archive' && (
        <NoteDialog title="Archive this automation?" description="It stops for good and every waiting journey is ended. Its numbers and history stay." confirmLabel="Archive" tone="danger" busy={action.isPending} error={action.error} onClose={() => setDialog(null)} onConfirm={(note) => run('archive', note ? { note } : {}, 'Archived')} />
      )}
      {runId && <JourneyDialog runId={runId} canCancel={automation.can.cancelRuns} onClose={() => setRunId(null)} />}
    </div>
  )
}

function ApproveDialog({ automation, onDecide, onClose, busy, error }) {
  const [note, setNote] = useState('')
  return (
    <Dialog
      open
      onClose={onClose}
      title={`Review “${automation.name}”`}
      description={`Sent by ${automation.approval.requestedBy ?? 'someone'} ${formatDateTime(automation.approval.requestedAt)}. Approving lets someone with switch-on rights turn it on.`}
      size="lg"
      busy={busy}
      dismissOnBackdrop={false}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={busy}>Cancel</Button>
          <Button variant="danger" onClick={() => onDecide('reject', note.trim())} disabled={busy || note.trim().length === 0}>Ask for changes</Button>
          <Button onClick={() => onDecide('approve', note.trim())} loading={busy}>Approve</Button>
        </>
      }
    >
      <div className="flex flex-col gap-4">
        <ChecksList checks={automation.readiness.dryRun.checks.filter((check) => !['approval', 'server'].includes(check.key))} />
        <FormField id="decision-note" label="Note" hint="Needed when asking for changes.">
          <Textarea id="decision-note" rows={3} maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} />
        </FormField>
        {error && <Alert>{error.message}</Alert>}
      </div>
    </Dialog>
  )
}
