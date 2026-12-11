import { CheckIcon, MailIcon } from '../../../components/icons'
import { cn } from '../../../lib/cn'
import { CopyButton } from '../../../components/ui/CopyButton'

function CredentialRow({ label, value, mono = false }) {
  return (
    <div className="flex items-center gap-3 border-t border-line-soft px-4 py-3 first:border-t-0">
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="text-[0.71875rem] font-bold tracking-widest text-muted uppercase">{label}</span>
        <span className={mono ? 'font-mono text-[0.9375rem] font-semibold tracking-wide break-all' : 'text-sm font-semibold break-all'}>
          {value}
        </span>
      </div>
      <CopyButton text={value} label="Copy" className="flex-none" />
    </div>
  )
}

/**
 * Shown after creating a user or resetting a password: the sign-in details for the admin to
 * pass on, plus a ready-to-send message.
 */
const EMAIL_NOTES = {
  sent: { tone: 'bg-mint text-mint-ink', text: (first) => `We emailed ${first} a link to set their own password. You can still share the temporary password below.` },
  failed: { tone: 'bg-rose text-rose-ink', text: () => 'The welcome email couldn’t be sent. Share the details below, or send it again from their profile.' },
}

/** `welcomeEmail`: what happened to the welcome email ('sent' / 'failed'; anything else shows nothing). */
export function CredentialsPanel({ heading, name, email, password, welcomeEmail }) {
  const signInUrl = `${window.location.origin}/login`
  const firstName = name.split(' ')[0]
  const message = [
    `Hi ${firstName}, here are your VFI CRM sign-in details:`,
    '',
    `Sign-in page: ${signInUrl}`,
    `Email: ${email}`,
    `Temporary password: ${password}`,
    '',
    "You'll be asked to choose your own password when you first sign in.",
  ].join('\n')

  return (
    <div className="flex flex-col gap-5">
      <div className="flex items-start gap-3.5">
        <span className="flex size-11 flex-none items-center justify-center rounded-control bg-mint text-mint-ink">
          <CheckIcon size={22} />
        </span>
        <div className="flex flex-col gap-1">
          <p className="text-base font-bold">{heading}</p>
          <p className="text-[0.84375rem] leading-relaxed text-muted">
            Share these details with {firstName} privately, for example on WhatsApp or in person. The password
            won't be shown again, but you can always reset it.
          </p>
        </div>
      </div>

      {EMAIL_NOTES[welcomeEmail] && (
        <p className={cn('flex items-start gap-2.5 rounded-control px-4 py-3 text-[0.8125rem] leading-relaxed', EMAIL_NOTES[welcomeEmail].tone)}>
          <MailIcon size={16} className="mt-0.5 flex-none" />
          {EMAIL_NOTES[welcomeEmail].text(firstName)}
        </p>
      )}

      <div className="rounded-control border border-line bg-surface">
        <CredentialRow label="Sign-in page" value={signInUrl} />
        <CredentialRow label="Email" value={email} />
        <CredentialRow label="Temporary password" value={password} mono />
      </div>

      <CopyButton
        text={message}
        label="Copy sign-in message"
        copiedLabel="Message copied"
        variant="soft"
        size="md"
        className="w-full"
      />
    </div>
  )
}
