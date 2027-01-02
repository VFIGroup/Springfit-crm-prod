import { useState } from 'react'
import { Link } from 'react-router'
import { useAiCalls, useMatchAiCall } from '../../api/aiCalls'
import { AlertIcon, PhoneIcon } from '../../components/icons'
import { useToast } from '../../components/toast/useToast'
import { Button } from '../../components/ui/Button'
import { Card, CardHeader } from '../../components/ui/Card'
import { EmptyState } from '../../components/ui/EmptyState'
import { Pagination } from '../../components/ui/Pagination'
import { Pill } from '../../components/ui/Pill'
import { Select } from '../../components/ui/Select'
import { Skeleton } from '../../components/ui/Skeleton'
import { cn } from '../../lib/cn'
import { formatDateTime, formatTime } from '../../lib/format'
import { focusRing } from '../../lib/styles'
import { formatTalk, outgoingCallInfo } from '../ivr/ivrFormat'

const VIEWS = {
  all: { label: 'All', empty: 'No AI calls yet', hint: 'Calls appear here as soon as the AI answers or places one.' },
  not_matched: {
    label: 'Not matched',
    empty: 'Every call is on its customer',
    hint: 'Without a phone number that proves who called, the CRM doesn’t guess: the call waits here for someone to decide.',
  },
  planned: {
    label: 'Would call',
    empty: 'Nothing here',
    hint: 'In a trial run, the enquiries the AI would have called are listed here. Nobody is called.',
  },
}

/** Which of MyOperator's calls was this one? Someone decides; the CRM never guesses. */
function Candidates({ call }) {
  const match = useMatchAiCall()
  const toast = useToast()
  if (call.candidates.length === 0) {
    return <span className="text-[0.78125rem] text-muted">MyOperator has no call that fits. Listen to it in Bolna.</span>
  }
  async function choose(candidate) {
    try {
      await match.mutateAsync({ callId: call.id, ivrCallId: candidate.ivrCallId })
      toast.success('Matched', `The call is on ${candidate.name}’s lead.`)
    } catch (error) {
      toast.error('Couldn’t match it', error.message)
    }
  }
  return (
    <div className="flex flex-wrap items-center gap-2">
      <span className="text-[0.78125rem] text-muted">Who was it? These called at that time. Listen in Bolna if you aren’t sure.</span>
      {call.candidates.map((candidate) => (
        <Button key={candidate.ivrCallId} size="sm" variant="soft" className="h-8 rounded-lg px-3" disabled={match.isPending} onClick={() => choose(candidate)}>
          {candidate.name} · {candidate.phone} · {formatTime(candidate.startedAt)}
        </Button>
      ))}
    </div>
  )
}

function Row({ call, brandLabel }) {
  const planned = call.status === 'planned'
  const info = planned ? { label: 'Would call', tone: 'sun' } : outgoingCallInfo(call.status)
  return (
    <li className="flex flex-col gap-2 px-6 py-3.5">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 text-[0.84375rem]">
        {call.lead ? (
          <Link to={`/leads?lead=${call.lead.id}`} className={cn('rounded font-semibold text-accent-ink hover:underline', focusRing)}>
            {call.lead.name}
          </Link>
        ) : (
          <span className="font-semibold">{call.caller ?? 'Number not known'}</span>
        )}
        <Pill tone={info.tone} size="sm">
          {info.label}
        </Pill>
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
        <span className="text-[0.78125rem] text-muted">
          {[call.direction === 'outgoing' ? 'Call out' : 'Call in', brandLabel, formatTalk(call.duration)].filter(Boolean).join(' · ')}
        </span>
        <span className="ml-auto text-[0.75rem] text-muted">{formatDateTime(call.startedAt)}</span>
      </div>
      {call.summary && <p className="text-[0.8125rem] text-ink-2">{call.summary}</p>}
      {call.status === 'failed' && call.endReason && <p className="text-[0.78125rem] text-rose-ink">{call.endReason}</p>}
      {call.candidates && (
        <p className="text-[0.78125rem] text-ink-2">
          {[
            ...call.answers.map(({ label, value }) => `${label}: ${value}`),
            call.callbackNumber && `Call back on: ${call.callbackNumber.phone}`,
          ]
            .filter(Boolean)
            .join(' · ')}
        </p>
      )}
      {call.candidates && <Candidates call={call} />}
    </li>
  )
}

export function AiCallList({ notMatched, brands }) {
  const [view, setView] = useState('all')
  const [brand, setBrand] = useState('')
  const [page, setPage] = useState(1)
  const list = useAiCalls({ view, brand: brand || undefined, page, limit: 20 })
  const { calls = [], pagination } = list.data ?? {}
  const labels = Object.fromEntries(brands.map((item) => [item.key, item.label]))

  return (
    <Card className="gap-0 px-0 py-0">
      <CardHeader
        className="border-b border-line-soft px-6 py-4"
        title="Calls"
        subtitle={VIEWS[view].hint}
        action={
          <div className="flex flex-wrap items-center gap-2">
            {Object.entries(VIEWS).map(([key, { label }]) => (
              <Button
                key={key}
                size="sm"
                variant={key === view ? 'soft' : 'ghost'}
                className="h-9 rounded-lg px-3"
                aria-pressed={key === view}
                onClick={() => {
                  setView(key)
                  setPage(1)
                }}
              >
                {label}
                {key === 'not_matched' && notMatched > 0 && ` (${notMatched})`}
              </Button>
            ))}
            <Select
              aria-label="Brand"
              className="h-9"
              value={brand}
              onChange={(event) => {
                setBrand(event.target.value)
                setPage(1)
              }}
            >
              <option value="">All brands</option>
              {brands.map((item) => (
                <option key={item.key} value={item.key}>
                  {item.label}
                </option>
              ))}
            </Select>
          </div>
        }
      />
      {list.isPending ? (
        <div className="p-6">
          <Skeleton className="h-40 w-full rounded-xl" />
        </div>
      ) : list.isError ? (
        <EmptyState icon={AlertIcon} tone="rose" title="Couldn’t load the calls" description={list.error.message} />
      ) : calls.length === 0 ? (
        <EmptyState icon={PhoneIcon} title={VIEWS[view].empty} />
      ) : (
        <ul className="flex flex-col divide-y divide-line-soft">
          {calls.map((call) => (
            <Row key={call.id} call={call} brandLabel={labels[call.brand]} />
          ))}
        </ul>
      )}
      {pagination?.totalPages > 1 && (
        <div className="border-t border-line-soft px-6 py-3">
          <Pagination {...pagination} itemLabel="calls" onPageChange={setPage} />
        </div>
      )}
    </Card>
  )
}
