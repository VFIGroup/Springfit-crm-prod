import { Link } from 'react-router'
import { useAutomationRun, useCancelRun } from '../../../api/automations'
import { useToast } from '../../../components/toast/useToast'
import { Alert } from '../../../components/ui/Alert'
import { Button } from '../../../components/ui/Button'
import { Dialog } from '../../../components/ui/Dialog'
import { Pill } from '../../../components/ui/Pill'
import { Skeleton } from '../../../components/ui/Skeleton'
import { formatDateTime, formatInr, RUN_STATUS_INFO, SEND_STATUS_INFO, STEP_LABELS, titleCase } from './automationFormat'

const OUTCOME_TONES = { sent: 'mint', delivered: 'mint', read: 'lavender', dry_run: 'lavender', yes: 'mint', no: 'neutral', skipped: 'neutral', failed: 'rose', unconfirmed: 'sun', retry: 'sun', held: 'sun', waiting: 'sky', cancelled: 'neutral' }

/** One customer's journey: every step it took, and each message with its delivery ticks. */
export function JourneyDialog({ runId, canCancel, onClose }) {
  const toast = useToast()
  const query = useAutomationRun(runId)
  const cancel = useCancelRun()
  const run = query.data
  return (
    <Dialog
      open
      onClose={onClose}
      placement="right"
      size="lg"
      title={run ? run.who?.title ?? 'Journey' : 'Journey'}
      description={run ? `${run.who?.detail ?? ''}${run.dryRun ? ' · dry run' : ''}` : undefined}
      busy={cancel.isPending}
      footer={
        <>
          {run?.status === 'waiting' && canCancel && (
            <Button
              variant="danger"
              loading={cancel.isPending}
              onClick={async () => {
                try {
                  await cancel.mutateAsync(runId)
                  toast.success('Journey stopped')
                } catch (error) {
                  toast.error('Couldn’t stop it', error.message)
                }
              }}
            >
              Stop this journey
            </Button>
          )}
          <Button variant="secondary" onClick={onClose}>Close</Button>
        </>
      }
    >
      {query.isError ? (
        <Alert>{query.error.message}</Alert>
      ) : !run ? (
        <Skeleton className="h-64 rounded-control" />
      ) : (
        <div className="flex flex-col gap-5">
          <div className="flex flex-wrap items-center gap-2 text-[0.8125rem] text-ink-2">
            <Pill tone={RUN_STATUS_INFO[run.status]?.tone ?? 'neutral'} size="sm">{RUN_STATUS_INFO[run.status]?.label ?? run.status}</Pill>
            <span>{run.triggerLabel} · {formatDateTime(run.eventAt ?? run.createdAt)}</span>
            {run.status === 'waiting' && run.nextAt && <span>· next step {formatDateTime(run.nextAt)}</span>}
            {run.endLabel && run.status !== 'completed' && <span>· {run.endLabel}</span>}
            {run.who?.leadId && <Link to={`/leads?lead=${run.who.leadId}`} className="font-semibold text-accent-ink hover:underline">Open lead</Link>}
          </div>
          <section aria-label="Steps taken" className="flex flex-col gap-2">
            <h3 className="text-[0.8125rem] font-bold text-ink">Steps taken</h3>
            <ol className="flex flex-col gap-2.5 border-l border-line pl-4">
              {run.journey.map((entry, index) => (
                <li key={index} className="relative flex flex-col">
                  <span aria-hidden className="absolute top-1.5 -left-[1.3rem] size-2 rounded-full bg-line" />
                  <span className="flex flex-wrap items-center gap-2 text-[0.8125rem]">
                    <span className="font-semibold text-ink">{STEP_LABELS[entry.type] ?? titleCase(entry.type)}</span>
                    {entry.outcome && <Pill tone={OUTCOME_TONES[entry.outcome] ?? 'neutral'} size="sm">{SEND_STATUS_INFO[entry.outcome]?.label ?? titleCase(entry.outcome)}</Pill>}
                  </span>
                  {entry.detail && <span className="text-[0.78125rem] text-ink-2">{entry.detail}</span>}
                  <span className="text-[0.75rem] text-muted">{formatDateTime(entry.at)}</span>
                </li>
              ))}
            </ol>
          </section>
          <section aria-label="Messages" className="flex flex-col gap-2">
            <h3 className="text-[0.8125rem] font-bold text-ink">Messages</h3>
            {run.sends.length === 0 ? (
              <p className="text-[0.8125rem] text-muted">No message yet.</p>
            ) : (
              <ul className="flex flex-col gap-2">
                {run.sends.map((send) => (
                  <li key={send.id} className="flex flex-col gap-1 rounded-control border border-line px-3.5 py-2.5 text-[0.8125rem]">
                    <span className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-semibold text-ink">{send.template?.name ?? 'Template'}</span>
                      <Pill tone={SEND_STATUS_INFO[send.status]?.tone ?? 'neutral'} size="sm">{SEND_STATUS_INFO[send.status]?.label ?? send.status}</Pill>
                    </span>
                    {send.skipLabel && <span className="text-ink-2">{send.skipLabel}</span>}
                    {send.error?.title && <span className="text-rose-ink">{send.error.title}{send.error.code ? ` (${send.error.code})` : ''}</span>}
                    <span className="text-[0.75rem] text-muted">
                      {[
                        send.sentAt && `Sent ${formatDateTime(send.sentAt)}`,
                        send.deliveredAt && `delivered ${formatDateTime(send.deliveredAt)}`,
                        send.readAt && `read ${formatDateTime(send.readAt)}`,
                        send.failedAt && `failed ${formatDateTime(send.failedAt)}`,
                        !send.sentAt && formatDateTime(send.at),
                        send.estimate !== null && send.estimate !== undefined && `est. ${formatInr(send.estimate)}`,
                      ]
                        .filter(Boolean)
                        .join(' · ')}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </div>
      )}
    </Dialog>
  )
}
