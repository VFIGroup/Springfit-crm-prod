import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { api } from '../lib/api'
import { invalidatePeopleData, queryKeys } from './keys'

/**
 * Status, settings, today's numbers, brands, team rotations and recent decisions.
 * The Studio refreshes it from the live stream; this poll is the fallback.
 */
export function useDistributionOverview({ enabled = true, refetchInterval = 30_000 } = {}) {
  return useQuery({
    queryKey: queryKeys.distributionOverview,
    queryFn: ({ signal }) => api.get('/distribution/overview', { signal }).then((res) => res.data),
    refetchInterval,
    enabled,
  })
}

/** Just the status and settings (sidebar badge, Leads banner). */
export function useDistributionStatus({ enabled = true } = {}) {
  return useQuery({
    queryKey: queryKeys.distributionStatus,
    queryFn: ({ signal }) => api.get('/distribution/status', { signal }).then((res) => res.data),
    refetchInterval: 60_000,
    enabled,
  })
}

/** What switching on from `startFrom` (ISO string) would do. */
export function useDistributionPreview(startFrom, { enabled = true } = {}) {
  return useQuery({
    queryKey: queryKeys.distributionPreview(startFrom),
    queryFn: ({ signal }) => api.get('/distribution/preview', { query: { startFrom }, signal }).then((res) => res.data),
    enabled: enabled && Boolean(startFrom),
    placeholderData: keepPreviousData,
  })
}

export function useDistributionEvents(filters) {
  return useQuery({
    queryKey: queryKeys.distributionEvents(filters),
    queryFn: ({ signal }) => api.get('/distribution/events', { query: filters, signal }).then((res) => res.data),
    placeholderData: keepPreviousData,
  })
}

export function useUpdateDistributionSettings() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (changes) => api.patch('/distribution/settings', changes).then((res) => res.data.settings),
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: queryKeys.distribution })
      queryClient.invalidateQueries({ queryKey: queryKeys.leads })
    },
  })
}

/** Team method / take-part switch, and member pause, resume and weight, from the Studio. */
export function useStudioTeamUpdate() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: ({ teamId, userId, ...changes }) =>
      userId
        ? api.patch(`/org/teams/${teamId}/members/${userId}`, changes).then((res) => res.data.member)
        : api.patch(`/org/teams/${teamId}`, changes).then((res) => res.data.team),
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: queryKeys.distribution })
      invalidatePeopleData(queryClient)
    },
  })
}
