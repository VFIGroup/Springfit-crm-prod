import { useEffect, useRef } from 'react'
import { useLocation, useNavigate } from 'react-router'
import { usePlacedCall } from '../../api/ivr'
import { formatTalk } from '../../pages/ivr/ivrFormat'
import { cn } from '../../lib/cn'
import { focusRing } from '../../lib/styles'
import { CloseIcon, PhoneIcon } from '../icons'
import { Button } from '../ui/Button'
import { CALL_STATUS_LABELS, OUTCOME_FOR_STATUS, endCall, requestLog, useCallState } from './callStore'

/**
 * The call placed from the CRM: a small bar at the bottom of every page while it's on ("Calling
 * Asha… your phone rings first"), then how it went, with "Log call". When it ends, the lead's
 * Log call window opens with the outcome filled in (LeadProgress). docs/calls.md
 */
export function CallBar() {
  const { active } = useCallState()
  if (!active) return null
  return <ActiveCall key={active.callId} active={active} />
}

function ActiveCall({ active }) {
  const navigate = useNavigate()
  const location = useLocation()
  const call = usePlacedCall(active.leadId, active.callId)
  const status = call.data?.status ?? 'dialing'
  const ended = call.data?.ended === true
  const outcome = OUTCOME_FOR_STATUS[status]
  const asked = useRef(false)

  // Once it ends: ask the lead to open "Log call" (if that lead is on screen it opens at once).
  useEffect(() => {
    if (!ended || asked.current || !outcome) return
    asked.current = true
    requestLog(active.leadId, outcome)
  }, [ended, outcome, active.leadId])

  const leadOpen = new URLSearchParams(location.search).get('lead') === active.leadId
  function logCall() {
    requestLog(active.leadId, outcome ?? null)
    if (!leadOpen) navigate(`/leads?lead=${active.leadId}`)
    endCall()
  }

  const talk = formatTalk(call.data?.duration)
  const tile = !ended
    ? 'bg-accent-tint text-accent-ink'
    : status === 'answered'
      ? 'bg-mint text-mint-ink'
      : 'bg-rose text-rose-ink'

  return (
    <div
      role="status"
      aria-live="polite"
      className="fixed inset-x-3 bottom-3 z-50 mx-auto flex max-w-md items-center gap-3 rounded-control border border-line bg-surface p-3 shadow-card transition duration-200 ease-out starting:translate-y-2 starting:opacity-0 sm:bottom-5"
    >
      <span className={cn('relative flex size-9 flex-none items-center justify-center rounded-xl', tile)}>
        <PhoneIcon size={17} />
        {!ended && (
          <span className="absolute inset-0 rounded-xl ring-2 ring-accent/40 motion-safe:animate-ping" aria-hidden="true" />
        )}
      </span>
      <div className="flex min-w-0 flex-1 flex-col">
        <span className="truncate text-sm font-semibold text-ink">
          {ended ? `${CALL_STATUS_LABELS[status] ?? 'Call ended'} · ${active.leadName}` : `Calling ${active.leadName}…`}
        </span>
        <span className="truncate text-[0.78125rem] text-muted">
          {ended
            ? (call.data?.error ?? (talk ? `Talk time ${talk}` : 'The call has ended.'))
            : 'Your phone rings first. Pick up and we’ll connect the customer.'}
        </span>
      </div>
      {ended && (
        <Button size="sm" onClick={logCall}>
          Log call
        </Button>
      )}
      <button
        type="button"
        onClick={endCall}
        aria-label={ended ? 'Close' : 'Hide (the call goes on)'}
        title={ended ? 'Close' : 'Hide (the call goes on)'}
        className={cn(
          'flex size-8 flex-none cursor-pointer items-center justify-center rounded-lg text-muted hover:bg-page hover:text-ink',
          focusRing,
        )}
      >
        <CloseIcon size={15} />
      </button>
    </div>
  )
}
