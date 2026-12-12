import { useEffect, useState } from 'react'
import { useLeadConfig, useRevealPhone } from '../../api/leads'
import { useAuth } from '../../auth/useAuth'
import { EyeIcon, LockIcon, PhoneIcon } from '../../components/icons'
import { useToast } from '../../components/toast/useToast'
import { buttonStyles } from '../../components/ui/button-styles'
import { ConfirmDialog } from '../../components/ui/ConfirmDialog'
import { CopyButton } from '../../components/ui/CopyButton'
import { P } from '../../constants/permissions'
import { cn } from '../../lib/cn'
import { focusRing } from '../../lib/styles'

const VISIBLE_MS = 30_000
// Shown once per browser session, so people know reveals are logged.
const ACK_KEY = 'vfi.phoneRevealAck'
const LOW_REMAINING = 20

function hasAcknowledged() {
  try {
    return sessionStorage.getItem(ACK_KEY) === '1'
  } catch {
    return false
  }
}

function acknowledge() {
  try {
    sessionStorage.setItem(ACK_KEY, '1')
  } catch {
    // storage blocked: they'll see the notice again next time, which is harmless
  }
}

/** Ring that empties over 30 seconds while a revealed number is on screen. */
function CountdownRing() {
  return (
    <svg viewBox="0 0 22 22" className="size-4.5 -rotate-90 text-accent-ink" aria-hidden="true">
      <circle cx="11" cy="11" r="9" fill="none" stroke="currentColor" strokeOpacity="0.15" strokeWidth="2.5" />
      <circle
        cx="11"
        cy="11"
        r="9"
        fill="none"
        stroke="currentColor"
        strokeWidth="2.5"
        strokeLinecap="round"
        strokeDasharray="56.5"
        className="motion-safe:animate-deplete"
      />
    </svg>
  )
}

const iconButton = cn(
  'flex size-8 flex-none cursor-pointer items-center justify-center rounded-lg text-muted transition-colors hover:bg-accent-tint hover:text-accent-ink disabled:cursor-wait disabled:opacity-60',
  focusRing,
)

/**
 * A lead's phone number, masked unless the viewer may see it.
 *
 * - `lead.phone.view`: the full number arrives from the server; shown with Call/Copy.
 * - `lead.phone.reveal`: the eye button asks the server for the number (logged, daily limit).
 *   The number stays on screen for 30 seconds, then is masked again. It's kept only in this
 *   component's state, never in the shared cache.
 * - neither: masked, with a lock.
 *
 * @param {'inline'|'card'} variant  inline = table row, card = lead details
 */
export function PhoneReveal({ lead, variant = 'card' }) {
  const toast = useToast()
  const { can } = useAuth()
  const config = useLeadConfig()
  const reveal = useRevealPhone()
  const [revealed, setRevealed] = useState(null)
  const [confirming, setConfirming] = useState(false)

  const canReveal = lead.contactMasked && (can(P.LEAD_PHONE_REVEAL) || can(P.LEAD_PHONE_VIEW))
  const inline = variant === 'inline'

  // Mask again after 30 seconds.
  useEffect(() => {
    if (!revealed) return undefined
    const timer = setTimeout(() => setRevealed(null), VISIBLE_MS)
    return () => clearTimeout(timer)
  }, [revealed])

  async function doReveal() {
    setConfirming(false)
    try {
      const data = await reveal.mutateAsync(lead.id)
      reveal.reset() // don't keep the number in the mutation cache either
      setRevealed(data)
      if (data.remaining !== null && data.remaining <= LOW_REMAINING) {
        toast.success('Number revealed', `${data.remaining} reveals left in the next 24 hours.`)
      }
    } catch (error) {
      toast.error("Couldn't reveal the number", error.message)
    }
  }

  function requestReveal(event) {
    event.stopPropagation()
    if (hasAcknowledged()) doReveal()
    else setConfirming(true)
  }

  const fullNumber = revealed ? revealed.phone : lead.contactMasked ? null : lead.phone
  const dial = revealed ? revealed.dial : lead.contactMasked ? null : lead.phone.replace(/[^\d+]/g, '')

  const confirm = confirming && (
    <ConfirmDialog
      open
      title="Reveal this phone number?"
      confirmLabel="Reveal number"
      onClose={() => setConfirming(false)}
      onConfirm={() => {
        acknowledge()
        doReveal()
      }}
    >
      Every reveal is recorded with your name. You can reveal up to{' '}
      <strong className="text-ink">{config.data?.limits.phoneRevealsPerDay ?? 'a limited number of'}</strong>{' '}
      different numbers in 24 hours. The number hides itself again after 30 seconds.
    </ConfirmDialog>
  )

  // ---- Table row ----
  if (inline) {
    return (
      <span className="flex min-w-0 items-center gap-1" onClick={(event) => event.stopPropagation()}>
        <span
          className={cn(
            'truncate text-xs tabular-nums',
            fullNumber ? 'font-semibold text-ink' : 'text-muted',
            revealed && 'motion-safe:animate-rise',
          )}
        >
          {fullNumber ?? lead.phone}
        </span>
        {fullNumber ? (
          <a href={`tel:${dial}`} aria-label={`Call ${lead.name}`} className={cn(iconButton, 'size-6.5')}>
            <PhoneIcon size={14} />
          </a>
        ) : (
          canReveal && (
            <button
              type="button"
              onClick={requestReveal}
              disabled={reveal.isPending}
              aria-label={`Reveal ${lead.name}'s phone number`}
              title="Reveal number (logged)"
              className={cn(iconButton, 'size-6.5')}
            >
              <EyeIcon size={14} />
            </button>
          )
        )}
        {revealed && <CountdownRing />}
        {confirm}
      </span>
    )
  }

  // ---- Lead details card ----
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
      <span
        className={cn(
          'text-[0.9375rem] font-semibold tracking-wide tabular-nums',
          fullNumber ? 'text-ink' : 'text-ink-2',
          revealed && 'motion-safe:animate-rise',
        )}
      >
        {fullNumber ?? lead.phone}
      </span>

      {fullNumber ? (
        <span className="flex items-center gap-2">
          <a href={`tel:${dial}`} className={buttonStyles({ size: 'sm', className: 'gap-2' })}>
            <PhoneIcon size={16} />
            Call
          </a>
          <CopyButton text={fullNumber} />
          {revealed && (
            <span className="flex items-center gap-1.5 text-xs text-muted">
              <CountdownRing />
              Hides in 30s
            </span>
          )}
        </span>
      ) : canReveal ? (
        <button
          type="button"
          onClick={requestReveal}
          disabled={reveal.isPending}
          className={cn(
            'inline-flex h-9 cursor-pointer items-center gap-2 rounded-xl bg-accent-tint px-3.5 text-[0.8125rem] font-semibold text-accent-ink transition-colors hover:bg-lavender disabled:cursor-wait disabled:opacity-60',
            focusRing,
          )}
        >
          <EyeIcon size={16} />
          {reveal.isPending ? 'Revealing…' : 'Reveal number'}
        </button>
      ) : (
        <span className="inline-flex items-center gap-1.5 text-xs text-muted">
          <LockIcon size={14} />
          Your role sees masked numbers
        </span>
      )}
      {confirm}
    </div>
  )
}
