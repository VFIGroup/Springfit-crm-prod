import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { api } from '../lib/api'
import { queryKeys } from './keys'

/** Today's numbers, the desk's settings and its people. The live stream refreshes it. */
export function useIvrOverview() {
  return useQuery({
    queryKey: queryKeys.ivrOverview,
    queryFn: ({ signal }) => api.get('/ivr/overview', { signal }).then((res) => res.data),
    refetchInterval: 30_000,
  })
}

/** View counts, and the sidebar badge (calls to call back). */
export function useIvrSummary({ enabled = true } = {}) {
  return useQuery({
    queryKey: queryKeys.ivrSummary,
    queryFn: ({ signal }) => api.get('/ivr/summary', { signal }).then((res) => res.data),
    refetchInterval: 60_000,
    enabled,
  })
}

export function useIvrLeads(filters) {
  return useQuery({
    queryKey: queryKeys.ivrLeads(filters),
    queryFn: ({ signal }) => api.get('/ivr/leads', { query: filters, signal }).then((res) => res.data),
    placeholderData: keepPreviousData,
  })
}

/** Every call from this lead's caller, newest first. */
export function useIvrCalls(leadId, { enabled = true } = {}) {
  return useQuery({
    queryKey: queryKeys.ivrCalls(leadId),
    queryFn: ({ signal }) => api.get(`/leads/${leadId}/ivr-calls`, { signal }).then((res) => res.data.calls),
    enabled: enabled && Boolean(leadId),
  })
}

/**
 * One call's recording as an audio Blob. The server streams it from MyOperator, so the MyOperator
 * token and link never reach the browser.
 */
export async function fetchIvrRecording(leadId, callId, { signal } = {}) {
  const response = await api.get(`/leads/${leadId}/ivr-calls/${callId}/recording`, { raw: true, signal })
  return response.blob()
}

/** People in sales a call can be handed to. */
export function useIvrHandoverTargets({ enabled = true } = {}) {
  return useQuery({
    queryKey: queryKeys.ivrHandoverTargets,
    queryFn: ({ signal }) => api.get('/ivr/handover-targets', { signal }).then((res) => res.data.people),
    enabled,
  })
}

/** MyOperator agents and the CRM person each one is, plus the people they can be linked to (manager). */
export function useIvrAgents() {
  return useQuery({
    queryKey: queryKeys.ivrAgents,
    queryFn: ({ signal }) => api.get('/ivr/agents', { signal }).then((res) => res.data),
  })
}

/** Refreshes the desk and every lead list after a call changes hands. */
function useDeskMutation(mutationFn) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn,
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: queryKeys.ivr })
      queryClient.invalidateQueries({ queryKey: queryKeys.leads })
    },
  })
}

/** Take a waiting call ({ leadId }), or, for the manager, give it to someone ({ leadId, userId }). */
export function useAssignDeskLead() {
  return useDeskMutation(({ leadId, userId }) =>
    api.post(`/ivr/leads/${leadId}/assign`, userId ? { userId } : {}).then((res) => res.data.lead),
  )
}

/** body: { to: 'brand_team' | 'person', userId?, note? } */
export function useHandOver() {
  return useDeskMutation(({ leadId, ...body }) =>
    api.post(`/ivr/leads/${leadId}/handover`, body).then((res) => res.data.lead),
  )
}

/** Links an agent to a CRM person ({ agentId, userId }), or unlinks (userId null). */
export function useLinkIvrAgent() {
  return useDeskMutation(({ agentId, userId }) =>
    api.patch(`/ivr/agents/${agentId}`, { userId }).then((res) => ({ ...res.data.agent, message: res.message })),
  )
}

// ---------------------------------------------------------------------------------------------
// Calling customers from the CRM (MyOperator click to call). docs/calls.md
// ---------------------------------------------------------------------------------------------

/** { brands, linked }: brands that can be called from the CRM, and whether this person can call. */
export function useCallingStatus({ enabled = true } = {}) {
  return useQuery({
    queryKey: queryKeys.callingStatus,
    queryFn: ({ signal }) => api.get('/leads/calling', { signal }).then((res) => res.data),
    staleTime: 5 * 60_000,
    enabled,
  })
}

/** Rings the person's phone, then the customer. Resolves to { call, unconfirmed }. */
export function usePlaceCall() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (leadId) => api.post(`/leads/${leadId}/call`).then((res) => res.data),
    onSuccess: (_data, leadId) => queryClient.invalidateQueries({ queryKey: queryKeys.lead(leadId) }),
  })
}

/** One placed call, checked every few seconds until it ends. */
export function usePlacedCall(leadId, callId) {
  const queryClient = useQueryClient()
  return useQuery({
    queryKey: queryKeys.placedCall(callId),
    queryFn: async ({ signal }) => {
      const call = await api.get(`/leads/${leadId}/call/${callId}`, { signal }).then((res) => res.data.call)
      if (call.ended) {
        queryClient.invalidateQueries({ queryKey: queryKeys.ivrCalls(leadId) })
        queryClient.invalidateQueries({ queryKey: queryKeys.lead(leadId) })
      }
      return call
    },
    enabled: Boolean(leadId && callId),
    refetchInterval: (query) => (query.state.data?.ended ? false : 4000),
  })
}
