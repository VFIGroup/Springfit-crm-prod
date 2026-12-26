import { useState } from 'react'
import { useBackups } from '../../api/backups'
import { PageHeader } from '../../components/PageHeader'
import { AlertIcon, CheckCircleIcon, HelpIcon, ShieldCheckIcon, XCircleIcon } from '../../components/icons'
import { Alert } from '../../components/ui/Alert'
import { Button } from '../../components/ui/Button'
import { Card, CardHeader } from '../../components/ui/Card'
import { EmptyState } from '../../components/ui/EmptyState'
import { Pill } from '../../components/ui/Pill'
import { Skeleton } from '../../components/ui/Skeleton'
import { cn } from '../../lib/cn'
import { formatDateTime, formatRelativeTime, plural } from '../../lib/format'

const number = new Intl.NumberFormat('en-IN')
const SHOWN = 15

const STATES = {
  healthy: { tone: 'mint', label: 'Healthy' },
  warning: { tone: 'sun', label: 'Needs a look' },
  critical: { tone: 'rose', label: 'Needs attention now' },
  off: { tone: 'neutral', label: 'Not set up' },
}
const RUN_STATUS = {
  ok: { tone: 'mint', label: 'Done' },
  failed: { tone: 'rose', label: 'Failed' },
  running: { tone: 'sky', label: 'Running' },
}
const TIERS = { daily: 'Daily', weekly: 'Weekly', monthly: 'Monthly' }

const size = (bytes) => {
  if (bytes == null) return null
  const megabytes = bytes / 1024 ** 2
  if (megabytes >= 1024) return `${(megabytes / 1024).toFixed(1)} GB`
  return megabytes >= 1 ? `${megabytes.toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`
}
const duration = (seconds) => {
  if (seconds == null) return null
  return seconds < 60 ? `${seconds} s` : `${Math.floor(seconds / 60)} min ${seconds % 60} s`
}

function Fact({ label, value, hint }) {
  return (
    <div className="flex flex-col gap-1 rounded-control border border-line px-4 py-3.5">
      <span className="text-[0.75rem] font-semibold text-muted">{label}</span>
      <span className="text-lg font-bold">{value}</span>
      {hint && <span className="text-[0.75rem] text-muted">{hint}</span>}
    </div>
  )
}

/** One protection of the bucket: on, off, or not known (the server may not look). */
function Protection({ value, title, detail }) {
  const Icon = value === true ? CheckCircleIcon : value === false ? XCircleIcon : HelpIcon
  return (
    <li className="flex items-start gap-3">
      <Icon size={18} className={cn('mt-0.5 flex-none', value === true ? 'text-mint-ink' : value === false ? 'text-rose-ink' : 'text-muted')} />
      <span className="flex min-w-0 flex-col">
        <span className="text-[0.875rem] font-semibold">
          {title}
          <span className="sr-only">{value === true ? ': on' : value === false ? ': off' : ': not known'}</span>
        </span>
        <span className="text-[0.78125rem] text-muted">{value == null ? 'Not checked yet.' : value ? detail : 'Off. See docs/backups.md.'}</span>
      </span>
    </li>
  )
}

/** What a run did, in one line. */
function resultOf(run) {
  if (run.problem) return run.problem
  if (run.status === 'running') return 'Working…'
  const parts =
    run.kind === 'backup'
      ? [size(run.bytes), run.documents != null && `${number.format(run.documents)} records`]
      : [
          run.documents != null && `${number.format(run.documents)} records restored`,
          run.decryptedSamples > 0 && `${run.decryptedSamples} encrypted fields read`,
        ]
  if (run.settingsMissing > 0) parts.push(`${plural(run.settingsMissing, 'settings file')} not found`)
  return parts.filter(Boolean).join(' · ')
}

function Run({ run }) {
  const status = RUN_STATUS[run.status] ?? RUN_STATUS.running
  return (
    <li className="grid gap-x-4 gap-y-1.5 border-b border-line-soft px-6 py-3.5 last:border-0 sm:grid-cols-[11rem_minmax(0,1fr)_auto] sm:items-center">
      <span className="flex flex-col">
        <span className="text-[0.875rem] font-semibold">{run.kind === 'backup' ? 'Backup' : 'Restore test'}</span>
        <span className="text-[0.75rem] text-muted">{formatDateTime(run.startedAt)}</span>
      </span>
      <span className={cn('text-[0.8125rem]', run.problem ? 'text-rose-ink' : 'text-ink-2')}>
        {resultOf(run)}
        {run.seconds != null && <span className="text-muted"> · {duration(run.seconds)}</span>}
      </span>
      <span className="flex flex-wrap items-center gap-1.5">
        {run.tiers.map((tier) => (
          <Pill key={tier} tone="neutral" size="sm">
            {TIERS[tier] ?? tier}
          </Pill>
        ))}
        <Pill tone={status.tone} size="sm">
          {status.label}
        </Pill>
      </span>
    </li>
  )
}

