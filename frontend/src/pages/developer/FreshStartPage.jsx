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
  const aside = data?.setAside

  const [sendWelcome, setSendWelcome] = useState(can(P.WELCOME_SEND))

  async function start() {
    const done = await confirm({
      title: 'Start fresh now?',
      body:
        `From this moment, sales staff stop seeing ${number.format(aside.total)} older leads (${number.format(aside.open)} still open). ` +
        'They only see leads that arrive from now on, and old customers who enquire again. Admin, Super Admin and ' +
        'Developer still see everything. Nothing is deleted, and you can undo it here.' +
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
          ? `Everyone’s screens have reloaded. The welcome email is going to ${welcome.total} people.`
          : 'Everyone’s open screens have reloaded their leads.',
      )
    }
  }

  async function undo() {
    const done = await confirm({
      title: 'Show every lead to everyone again?',
      body: 'Sales staff will see their older leads again, as before the fresh start.',
      confirmLabel: 'Undo fresh start',
      action: () => setFreshStart.mutateAsync({ on: false }),
    })
    if (done) toast.success('Fresh start undone', 'Everyone sees every lead again.')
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
          title={started ? 'Leads set aside from sales staff' : 'What a fresh start sets aside'}
          subtitle={
            started
              ? `Started ${formatDateTime(data.startedAt)}${data.startedBy ? ` by ${data.startedBy.name}` : ''}. ${number.format(data.setAsideAtStart)} leads were set aside then; the number drops as old customers come back.`
              : 'If you press it now, these leads stop showing for sales staff. Counts update every 30 seconds.'
          }
        />
        {status.isPending ? (
          <Skeleton className="h-24 w-full rounded-control" />
        ) : (
          aside && (
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
              <Count label="Leads set aside" value={aside.total} hint="All older leads (not History imports)" />
              <Count label="Still open" value={aside.open} hint={`${number.format(aside.withOwner)} with ${number.format(aside.owners)} people`} />
              <Count label="Waiting for an owner" value={aside.waiting} hint="Distribution leaves these alone" />
              <Count label="History imports" value={aside.history} hint="Already out of the working lists" />
            </div>
          )
        )}
        <ul className="flex list-disc flex-col gap-1.5 pl-5 text-[0.84375rem] text-ink-2">
          <li>Sales staff see only leads that arrive after it, and older leads that come back: the customer enquires or writes on WhatsApp again, or someone gives the lead to them.</li>
          <li>Admin, Super Admin and Developer keep seeing every lead (the role permission “See leads from before the fresh start”).</li>
          <li>Distribution and the IVR desk don’t give out older leads, and older leads don’t count towards anyone’s open-lead limit.</li>
          <li>Nothing is changed or deleted. Undo shows every lead to everyone again.</li>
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
              <Button onClick={start} disabled={!aside}>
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
