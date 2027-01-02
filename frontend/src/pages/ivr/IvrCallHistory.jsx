import { useEffect } from 'react'
import { useIvrCalls } from '../../api/ivr'
import { useAuth } from '../../auth/useAuth'
import { Pill } from '../../components/ui/Pill'
import { Skeleton } from '../../components/ui/Skeleton'
import { P } from '../../constants/permissions'
import { cn } from '../../lib/cn'
import { formatDateTime, formatRelativeTime } from '../../lib/format'
import { AiCallDetails } from './AiCallDetails'
import { AI_ANSWERED_INFO, agentResult, callInfo, formatTalk, outgoingCallInfo } from './ivrFormat'
import { stopRecording } from './recordingStore'
import { RecordingPlayer } from './RecordingPlayer'

function Fact({ label, children }) {
  if (!children) return null
  return (
    <span className="inline-flex min-w-0 items-baseline gap-1.5">
      <span className="text-muted">{label}</span>
      <span className="truncate font-semibold text-ink-2">{children}</span>
    </span>
  )
}

/**
 * Every call with this customer, newest first. Calls in (IVR): result, talk time, who answered,
 * who the IVR rang. Calls out (from the CRM or the MyOperator app): result, talk time, who called.
 * Calls with the AI also show what it learned (docs/ai-calls.md).
 */
export function IvrCallHistory({ lead }) {
  const leadId = lead.id
  const canUse = useAuth().can(P.LEAD_UPDATE) && lead.isOpen
  const calls = useIvrCalls(leadId)
  useEffect(() => () => stopRecording(leadId), [leadId]) // closing the panel stops its recording

  if (calls.isPending) {
    return (
      <div className="flex flex-col gap-2">
        <Skeleton className="h-16 w-full rounded-control" />
        <Skeleton className="h-16 w-full rounded-control" />
      </div>
    )
  }
  if (calls.isError) return <p className="text-[0.8125rem] text-muted">Couldn’t load the calls.</p>
  if (calls.data.length === 0) return <p className="text-[0.8125rem] text-muted">No calls stored.</p>

  return (
    <ol className="flex flex-col gap-2">
      {calls.data.map((call, index) => {
        const outgoing = call.direction === 'outgoing'
        const info = call.byAi
          ? AI_ANSWERED_INFO
          : outgoing || call.ai
            ? outgoingCallInfo(call.status)
            : callInfo(call.status)
        // MyOperator's recording of a call the AI answered, or else Bolna's.
        const recording = call.hasRecording ? call.id : call.ai?.hasRecording ? call.ai.id : null
        const talk = formatTalk(call.duration)
        const tried = (call.agentsTried ?? []).filter((agent) => agent.name)
        return (
          <li
            key={call.id}
            className={cn(
              'flex flex-col gap-2 rounded-control border px-4 py-3',
              index === 0 ? 'border-line bg-linear-to-br from-surface to-page/60' : 'border-line-soft',
            )}
          >
            <div className="flex flex-wrap items-center gap-2">
              <span className={cn('size-2 flex-none rounded-full', info.dot)} aria-hidden="true" />
              <span className="text-[0.84375rem] font-semibold text-ink">
                <span className="font-normal text-muted">{outgoing ? 'Call out · ' : 'Call in · '}</span>
                {info.label}
              </span>
              {talk && <Pill tone="plain" size="sm" className="border border-line">{talk}</Pill>}
              {index === 0 && <Pill tone={info.tone} size="sm">Latest</Pill>}
              <span className="ml-auto text-xs text-muted" title={formatDateTime(call.startedAt)}>
                {formatDateTime(call.startedAt)} · {formatRelativeTime(call.startedAt)}
              </span>
            </div>
            <div className="flex flex-wrap gap-x-5 gap-y-1 text-[0.78125rem]">
              <Fact label="Called by">{outgoing && !call.ai && (call.placedBy?.name ?? call.agentName)}</Fact>
              <Fact label="From">{outgoing && !call.ai && (call.via === 'myoperator_app' ? 'MyOperator app' : 'the CRM')}</Fact>
              <Fact label="Answered by">{call.answeredBy}</Fact>
              <Fact label="Department">{call.department}</Fact>
              <Fact label="Number called">{call.calledNumber}</Fact>
              <Fact label="From">{call.location}</Fact>
            </div>
            {call.ai && <AiCallDetails lead={lead} call={call.ai} canUse={canUse} />}
            {recording && <RecordingPlayer leadId={leadId} callId={recording} />}
            {tried.length > 0 && (
              <div className="flex flex-wrap items-center gap-1.5 text-[0.75rem]">
                <span className="text-muted">Rang</span>
                {tried.map((agent, position) => (
                  <span
                    key={`${agent.name}-${position}`}
                    className={cn(
                      'rounded-full px-2 py-0.5 font-semibold',
                      agentResult(agent.result) === 'answered' ? 'bg-mint text-mint-ink' : 'bg-page text-ink-3',
                    )}
                  >
                    {agent.name}
                    {agent.result && <span className="font-normal opacity-75"> · {agentResult(agent.result)}</span>}
                  </span>
                ))}
              </div>
            )}
            {call.notes?.length > 0 && (
              <p className="rounded-xl rounded-tl-sm bg-page px-3 py-2 text-[0.8125rem] whitespace-pre-wrap text-ink-2">
                {call.notes.join('\n')}
              </p>
            )}
            {call.backfilled && (
              <span className="text-[0.71875rem] text-muted">From before the IVR desk: fewer details were kept.</span>
            )}
          </li>
        )
      })}
    </ol>
  )
}
