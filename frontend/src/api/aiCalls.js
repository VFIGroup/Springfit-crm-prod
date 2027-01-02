/** Calls with the Bolna AI. docs/ai-calls.md */
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { api } from '../lib/api'
import { queryKeys } from './keys'

/** Switches, limits, wallet and this week's numbers per brand (`ai_call.manage`). */
export function useAiCallOverview({ enabled = true, staleTime } = {}) {
  return useQuery({
    queryKey: queryKeys.aiCallOverview,
    queryFn: ({ signal }) => api.get('/ai-calls/overview', { signal }).then((res) => res.data),
    refetchInterval: 60_000,
    enabled,
    staleTime,
  })
}

/** filters: { view: 'all' | 'not_matched' | 'planned', brand?, page, limit } */
export function useAiCalls(filters) {
  return useQuery({
    queryKey: queryKeys.aiCallList(filters),
    queryFn: ({ signal }) => api.get('/ai-calls', { query: filters, signal }).then((res) => res.data),
    placeholderData: keepPreviousData,
    refetchInterval: 60_000,
  })
}

export function useSaveAiCallSettings() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (body) => api.patch('/ai-calls/settings', body).then((res) => res.data),
    onSuccess: (overview) => queryClient.setQueryData(queryKeys.aiCallOverview, overview),
  })
}

/** Someone listened and says which customer's call it was. */
export function useMatchAiCall() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: ({ callId, ivrCallId }) => api.post(`/ai-calls/${callId}/match`, { ivrCallId }),
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: queryKeys.aiCalls })
      queryClient.invalidateQueries({ queryKey: queryKeys.leads })
    },
  })
}

/** What was said on one call: [{ speaker: 'ai' | 'customer', text }]. Fetched when opened. */
export function useAiTranscript(leadId, callId, { enabled }) {
  return useQuery({
    queryKey: queryKeys.aiTranscript(callId),
    queryFn: ({ signal }) =>
      api.get(`/leads/${leadId}/ai-calls/${callId}/transcript`, { signal }).then((res) => res.data.lines),
    staleTime: Infinity,
    enabled,
  })
}

/** The AI rings this customer now. */
export function usePlaceAiCall() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (leadId) => api.post(`/leads/${leadId}/ai-call`).then((res) => res.data.call),
    onSuccess: (_call, leadId) => {
      queryClient.invalidateQueries({ queryKey: queryKeys.lead(leadId) })
      queryClient.invalidateQueries({ queryKey: queryKeys.ivrCalls(leadId) })
      queryClient.invalidateQueries({ queryKey: queryKeys.aiCalls })
    },
  })
}
