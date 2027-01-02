import { useState } from 'react'
import { useAiTranscript } from '../../api/aiCalls'
import { requestStatus } from '../../components/calls/callStore'
import { SparkleIcon } from '../../components/icons'
import { Button } from '../../components/ui/Button'
import { Pill } from '../../components/ui/Pill'
import { Skeleton } from '../../components/ui/Skeleton'
import { cn } from '../../lib/cn'

/** What the AI learned, as remarks for the lead. */
function remarksFrom({ summary, answers }) {
  const facts = answers.map(({ label, value }) => `${label}: ${value}`).join('. ')
  return ['AI call.', summary, facts].filter(Boolean).join(' ')
}

function Transcript({ leadId, callId }) {
  const lines = useAiTranscript(leadId, callId, { enabled: true })
  if (lines.isPending) return <Skeleton className="h-20 w-full rounded-xl" />
  if (lines.isError) return <p className="text-[0.78125rem] text-muted">Couldn’t load what was said. {lines.error.message}</p>
  return (
    <ol className="flex max-h-72 flex-col gap-1.5 overflow-y-auto rounded-xl bg-page px-3 py-2.5 text-[0.8125rem] scrollbar-thin">
      {lines.data.map((line, index) => (
        <li key={index} className={cn(line.speaker === 'customer' ? 'text-ink' : 'text-muted')}>
          <span className="font-semibold">{line.speaker === 'customer' ? 'Customer' : 'AI'}:</span> {line.text}
        </li>
      ))}
    </ol>
  )
}

/**
 * What the AI learned on a call, inside that call's card: summary, answers and what was said.
 * "Use this result" opens the lead's Change status with the remarks written; staff choose the status.
 */
export function AiCallDetails({ lead, call, canUse }) {
  const [open, setOpen] = useState(false)
  const learned = Boolean(call.summary || call.answers.length)
  return (
    <div className="flex flex-col gap-2.5 rounded-xl border border-line-soft px-3 py-2.5">
      <div className="flex flex-wrap items-center gap-2">
        <span className="inline-flex items-center gap-1.5 text-[0.78125rem] font-semibold text-accent-ink">
          <SparkleIcon size={14} />
          {call.direction === 'outgoing' ? 'Called by the AI' : 'Answered by the AI'}
        </span>
        {call.callbackRequested && (
          <Pill tone="rose" size="sm">
            Needs a call back
          </Pill>
        )}
        {call.doNotCall && (
          <Pill tone="rose" size="sm">
            Asked not to be called
          </Pill>
        )}
      </div>
      {call.summary && <p className="text-[0.8125rem] leading-relaxed text-ink-2">{call.summary}</p>}
      {call.answers.length > 0 && (
        <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1 text-[0.78125rem]">
          {call.answers.map(({ label, value }) => (
            <div key={label} className="contents">
              <dt className="text-muted">{label}</dt>
              <dd className="font-semibold break-words text-ink-2">{value}</dd>
            </div>
          ))}
        </dl>
      )}
      {call.callbackNumber && call.callbackNumber.same !== true && (
        <p className="rounded-lg bg-sun px-3 py-2 text-[0.78125rem] text-sun-ink">
          They asked to be called on another number, {call.callbackNumber.phone}. Listen to the recording for the full number.
        </p>
      )}
      {!learned && call.status === 'answered' && <p className="text-[0.78125rem] text-muted">The AI noted nothing on this call.</p>}
      {(call.hasTranscript || (learned && canUse)) && (
        <div className="flex flex-wrap gap-2">
          {learned && canUse && (
            <Button
              size="sm"
              variant="soft"
              className="h-8 rounded-lg px-3"
              onClick={() => requestStatus(lead.id, { note: remarksFrom(call), status: call.callbackRequested ? 'follow_up' : '' })}
            >
              Use this result
            </Button>
          )}
          {call.hasTranscript && (
            <Button size="sm" variant="ghost" className="h-8 rounded-lg px-3" aria-expanded={open} onClick={() => setOpen(!open)}>
              {open ? 'Hide what was said' : 'What was said'}
            </Button>
          )}
        </div>
      )}
      {open && <Transcript leadId={lead.id} callId={call.id} />}
    </div>
  )
}