/**
 * Developer → Backups: is the CRM backed up, and can the backups be restored? Only to look at:
 * backups run by themselves at night, and restoring is done on the server (docs/disaster-recovery.md).
 */
export function BackupsPage() {
  const backups = useBackups()
  const [all, setAll] = useState(false)
  const data = backups.data
  const state = STATES[data?.state] ?? STATES.off
  const { lastBackup, lastTest, bucket, keep } = data ?? {}

  return (
    <div className="flex flex-col gap-6">
      <PageHeader title="Backups" eyebrow="Developer" badge={data && <Pill tone={state.tone}>{state.label}</Pill>} />

      {backups.isError && <Alert>{backups.error.message}</Alert>}
      {backups.isPending && <Skeleton className="h-64 w-full rounded-section" />}

      {data?.problems.map((problem) => (
        <Alert key={problem.key} tone={problem.critical ? 'error' : 'warning'} className="flex items-start gap-3">
          <AlertIcon size={18} className="mt-0.5 flex-none" />
          <span>
            <b>{problem.title}.</b> {problem.detail}
          </span>
        </Alert>
      ))}

      {data?.state === 'off' && (
        <Card>
          <EmptyState
            icon={ShieldCheckIcon}
            title="Automatic backups aren’t set up here"
            description="They need a private Amazon S3 bucket and two keys. The steps are in docs/backups.md."
          />
        </Card>
      )}

      {data && data.state !== 'off' && (
        <>
          <Card className="gap-5">
            <CardHeader
              title="Every night, away from the server"
              subtitle="The database and the server’s settings are encrypted here first, then sent to a private Amazon S3 bucket."
            />
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
              <Fact
                label="Last good backup"
                value={lastBackup ? formatRelativeTime(lastBackup.startedAt) : 'None yet'}
                hint={lastBackup && formatDateTime(lastBackup.startedAt)}
              />
              <Fact
                label="Size"
                value={size(lastBackup?.bytes) ?? '–'}
                hint={lastBackup && `${number.format(lastBackup.documents)} records in ${plural(lastBackup.collections, 'collection')}`}
              />
              <Fact
                label="Last restore test passed"
                value={lastTest ? formatRelativeTime(lastTest.startedAt) : 'None yet'}
                hint={lastTest ? `${number.format(lastTest.documents)} records came back` : 'Runs every Sunday night'}
              />
              <Fact label="Kept" value={`${keep.daily} / ${keep.weekly} / ${keep.monthly}`} hint="days / weeks / months" />
            </div>
          </Card>

          <Card className="gap-4">
            <CardHeader title="Protection" subtitle="Checked at every backup." />
            <ul className="grid gap-4 sm:grid-cols-2">
              <Protection value={bucket?.private} title="Private" detail="All public access to the bucket is blocked." />
              <Protection value={bucket?.locked} title="Locked" detail="A new backup can’t be deleted for the first days." />
              <Protection value={bucket?.versioned} title="Versioned" detail="An overwritten backup can be brought back." />
              <Protection
                value={bucket?.retentionMatches}
                title="Cleaned up on time"
                detail="Old backups are deleted after the days, weeks and months above."
              />
            </ul>
          </Card>
        </>
      )}

      {data && (data.state !== 'off' || data.runs.length > 0) && (
        <Card className="gap-4 px-0 py-0">
          <CardHeader className="px-6 pt-6" title="History" subtitle="Backups and restore tests, newest first." />
          {data.runs.length === 0 ? (
            <p className="px-6 pb-6 text-[0.875rem] text-muted">Nothing has run yet.</p>
          ) : (
            <ul className="border-t border-line-soft">
              {(all ? data.runs : data.runs.slice(0, SHOWN)).map((run) => (
                <Run key={run.id} run={run} />
              ))}
            </ul>
          )}
          {!all && data.runs.length > SHOWN && (
            <div className="px-6 pb-5">
              <Button variant="secondary" size="sm" onClick={() => setAll(true)}>
                Show {data.runs.length - SHOWN} more
              </Button>
            </div>
          )}
        </Card>
      )}
    </div>
  )
}
