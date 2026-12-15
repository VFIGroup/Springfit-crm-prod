import { useEffect, useState } from 'react'
import { useRevealCustomer } from '../../api/service'
import { EyeIcon, LockIcon, MailIcon, MapPinIcon, PhoneIcon } from '../../components/icons'
import { useToast } from '../../components/toast/useToast'
import { buttonStyles } from '../../components/ui/button-styles'
import { ConfirmDialog } from '../../components/ui/ConfirmDialog'
import { CopyButton } from '../../components/ui/CopyButton'
import { cn } from '../../lib/cn'
import { focusRing } from '../../lib/styles'

const VISIBLE_MS = 60_000
const ACK_KEY = 'vfi.contactRevealAck'

const acknowledged = () => {
  try {
    return sessionStorage.getItem(ACK_KEY) === '1'
  } catch {
    return false
  }
}
const acknowledge = () => {
  try {
    sessionStorage.setItem(ACK_KEY, '1')
  } catch {
    // storage blocked: the notice shows again next time, which is harmless
  }
}

/**
 * A customer's phone, second phone, email and address. Masked for most staff: "Reveal" asks the
 * server for them (logged, shared daily limit) and they stay on screen for a minute. Revealed
 * details live only in this component, never in the shared cache.
 */
export function ContactReveal({ customer }) {
  const toast = useToast()
  const reveal = useRevealCustomer()
  const [revealed, setRevealed] = useState(null)
  const [confirming, setConfirming] = useState(false)

  useEffect(() => {
    if (!revealed) return undefined
    const timer = setTimeout(() => setRevealed(null), VISIBLE_MS)
    return () => clearTimeout(timer)
  }, [revealed])

  const doReveal = async () => {
    setConfirming(false)
    try {
      const contact = await reveal.mutateAsync(customer.id)
      reveal.reset()
      setRevealed(contact)
      if (contact.remaining !== null && contact.remaining <= 20) {
        toast.success('Details shown', `${contact.remaining} reveals left in the next 24 hours.`)
      }
    } catch (error) {
      toast.error('Couldn’t show the details', error.message)
    }
  }

  const contact = revealed ?? (customer.contactMasked ? null : customer)
  const phone = contact?.phone ?? customer.phone
  // City, state and pincode aren't private: shown under the address even while it's hidden.
  const area = [customer.city, customer.state, customer.pincode].filter(Boolean).join(', ')
  const rows = [
    { icon: PhoneIcon, label: 'Phone', value: phone, dial: contact?.phoneDial },
    customer.altPhone && { icon: PhoneIcon, label: 'Second number', value: contact?.altPhone ?? customer.altPhone, dial: contact?.altPhoneDial },
    customer.email && { icon: MailIcon, label: 'Email', value: contact?.email ?? customer.email, mail: Boolean(contact) },
    { icon: MapPinIcon, label: 'Address', value: customer.hasAddress ? (contact?.address ?? 'Hidden') : area || 'No address yet', note: customer.hasAddress ? area : '', wrap: true },
  ].filter(Boolean)

  return (
    <div className="flex flex-col gap-3">
      <ul className="flex flex-col gap-2.5">
        {rows.map((row) => (
          <li key={row.label} className="flex min-w-0 items-start gap-3">
            <span className="mt-0.5 flex size-8 flex-none items-center justify-center rounded-lg bg-page text-muted">
              <row.icon size={16} />
            </span>
            <span className="flex min-w-0 flex-1 flex-col">
              <span className="text-[0.75rem] text-muted">{row.label}</span>
              <span className={cn('text-[0.9375rem] font-semibold tabular-nums', row.wrap ? 'break-words' : 'truncate', !contact && 'text-ink-2', revealed && 'motion-safe:animate-rise')}>
                {row.value}
              </span>
              {row.note && <span className="text-[0.8125rem] text-ink-2">{row.note}</span>}
            </span>
            {row.dial && (
              <a href={`tel:${row.dial}`} aria-label={`Call ${row.label.toLowerCase()}`} className={buttonStyles({ size: 'sm', className: 'flex-none' })}>
                <PhoneIcon size={15} /> Call
              </a>
            )}
            {row.mail && <CopyButton text={row.value} className="flex-none" />}
          </li>
        ))}
      </ul>
      {customer.contactMasked && !revealed && (
        <button
          type="button"
          onClick={() => (acknowledged() ? doReveal() : setConfirming(true))}
          disabled={reveal.isPending}
          className={cn(
            'inline-flex h-10 w-fit cursor-pointer items-center gap-2 rounded-xl bg-accent-tint px-4 text-[0.84375rem] font-semibold text-accent-ink transition-colors hover:bg-lavender disabled:cursor-wait disabled:opacity-60',
            focusRing,
          )}
        >
          <EyeIcon size={16} /> {reveal.isPending ? 'Showing…' : 'Show contact details'}
        </button>
      )}
      {revealed && (
        <p className="flex items-center gap-1.5 text-[0.78125rem] text-muted">
          <LockIcon size={13} /> Hides again in a minute. Your view was recorded.
        </p>
      )}
      {confirming && (
        <ConfirmDialog open title="Show this customer’s details?" confirmLabel="Show details" onClose={() => setConfirming(false)} onConfirm={() => { acknowledge(); doReveal() }}>
          Every time you see a customer’s phone, email or address it is recorded with your name, and there is a daily limit
          (shared with lead phone numbers). The details hide again after a minute.
        </ConfirmDialog>
      )}
    </div>
  )
}
