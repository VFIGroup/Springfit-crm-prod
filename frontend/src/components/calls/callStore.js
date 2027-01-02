import { useSyncExternalStore } from 'react'

/**
 * The call placed from the CRM right now (MyOperator click to call), shared by the Call buttons,
 * the call bar at the bottom of the screen and the lead's "Log call" window. Kept in memory only:
 * a reload forgets it (the call itself still shows in the lead's Call history). docs/calls.md
 *
 *   active:     { leadId, leadName, callId } while a call is on, and after it ends until dismissed
 *   logRequest: { leadId, outcome } once a call ends: that lead's "Log call" opens, outcome filled in;
 *               { leadId, draft: { status, note } } from "Use this result" on an AI call: "Change status"
 *               opens with that filled in (docs/ai-calls.md)
 */
let state = { active: null, logRequest: null }
const listeners = new Set()

function set(next) {
  state = { ...state, ...next }
  for (const listener of listeners) listener()
}

function subscribe(listener) {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export const useCallState = () => useSyncExternalStore(subscribe, () => state)

export const startCall = (active) => set({ active, logRequest: null })
export const endCall = () => set({ active: null })
export const requestLog = (leadId, outcome) => set({ logRequest: { leadId, outcome } })
/** An AI call's result goes on the lead. Not a logged call: nobody on the staff has called yet. */
export const requestStatus = (leadId, draft) => set({ logRequest: { leadId, draft } })
/** The lead's window took the request. After a logged call the bar's job is done too. */
export function takeLogRequest(leadId) {
  if (state.logRequest?.leadId !== leadId) return null
  const { outcome, draft } = state.logRequest
  set({ logRequest: null, active: !draft && state.active?.leadId === leadId ? null : state.active })
  return { outcome, draft }
}

/** The "Log call" outcome a finished call stands for (none when nobody spoke to the customer). */
export const OUTCOME_FOR_STATUS = {
  answered: 'connected',
  not_answered: 'not_answered',
  busy: 'busy',
}

export const CALL_STATUS_LABELS = {
  dialing: 'Calling',
  answered: 'Answered',
  not_answered: 'Not answered',
  busy: 'Busy',
  agent_missed: 'You didn’t pick up',
  failed: 'Didn’t connect',
}
