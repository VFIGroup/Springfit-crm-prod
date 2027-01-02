import { useEffect, useState } from 'react'
import { useCallingStatus, usePlaceCall } from '../../api/ivr'
import { useLeadConfig, useRevealPhone } from '../../api/leads'
import { useAuth } from '../../auth/useAuth'
import { startCall, useCallState } from '../../components/calls/callStore'
import { EyeIcon, LockIcon, PhoneIcon } from '../../components/icons'
import { useToast } from '../../components/toast/useToast'
import { Button } from '../../components/ui/Button'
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

const inlineCall = cn(iconButton, 'size-6.5 bg-accent-tint text-accent-ink')

/**
 * A lead's phone number, masked unless the viewer may see it.
 *
 * - `lead.phone.view`: the full number arrives from the server; shown with Call/Copy.
 * - `lead.phone.reveal`: Call and the eye button ask the server for the number (logged, daily
 *   limit). The number stays on screen for 30 seconds, then is masked again. It's kept only in
 *   this component's state, never in the shared cache.
 * - neither: masked, with a lock.
 *
 * Call is always one tap; nobody has to show the number first. Where the lead's brand is set up for
 * calling from the CRM and the person has a MyOperator user for that brand, it rings their phone
 * first, then the customer (the number never reaches the browser), and "Call from my phone" stays as
 * a fallback once the number is shown. Everywhere else it fetches the number (logged like any
 * reveal) and opens the phone's dialler. docs/calls.md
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

  // Calling from the CRM (MyOperator click to call)
  const canUpdate = can(P.LEAD_UPDATE)
  const calling = useCallingStatus({ enabled: canUpdate })
  const placeCall = usePlaceCall()
  const { active } = useCallState()
  const crmCall = canUpdate && Boolean(calling.data?.callable?.includes(lead.brand))
  const onThisCall = active?.leadId === lead.id
  // Until we know which way this person calls, Call waits (a tap would reveal the number for nothing).
  const callingUnknown = canUpdate && calling.isPending

  async function callFromCrm(event) {
    event.stopPropagation()
    try {
      const data = await placeCall.mutateAsync(lead.id)
      startCall({ leadId: lead.id, leadName: lead.name, callId: data.call.id })
      if (data.unconfirmed) {
        toast.info('Waiting for MyOperator', 'If your phone rings, pick up. If not, try again in a minute.')
      }
    } catch (error) {
      toast.error('Couldn’t start the call', error.message)
    }
  }
  const crmCallLabel = placeCall.isPending ? 'Starting…' : onThisCall ? 'Calling…' : 'Call'

  // Mask again after 30 seconds.
  useEffect(() => {
    if (!revealed) return undefined
    const timer = setTimeout(() => setRevealed(null), VISIBLE_MS)
    return () => clearTimeout(timer)
  }, [revealed])

  /** Shows the number for 30 seconds. Resolves to it, or null if the server refused. */
  async function doReveal() {
    setConfirming(false)
    try {
      const data = await reveal.mutateAsync(lead.id)
      reveal.reset() // don't keep the number in the mutation cache either
      setRevealed(data)
      if (data.remaining !== null && data.remaining <= LOW_REMAINING) {
        toast.success('Number revealed', `${data.remaining} reveals left in the next 24 hours.`)
      }
      return data
    } catch (error) {
      toast.error("Couldn't get the number", error.message)
      return null
    }
  }

  // One tap: get the number and open the dialler. It also shows for 30 seconds, for people at a
  // computer without a dialler.
  async function callFromPhone(event) {
    event.stopPropagation()
    const data = await doReveal()
    if (data) window.location.href = `tel:${data.dial}`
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
      title="Show this phone number?"
      confirmLabel="Show number"
      onClose={() => setConfirming(false)}
      onConfirm={() => {
        acknowledge()
        doReveal()
      }}
    >
      You don’t need this to call: just press Call. Showing a number is recorded with your name, up to{' '}
      <strong className="text-ink">{config.data?.limits.phoneRevealsPerDay ?? 'a limited number of'}</strong>{' '}
      different numbers in 24 hours. The number hides itself again after 30 seconds.
    </ConfirmDialog>
  )

  // ---- Table row ----
  if (inline) {
    return (
      <span className="flex min-w-0 items-center gap-1" onClick={(event) => event.stopPropagation()}>
        {crmCall ? (
          <button
            type="button"
            onClick={callFromCrm}
            disabled={placeCall.isPending || onThisCall}
            aria-label={`Call ${lead.name} (your phone rings first)`}
            title="Call (your phone rings first)"
            className={inlineCall}
          >
            <PhoneIcon size={14} />
          </button>
        ) : fullNumber ? (
          <a href={`tel:${dial}`} aria-label={`Call ${lead.name}`} title="Call" className={inlineCall}>
            <PhoneIcon size={14} />
          </a>
        ) : (
          canReveal && (
            <button
              type="button"
              onClick={callFromPhone}
              disabled={callingUnknown || reveal.isPending}
              aria-label={`Call ${lead.name}`}
              title="Call"
              className={inlineCall}
            >
              <PhoneIcon size={14} />
            </button>
          )
        )}
        <span
          className={cn(
            'truncate text-xs tabular-nums',
            fullNumber ? 'font-semibold text-ink' : 'text-muted',
            revealed && 'motion-safe:animate-rise',
          )}
        >
          {fullNumber ?? lead.phone}
        </span>
        {fullNumber && crmCall && (
          <a
            href={`tel:${dial}`}
            aria-label={`Call ${lead.name} from my phone`}
            title="Call from my phone"
            className={cn(iconButton, 'size-6.5')}
          >
            <PhoneIcon size={14} />
          </a>
        )}
        {!fullNumber && canReveal && (
          <button
            type="button"
            onClick={requestReveal}
            disabled={reveal.isPending}
            aria-label={`Show ${lead.name}'s phone number`}
            title="Show number (logged)"
            className={cn(iconButton, 'size-6.5')}
          >
            <EyeIcon size={14} />
          </button>
        )}
        {revealed && <CountdownRing />}
        {confirm}
      </span>
    )
  }

  // ---- Lead details card ----
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
      {crmCall ? (
        <Button
          size="sm"
          className="gap-2"
          onClick={callFromCrm}
          disabled={placeCall.isPending || onThisCall}
          title="Your phone rings first, then the customer"
        >
          <PhoneIcon size={16} />
          {crmCallLabel}
        </Button>
      ) : fullNumber ? (
        <a href={`tel:${dial}`} className={buttonStyles({ size: 'sm', className: 'gap-2' })}>
          <PhoneIcon size={16} />
          Call
        </a>
      ) : (
        canReveal && (
          <Button size="sm" className="gap-2" onClick={callFromPhone} disabled={callingUnknown || reveal.isPending}>
            <PhoneIcon size={16} />
            Call
          </Button>
        )
      )}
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
          {crmCall && (
            <a href={`tel:${dial}`} className={buttonStyles({ size: 'sm', variant: 'secondary', className: 'gap-2' })}>
              <PhoneIcon size={16} />
              Call from my phone
            </a>
          )}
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
          aria-label="Show number"
          title="Show number (logged)"
          className={iconButton}
        >
          <EyeIcon size={17} />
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
