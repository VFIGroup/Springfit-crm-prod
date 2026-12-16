import { keepPreviousData, useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { api, saveFile } from '../lib/api'
import { queryKeys } from './keys'

const PAGE_SIZE = 50

/** Categories and actions for the filters, and the "online now" window. */
export function useActivityCatalog() {
  return useQuery({
    queryKey: queryKeys.activityCatalog,
    queryFn: ({ signal }) => api.get('/activity/catalog', { signal }).then((res) => res.data),
    staleTime: Infinity,
  })
}

/** Everyone (deactivated too), for the person picker. */
export function useActivityPeople() {
  return useQuery({
    queryKey: queryKeys.activityPeople,
    queryFn: ({ signal }) => api.get('/activity/people', { signal }).then((res) => res.data.people),
    staleTime: 5 * 60 * 1000,
  })
}

/**
 * The feed, newest first, 50 at a time ("Load more"). `filters`: { userId, category, action, ip,
 * from, to } with dates as ISO strings. `live` refreshes it every minute.
 */
export function useActivityFeed(filters, { live = false } = {}) {
  return useInfiniteQuery({
    queryKey: queryKeys.activityFeed(filters),
    queryFn: ({ pageParam, signal }) =>
      api.get('/activity', { query: { ...filters, limit: PAGE_SIZE, cursor: pageParam }, signal }).then((res) => res.data),
    initialPageParam: '',
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    placeholderData: keepPreviousData,
    refetchInterval: live ? 60 * 1000 : false,
  })
}

export function useActivitySummary(filters, { live = false } = {}) {
  return useQuery({
    queryKey: queryKeys.activitySummary(filters),
    queryFn: ({ signal }) => api.get('/activity/summary', { query: filters, signal }).then((res) => res.data),
    placeholderData: keepPreviousData,
    refetchInterval: live ? 60 * 1000 : false,
  })
}

/** One person: account, devices signed in, last sign-in, failed tries this week. */
export function usePersonActivity(userId) {
  return useQuery({
    queryKey: queryKeys.activityPerson(userId),
    queryFn: ({ signal }) => api.get(`/activity/people/${userId}`, { signal }).then((res) => res.data),
    enabled: Boolean(userId),
  })
}

/** Every device signed in right now. */
export function useLiveSessions() {
  return useQuery({
    queryKey: queryKeys.activitySessions,
    queryFn: ({ signal }) => api.get('/activity/sessions', { signal }).then((res) => res.data),
    refetchInterval: 60 * 1000,
  })
}

/** Sign one device out ({ sessionId }) or every device of a person ({ userId }). */
export function useSignOut() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: ({ sessionId, userId }) =>
      sessionId ? api.delete(`/activity/sessions/${sessionId}`) : api.post(`/activity/people/${userId}/sign-out`),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: queryKeys.activity }),
  })
}

/** Downloads the filtered log as CSV. Resolves to { rows, truncated }. */
export function useExportActivity() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async (filters) => {
      const { blob, filename, headers } = await api.download('/activity/export', filters)
      saveFile(blob, filename)
      return { rows: Number(headers.get('X-Export-Rows') ?? 0), truncated: headers.get('X-Export-Truncated') === 'true' }
    },
    // The download itself is logged.
    onSuccess: () => queryClient.invalidateQueries({ queryKey: queryKeys.activity }),
  })
}
