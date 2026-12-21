import { useState } from 'react'
import { useFreshStart, useSetFreshStart } from '../../api/leads'
import { useAuth } from '../../auth/useAuth'
import { P } from '../../constants/permissions'
import { Checkbox } from '../../components/ui/Checkbox'
import { PageHeader } from '../../components/PageHeader'
import { useConfirm } from '../../components/confirm/useConfirm'
import { useToast } from '../../components/toast/useToast'
import { Alert } from '../../components/ui/Alert'
import { AnimatedNumber } from '../../components/ui/AnimatedNumber'
import { Button } from '../../components/ui/Button'
import { Card, CardHeader } from '../../components/ui/Card'
import { Pill } from '../../components/ui/Pill'
import { Skeleton } from '../../components/ui/Skeleton'
import { formatDateTime, formatRelativeTime } from '../../lib/format'

const number = new Intl.NumberFormat('en-IN')

function Count({ label, value, hint }) {
  return (
    <div className="flex flex-col gap-1 rounded-control border border-line px-4 py-3.5">
      <span className="text-[0.75rem] font-semibold text-muted">{label}</span>
      <span className="text-2xl font-bold tabular-nums">
        <AnimatedNumber value={value} format={(value) => number.format(Math.round(value))} />
      </span>
      {hint && <span className="text-[0.75rem] text-muted">{hint}</span>}
    </div>
  )
}

/**
 * Developer → Fresh start. Pressed once, when the team is in the CRM: from that moment sales staff
 * only see new leads (and old customers who come back). Admin, Super Admin and Developer still see
 * every lead. Nothing is deleted, so it can be undone.
 */
export function FreshStartPage() {
  const { can } = useAuth()
  const status = useFreshStart()
  const setFreshStart = useSetFreshStart()
  const confirm = useConfirm()
  const toast = useToast()
  const data = status.data
  const started = Boolean(data?.startedAt)
  const preview = data?.preview
  const moved = data?.moved

  const [sendWelcome, setSendWelcome] = useState(can(P.WELCOME_SEND))

  async function start() {
    const done = await confirm({
      title: 'Start fresh now?',
      body:
        `All ${number.format(preview.total)} leads in the CRM (${number.format(preview.open)} still open) move to History. ` +
        'Every list, queue and the dashboard start empty; new leads, and old customers who enquire again, show as usual. ' +
        'Nothing is deleted: Admin, Super Admin and Developer can still open them under History, and you can undo it here.' +
        (sendWelcome ? ' Everyone who hasn’t had it also gets the welcome email.' : ''),
      confirmLabel: 'Start fresh',
      tone: 'danger',
      action: () => setFreshStart.mutateAsync({ on: true, sendWelcome }),
    })
    if (done) {
      const welcome = done.result?.welcome
      toast.success(
        'Fresh start is on',
        welcome?.total
          ? `All leads are in History and everyone’s screens have reloaded. The welcome email is going to ${welcome.total} people.`
          : 'All leads are in History and everyone’s open screens have reloaded.',
      )
    }
  }

  async function undo() {
    const done = await confirm({
      title: 'Bring every lead back from History?',
      body: 'The leads the fresh start moved to History go back to the working lists, and sales staff see their older leads again. Leads that were History imports before stay in History.',
      confirmLabel: 'Undo fresh start',
      action: () => setFreshStart.mutateAsync({ on: false }),
    })
    if (done) toast.success('Fresh start undone', 'The leads are back in the working lists.')
  }

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="Fresh start"
        eyebrow="Developer"
        badge={data && (started ? <Pill tone="mint">On since {formatRelativeTime(data.startedAt)}</Pill> : <Pill tone="neutral">Not started</Pill>)}
      />

      {status.isError && <Alert>{status.error.message}</Alert>}

      <Card className="gap-5">
        <CardHeader
          title={started ? 'Leads moved to History' : 'What a fresh start does'}
          subtitle={
            started
              ? `Started ${formatDateTime(data.startedAt)}${data.startedBy ? ` by ${data.startedBy.name}` : ''}. ${number.format(data.movedAtStart)} leads moved to History then; old customers who come back leave History by themselves.`
              : 'If you press it now, all these leads move to History. Counts update every 30 seconds.'
          }
        />
        {status.isPending ? (
          <Skeleton className="h-24 w-full rounded-control" />
        ) : started ? (
          moved && (
            <div className="grid gap-3 sm:grid-cols-3">
              <Count label="Moved to History" value={moved.total} />
              <Count label="Still in History" value={moved.stillInHistory} />
              <Count label="Came back" value={moved.back} hint="Enquired again, or given to someone" />
            </div>
          )
        ) : (
          preview && (
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
              <Count label="Leads that move to History" value={preview.total} hint="Every lead in the working lists" />
              <Count label="Still open" value={preview.open} hint={`${number.format(preview.withOwner)} with ${number.format(preview.owners)} people`} />
              <Count label="Waiting for an owner" value={preview.waiting} />
              <Count label="Already in History" value={preview.history} hint="Imports from before the CRM" />
            </div>
          )
        )}
        <ul className="flex list-disc flex-col gap-1.5 pl-5 text-[0.84375rem] text-ink-2">
          <li>Every lead moves to History: the Leads tabs, follow-ups, the IVR desk, Distribution and the dashboard start empty.</li>
          <li>New leads come in as usual. An old lead leaves History by itself when the customer enquires or writes on WhatsApp again, or when someone gives it to a person.</li>
          <li>Admin, Super Admin and Developer can still open every old lead under History; sales staff don’t see them (the role permission “See leads from before the fresh start”).</li>
          <li>Nothing is deleted. Undo brings every moved lead back to the working lists.</li>
        </ul>
      </Card>

      <Card className="gap-4">
        <CardHeader
          title={started ? 'Undo' : 'Start'}
          subtitle={
            data?.staff
              ? `${number.format(data.staff.online)} of ${number.format(data.staff.active)} staff are in the CRM right now. Open screens reload their leads as soon as you press it.`
              : undefined
          }
        />
        <div>
          {started ? (
            <Button variant="secondary" onClick={undo} disabled={!data}>
              Undo fresh start
            </Button>
          ) : (
            <div className="flex flex-wrap items-center gap-4">
              <Button onClick={start} disabled={!preview}>
                Start fresh now
              </Button>
              {can(P.WELCOME_SEND) && (
                <label className="flex items-center gap-2 text-[0.84375rem] text-ink-2">
                  <Checkbox checked={sendWelcome} onChange={(event) => setSendWelcome(event.target.checked)} />
                  Also send everyone the welcome email
                </label>
              )}
            </div>
          )}
        </div>
      </Card>
    </div>
  )
}
