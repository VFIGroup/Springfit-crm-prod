import { keepPreviousData, useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useCallback } from 'react'
import { api } from '../lib/api'
import { useEventStream } from '../lib/useEventStream'
import { queryKeys } from './keys'

// Changes arrive live (useWhatsAppLive); polling is only the fallback if the stream drops.
const CHAT_POLL_MS = 60_000
const INBOX_POLL_MS = 60_000
const NAV_POLL_MS = 60_000

/** For the menu badge: the viewer's chats with unread messages. */
export function useWhatsAppSummary({ enabled = true } = {}) {
  return useQuery({
    queryKey: queryKeys.whatsappSummary,
    queryFn: ({ signal }) => api.get('/whatsapp/summary', { signal }).then((res) => res.data),
    refetchInterval: NAV_POLL_MS,
    enabled,
  })
}

export function useWhatsAppInbox(filters) {
  return useQuery({
    queryKey: queryKeys.whatsappInbox(filters),
    queryFn: ({ signal }) => api.get('/whatsapp/inbox', { query: filters, signal }).then((res) => res.data),
    placeholderData: keepPreviousData,
    refetchInterval: INBOX_POLL_MS,
  })
}

/**
 * A lead's chat. Pages go back in time: the first page is the newest messages, "Show earlier"
 * loads the ones before.
 */
export function useLeadChat(leadId, { enabled = true } = {}) {
  return useInfiniteQuery({
    queryKey: queryKeys.whatsappChat(leadId),
    queryFn: ({ signal, pageParam }) =>
      api.get(`/whatsapp/leads/${leadId}`, { query: { before: pageParam }, signal }).then((res) => res.data),
    initialPageParam: undefined,
    getNextPageParam: (page) => (page.hasMore && page.messages.length > 0 ? page.messages[0].id : undefined),
    refetchInterval: CHAT_POLL_MS,
    enabled: enabled && Boolean(leadId),
  })
}

export function useWhatsAppTemplates({ enabled = true } = {}) {
  return useQuery({
    queryKey: queryKeys.whatsappTemplates,
    queryFn: ({ signal }) => api.get('/whatsapp/templates', { signal }).then((res) => res.data),
    staleTime: 5 * 60_000,
    enabled,
  })
}

/** A short-lived link to a message's photo or file. */
export function fetchWhatsAppFile(messageId) {
  return api.get(`/whatsapp/messages/${messageId}/media`).then((res) => res.data.file)
}

function useChatMutation(leadId, send) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: send,
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: queryKeys.whatsappChat(leadId) })
      queryClient.invalidateQueries({ queryKey: ['whatsapp', 'inbox'] })
      queryClient.invalidateQueries({ queryKey: queryKeys.whatsappSummary })
    },
  })
}

export function useSendWhatsAppText(leadId) {
  return useChatMutation(leadId, (text) =>
    api.post(`/whatsapp/leads/${leadId}/messages`, { text }).then((res) => res.data.message),
  )
}

export function useSendWhatsAppTemplate(leadId) {
  return useChatMutation(leadId, ({ name, language, params }) =>
    api.post(`/whatsapp/leads/${leadId}/templates`, { name, language, params }).then((res) => res.data.message),
  )
}

/** Sends a File. The caption and file name go in headers (the body is the file itself). */
export function useSendWhatsAppFile(leadId) {
  return useChatMutation(leadId, ({ file, caption }) =>
    api
      .post(`/whatsapp/leads/${leadId}/files`, file, {
        headers: {
          'X-Filename': encodeURIComponent(file.name ?? ''),
          ...(caption && { 'X-Caption': encodeURIComponent(caption) }),
        },
      })
      .then((res) => res.data.message),
  )
}

export function useMarkChatRead(leadId) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: () => api.post(`/whatsapp/leads/${leadId}/read`).then((res) => res.data),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['whatsapp', 'inbox'] })
      queryClient.invalidateQueries({ queryKey: queryKeys.whatsappSummary })
    },
  })
}

/**
 * Live updates while a chat or the inbox is on screen: the server says "lead X's chat changed"
 * (only for leads this person can see), and that chat, the inbox and the badge reload at once.
 */
export function useWhatsAppLive({ enabled = true } = {}) {
  const queryClient = useQueryClient()
  const onEvent = useCallback(
    (event, { reconnected }) => {
      if (event.type === 'ready') {
        // Something may have changed while we were reconnecting.
        if (reconnected) queryClient.invalidateQueries({ queryKey: queryKeys.whatsapp })
        return
      }
      if (event.type !== 'whatsapp') return
      if (event.leadId) queryClient.invalidateQueries({ queryKey: queryKeys.whatsappChat(event.leadId) })
      queryClient.invalidateQueries({ queryKey: ['whatsapp', 'inbox'] })
      queryClient.invalidateQueries({ queryKey: queryKeys.whatsappSummary })
    },
    [queryClient],
  )
  useEventStream('/whatsapp/stream', onEvent, { enabled })
}
