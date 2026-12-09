import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { api } from '../lib/api'
import { queryKeys } from './keys'

const PAGE_SIZE = 20
const FALLBACK_POLL_MS = 60_000 // the live stream normally keeps this fresh

/** The inbox, newest first, loaded 20 at a time. filter: 'all' | 'unread' */
export function useNotifications(filter = 'all') {
  return useInfiniteQuery({
    queryKey: queryKeys.notificationList(filter),
    queryFn: ({ pageParam, signal }) =>
      api
        .get('/notifications', { query: { page: pageParam, limit: PAGE_SIZE, unread: filter === 'unread' ? 'true' : undefined }, signal })
        .then((res) => res.data),
    initialPageParam: 1,
    getNextPageParam: (last) => (last.pagination.page < last.pagination.totalPages ? last.pagination.page + 1 : undefined),
  })
}

export function useUnreadCount({ enabled = true } = {}) {
  return useQuery({
    queryKey: queryKeys.unreadCount,
    queryFn: ({ signal }) => api.get('/notifications/unread-count', { signal }).then((res) => res.data.unreadCount),
    refetchInterval: FALLBACK_POLL_MS,
    enabled,
  })
}

function useInboxMutation(mutationFn) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn,
    onSuccess: (data) => {
      if (typeof data?.unreadCount === 'number') queryClient.setQueryData(queryKeys.unreadCount, data.unreadCount)
    },
    onSettled: () => queryClient.invalidateQueries({ queryKey: queryKeys.notifications }),
  })
}

export const useMarkRead = () => useInboxMutation((id) => api.post(`/notifications/${id}/read`).then((res) => res.data))
export const useMarkAllRead = () => useInboxMutation(() => api.post('/notifications/read-all').then((res) => res.data))

// ---- Transfer requests ----

/** box: 'incoming' | 'outgoing'; status: 'pending' or undefined for all. */
export function useTransfers(box, status, { enabled = true } = {}) {
  return useQuery({
    queryKey: queryKeys.transferList(box, status),
    queryFn: ({ signal }) => api.get('/transfers', { query: { box, status }, signal }).then((res) => res.data.transfers),
    enabled,
  })
}

/** Teammates the signed-in person can transfer a lead to. */
export function useTransferTargets({ enabled = true } = {}) {
  return useQuery({
    queryKey: queryKeys.transferTargets,
    queryFn: ({ signal }) => api.get('/leads/transfer-targets', { signal }).then((res) => res.data.users),
    enabled,
  })
}

/** Everything a transfer can change: requests, the inbox, and leads (owner, timeline). */
function useTransferMutation(mutationFn) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn,
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: queryKeys.transfers })
      queryClient.invalidateQueries({ queryKey: queryKeys.notifications })
      queryClient.invalidateQueries({ queryKey: queryKeys.leads })
    },
  })
}

export const useRequestTransfer = (leadId) =>
  useTransferMutation((body) => api.post(`/leads/${leadId}/transfers`, body).then((res) => res.data.transfer))
export const useAcceptTransfer = () =>
  useTransferMutation((id) => api.post(`/transfers/${id}/accept`).then((res) => res.data.transfer))
export const useDeclineTransfer = () =>
  useTransferMutation((id) => api.post(`/transfers/${id}/decline`).then((res) => res.data.transfer))
export const useCancelTransfer = () =>
  useTransferMutation((id) => api.post(`/transfers/${id}/cancel`).then((res) => res.data.transfer))
