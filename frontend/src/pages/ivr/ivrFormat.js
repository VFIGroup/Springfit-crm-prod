/** Labels, tones and formatting for the IVR desk. */

export const CALL_INFO = {
  answered: { label: 'Answered', tone: 'mint', dot: 'bg-mint-ink' },
  missed: { label: 'Missed', tone: 'rose', dot: 'bg-rose-ink' },
  voicemail: { label: 'Voicemail', tone: 'sun', dot: 'bg-sun-ink' },
}
export const callInfo = (status) => CALL_INFO[status] ?? { label: status ?? 'Call', tone: 'neutral', dot: 'bg-muted' }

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
    hint: 'Missed calls nobody has called back yet, longest waiting first',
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
