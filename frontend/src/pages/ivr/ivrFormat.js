/** Labels, tones and formatting for the IVR desk. */

export const CALL_INFO = {
  answered: { label: 'Answered', tone: 'mint', dot: 'bg-mint-ink' },
  missed: { label: 'Missed', tone: 'rose', dot: 'bg-rose-ink' },
  voicemail: { label: 'Voicemail', tone: 'sun', dot: 'bg-sun-ink' },
}
export const callInfo = (status) => CALL_INFO[status] ?? { label: status ?? 'Call', tone: 'neutral', dot: 'bg-muted' }

/** Calls to the customer (from the CRM or the MyOperator app). docs/calls.md */
export const OUTGOING_CALL_INFO = {
  dialing: { label: 'Calling…', tone: 'lavender', dot: 'bg-accent' },
  answered: { label: 'Answered', tone: 'mint', dot: 'bg-mint-ink' },
  not_answered: { label: 'Not answered', tone: 'rose', dot: 'bg-rose-ink' },
  busy: { label: 'Busy', tone: 'sun', dot: 'bg-sun-ink' },
  agent_missed: { label: 'Our side didn’t pick up', tone: 'sun', dot: 'bg-sun-ink' },
  failed: { label: 'Didn’t connect', tone: 'neutral', dot: 'bg-muted' },
}
export const outgoingCallInfo = (status) => OUTGOING_CALL_INFO[status] ?? callInfo(status)

/** Calls the AI answered, and the ones it placed. A missed call the AI took still needs a call back. */
export const AI_ANSWERED_INFO = { label: 'Answered by AI', tone: 'lavender', dot: 'bg-accent' }
export const lastCallInfo = (last) => (last?.byAi ? AI_ANSWERED_INFO : callInfo(last?.status))

/** What the IVR did with each agent it rang. */
const AGENT_RESULTS = {
  answered: 'answered',
  not_answered: 'no answer',
  busy: 'busy',
  ANSWER: 'answered',
  NOANSWER: 'no answer',
  BUSY: 'busy',
  CANCEL: 'cancelled',
  CONGESTION: 'unreachable',
}
export const agentResult = (result) => AGENT_RESULTS[result] ?? (result ? result.replaceAll('_', ' ').toLowerCase() : '')

/** 65 -> "1m 05s", 40 -> "40s". */
export function formatTalk(seconds) {
  if (!Number.isFinite(seconds) || seconds <= 0) return null
  const minutes = Math.floor(seconds / 60)
  const rest = String(Math.round(seconds % 60)).padStart(2, '0')
  return minutes ? `${minutes}m ${rest}s` : `${Number(rest)}s`
}

export const IVR_VIEW_INFO = {
  open: {
    label: 'All calls',
    hint: 'Every open call on the desk: answered, missed and voicemail, newest first',
    empty: 'Calls from the IVR appear here as they come in.',
  },
  to_call_back: {
    label: 'To call back',
    hint: 'Missed calls, and calls the AI answered, that nobody has called back yet. Longest waiting first',
    empty: 'Nobody is waiting for a call back.',
    badgeTone: 'bg-rose text-rose-ink',
  },
  mine: { label: 'Mine', hint: 'Open calls you are handling', empty: 'Calls given to you appear here.' },
  unassigned: {
    label: 'Unassigned',
    hint: 'Calls waiting for someone on the desk, oldest first',
    empty: 'Every call has someone handling it.',
  },
  with_sales: {
    label: 'With sales',
    hint: 'IVR leads handed over to sales, still open',
    empty: 'Calls handed over to sales appear here until they are closed.',
  },
  closed: { label: 'Closed', hint: 'Sale, junk or not interested', empty: 'Closed calls appear here.' },
}
