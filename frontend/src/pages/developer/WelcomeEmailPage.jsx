import { useId, useState } from 'react'
import { useSendWelcome, useSendWelcomeTest, useWelcomePreview, useWelcomeStatus } from '../../api/help'
import { useAuth } from '../../auth/useAuth'
import { PageHeader } from '../../components/PageHeader'
import { useConfirm } from '../../components/confirm/useConfirm'
import { useToast } from '../../components/toast/useToast'
import { Alert } from '../../components/ui/Alert'
import { Button } from '../../components/ui/Button'
import { Card, CardHeader } from '../../components/ui/Card'
import { Checkbox } from '../../components/ui/Checkbox'
import { FormField } from '../../components/ui/FormField'
import { Select } from '../../components/ui/Select'
import { Skeleton } from '../../components/ui/Skeleton'
import { formatRelativeTime } from '../../lib/format'

const number = new Intl.NumberFormat('en-IN')
// Emails are white in every theme, so the preview is too.
const EMAIL_FRAME = 'h-[40rem] w-full rounded-control border border-line bg-white' // theme-ok: an email

function Count({ label, value, hint }) {
  return (
    <div className="flex flex-col gap-1 rounded-control border border-line px-4 py-3.5">
      <span className="text-[0.75rem] font-semibold text-muted">{label}</span>
      <span className="text-2xl font-bold tabular-nums">{number.format(value ?? 0)}</span>
      {hint && <span className="text-[0.75rem] text-muted">{hint}</span>}
    </div>
  )
}

/**
 * Developer → Emails → Welcome email: the guide each person gets (only their parts of the CRM), a preview
 * per role, a test to yourself, and sending to everyone (also from Fresh start).
 */
export function WelcomeEmailPage({ embedded = false }) {
  const { user } = useAuth()
  const status = useWelcomeStatus()
  const data = status.data
  const [roleId, setRoleId] = useState('')
  const shownRole = roleId || user?.role?.id || data?.roles?.[0]?.id
  const preview = useWelcomePreview(shownRole)
  const test = useSendWelcomeTest()
  const send = useSendWelcome()
  const confirm = useConfirm()
  const toast = useToast()
  const [again, setAgain] = useState(false)
  const roleSelect = useId()
  const job = data?.job
  const running = Boolean(job && !job.done)
  const toSend = again ? (data?.sent ?? 0) + (data?.waiting ?? 0) : (data?.waiting ?? 0)

  async function sendTest() {
    try {
      const result = await test.mutateAsync()
      toast.success('Test sent', `Check ${result.to}.`)
    } catch (error) {
      toast.error("Couldn't send the test", error.message)
    }
  }

  async function sendAll() {
    const done = await confirm({
      title: `Send the welcome email to ${number.format(toSend)} people?`,
      body: again
        ? 'Everyone with an email address gets it, including people who already had it.'
        : 'Everyone who hasn’t had it yet gets it. People who already had it are skipped.',
      confirmLabel: 'Send',
      action: () => send.mutateAsync(again),
    })
    if (done) toast.success('Sending', 'It goes out in the background; the progress shows here.')
  }

  return (
    <div className="flex flex-col gap-6">
      {!embedded && <PageHeader title="Welcome email" eyebrow="Developer" />}

      {status.isError && <Alert>{status.error.message}</Alert>}
      {data && !data.emailOn && <Alert tone="warning">Email isn’t set up on the server, so nothing can be sent.</Alert>}

      <Card className="gap-5">
        <CardHeader
          title="Who has it"
          subtitle="Each person gets the email once. It is also sent when you press Fresh start with “Also send everyone the welcome email” ticked."
        />
        {status.isPending ? (
          <Skeleton className="h-24 w-full rounded-control" />
        ) : (
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <Count label="Active staff" value={data.active} />
            <Count label="Already sent" value={data.sent} />
            <Count label="Still to send" value={data.waiting} />
            <Count label="No usable email" value={data.noEmail} hint="Skipped" />
          </div>
        )}
        {job && (
          <p className="text-[0.84375rem] text-ink-2">
            {running
              ? `Sending… ${number.format(job.sent)} of ${number.format(job.total)} sent${job.failed ? `, ${job.failed} failed` : ''}.`
              : `Last run ${formatRelativeTime(job.finishedAt ?? job.startedAt)} by ${job.startedBy}: ${number.format(job.sent)} sent${job.failed ? `, ${job.failed} failed` : ''}.`}
          </p>
        )}
        <div className="flex flex-wrap items-center gap-3">
          <Button variant="secondary" loading={test.isPending} onClick={sendTest}>
            Send me a test
          </Button>
          <Button onClick={sendAll} disabled={!data || running || toSend === 0 || !data.emailOn}>
            {toSend ? `Send to ${number.format(toSend)} people` : 'Everyone has it'}
          </Button>
          <label className="flex items-center gap-2 text-[0.8125rem] text-ink-2">
            <Checkbox checked={again} onChange={(event) => setAgain(event.target.checked)} />
            Send again to people who already had it
          </label>
        </div>
      </Card>

      <Card className="gap-4">
        <CardHeader
          title="Preview"
          subtitle="What a person with this role gets: only the parts of the CRM their role can use, how to sign in, and how to get help."
          action={
            data?.roles && (
              <div className="w-60">
                <FormField id={roleSelect} label="Role">
                  <Select id={roleSelect} value={shownRole ?? ''} onChange={(event) => setRoleId(event.target.value)}>
                    {data.roles.map((role) => (
                      <option key={role.id} value={role.id}>
                        {role.name}
                      </option>
                    ))}
                  </Select>
                </FormField>
              </div>
            )
          }
        />
        {preview.data ? (
          <>
            <p className="text-[0.8125rem] text-muted">
              <span className="font-semibold text-ink">Subject:</span> {preview.data.subject}
            </p>
            <iframe
              title="Welcome email preview"
              srcDoc={preview.data.html}
              sandbox=""
              className={EMAIL_FRAME}
            />
          </>
        ) : (
          <Skeleton className="h-96 w-full rounded-control" />
        )}
      </Card>
    </div>
  )
}
