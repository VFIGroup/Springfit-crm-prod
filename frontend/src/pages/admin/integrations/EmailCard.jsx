import { useEmailIntegration, useSendTestEmail, useUpdateEmailSecurity } from '../../../api/integrations'
import { MailIcon } from '../../../components/icons'
import { useToast } from '../../../components/toast/useToast'
import { useConfirm } from '../../../components/confirm/useConfirm'
import { Button } from '../../../components/ui/Button'
import { Card, CardHeader } from '../../../components/ui/Card'
import { Pill } from '../../../components/ui/Pill'
import { Skeleton } from '../../../components/ui/Skeleton'
import { Switch } from '../../../components/ui/Switch'

/**
 * Account emails (welcome links, forgot password, password changed), sent through AWS SES.
 * Credentials live only in the server settings; this card shows the status and sends a test.
 */
export function EmailCard() {
  const toast = useToast()
  const confirm = useConfirm()
  const status = useEmailIntegration()
  const sendTest = useSendTestEmail()
  const updateSecurity = useUpdateEmailSecurity()
  const email = status.data?.email
  const codeOn = Boolean(status.data?.security?.passwordChangeCode)
  const signInOn = status.data?.security?.emailSignIn !== false

  async function toggleSignIn(next) {
    const done = await confirm({
      title: next ? 'Let people sign in with an email code?' : 'Switch off signing in with an email code?',
      body: next
        ? 'The login screen offers “Sign in with an email code”: people get a 6-digit code at their work email and sign in without their password.'
        : 'Everyone signs in with their password only. People who forgot it use “Forgot password?”.',
      confirmLabel: next ? 'Turn on' : 'Turn off',
      tone: next ? 'primary' : 'danger',
      action: () => updateSecurity.mutateAsync({ emailSignIn: next }),
    })
    if (done) toast.success(done.result?.message ?? 'Saved')
  }

  async function toggleCode(next) {
    const done = await confirm({
      title: next ? 'Require an emailed code to change passwords?' : 'Stop requiring an emailed code?',
      body: next
        ? 'Everyone who changes their password gets a 6-digit code by email first. People whose email address can’t receive mail won’t be able to change their password.'
        : 'People can change their password with just their current password.',
      confirmLabel: next ? 'Turn on' : 'Turn off',
      tone: next ? 'primary' : 'danger',
      action: () => updateSecurity.mutateAsync({ passwordChangeCode: next }),
    })
    if (done) toast.success(done.result?.message ?? 'Saved')
  }

  async function test() {
    try {
      const to = await sendTest.mutateAsync()
      toast.success('Test email sent', `Check ${to} (and spam, the first time).`)
    } catch (error) {
      toast.error('Test email failed', error.message)
    }
  }

  return (
    <Card className="gap-4">
      <CardHeader
        title="Email"
        subtitle="Welcome links for new people, forgot password and password-changed emails."
        action={
          email?.enabled && (
            <Button variant="secondary" onClick={test} loading={sendTest.isPending} className="gap-2">
              <MailIcon size={17} />
              Send me a test email
            </Button>
          )
        }
      />
      {status.isPending ? (
        <Skeleton className="h-14 w-full rounded-control" />
      ) : status.isError ? (
        <p className="text-[0.8125rem] text-rose-ink">Couldn’t load the email status: {status.error.message}</p>
      ) : email.enabled ? (
        <>
        <div className="flex flex-wrap items-center gap-x-6 gap-y-2 rounded-control border border-line px-4 py-3 text-[0.84375rem]">
          <Pill tone="mint">On</Pill>
          <span>
            <span className="text-muted">Sent with </span>
            <span className="font-semibold">{email.provider}</span>
          </span>
          <span className="min-w-0">
            <span className="text-muted">From </span>
            <span className="font-semibold break-all">{email.from}</span>
          </span>
        </div>
        <div className="flex items-start justify-between gap-4 rounded-control border border-line px-4 py-3">
          <div className="flex flex-col gap-0.5">
            <span className="text-[0.875rem] font-semibold">Sign in with an email code</span>
            <span className="text-[0.78125rem] leading-snug text-muted">
              The login screen offers a 6-digit code sent to the person’s email instead of their password. A code
              works once, for 10 minutes. Every sign-in shows in Activity logs.
            </span>
          </div>
          <Switch
            checked={signInOn}
            onChange={toggleSignIn}
            disabled={updateSecurity.isPending}
            label="Sign in with an email code"
          />
        </div>
        <div className="flex items-start justify-between gap-4 rounded-control border border-line px-4 py-3">
          <div className="flex flex-col gap-0.5">
            <span className="text-[0.875rem] font-semibold">Email code to change password</span>
            <span className="text-[0.78125rem] leading-snug text-muted">
              Everyone gets a 6-digit code by email before their password changes, including the first
              change after a temporary password. Turn on once AWS has approved production access and everyone’s
              email address in Users is real, or people won’t get their code.
            </span>
          </div>
          <Switch
            checked={codeOn}
            onChange={toggleCode}
            disabled={updateSecurity.isPending}
            label="Email code to change password"
          />
        </div>
        </>
      ) : (
        <div className="flex flex-col gap-2 rounded-control border border-dashed border-field-line px-4 py-3.5 text-[0.84375rem] leading-relaxed text-ink-2">
          <div className="flex items-center gap-2">
            <Pill tone="neutral">Off</Pill>
            <span className="font-semibold">No emails are sent yet.</span>
          </div>
          <p className="text-muted">
            Set up AWS SES: verify the sending domain, ask AWS for production access, create SMTP credentials, then
            add <span className="font-mono text-[0.78125rem]">SMTP_HOST</span>,{' '}
            <span className="font-mono text-[0.78125rem]">SMTP_USER</span> and{' '}
            <span className="font-mono text-[0.78125rem]">SMTP_PASS</span> to the server settings and restart. Until
            then, admins reset passwords from Users.
          </p>
        </div>
      )}
    </Card>
  )
}
