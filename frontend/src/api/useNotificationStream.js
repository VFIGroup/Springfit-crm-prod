import { useQueryClient } from '@tanstack/react-query'
import { useEffect, useRef } from 'react'
import { useNavigate } from 'react-router'
import { useAuth } from '../auth/useAuth'
import { useToast } from '../components/toast/useToast'
import { api } from '../lib/api'
import {
  changesLeads,
  notificationLink,
  toastActionLabel,
  TRANSFER_TYPES,
} from '../pages/notifications/notificationFormat'
import { queryKeys } from './keys'

const MIN_RETRY_MS = 2_000
const MAX_RETRY_MS = 60_000
const QUICK_RECONNECT_MS = 300 // the server closes the stream when the sign-in token runs out

/** Splits a Server-Sent Events chunk into JSON payloads of its `data:` lines. */
function parseEvent(block) {
  const data = block
    .split('\n')
    .filter((line) => line.startsWith('data:'))
    .map((line) => line.slice(5).trimStart())
    .join('\n')
  if (!data) return null // heartbeat comment or retry hint
  try {
    return JSON.parse(data)
  } catch {
    return null
  }
}

/**
 * Keeps one live connection to /notifications/stream while signed in (mount once, in the layout).
 *
 * - The token goes in the Authorization header (fetch streaming), never in the URL.
 * - Updates the unread badge, refreshes the inbox, transfer requests and lead lists, and shows a toast.
 * - Reconnects on its own: quickly when the server ends the stream (token expiry), with growing
 *   waits after errors. The unread count also polls every minute as a fallback.
 */
export function useNotificationStream() {
  const { user } = useAuth()
  const userId = user?.id
  const queryClient = useQueryClient()
  const toast = useToast()
  const navigate = useNavigate()

  // Latest helpers without restarting the connection when they change.
  const handlers = useRef({ toast, navigate })
  useEffect(() => {
    handlers.current = { toast, navigate }
  }, [toast, navigate])

  useEffect(() => {
    if (!userId) return undefined
    let stopped = false
    let controller = null
    let retryTimer = null
    let failures = 0
    let connectedBefore = false

    function handle(event) {
      if (event.type === 'ready' || event.type === 'unread_count') {
        queryClient.setQueryData(queryKeys.unreadCount, event.unreadCount)
        if (event.type === 'ready' && connectedBefore) {
          // Something may have arrived while we were reconnecting.
          queryClient.invalidateQueries({ queryKey: queryKeys.notifications })
          queryClient.invalidateQueries({ queryKey: queryKeys.transfers })
        }
        if (event.type === 'unread_count') queryClient.invalidateQueries({ queryKey: queryKeys.notificationList('unread') })
        return
      }
      if (event.type !== 'notification' || !event.notification) return

      const notification = event.notification
      queryClient.setQueryData(queryKeys.unreadCount, event.unreadCount)
      queryClient.invalidateQueries({ queryKey: queryKeys.notifications, refetchType: 'active' })
      if (TRANSFER_TYPES.has(notification.type)) queryClient.invalidateQueries({ queryKey: queryKeys.transfers })
      if (changesLeads(notification)) queryClient.invalidateQueries({ queryKey: queryKeys.leads })
      else if (notification.lead?.id) {
        // e.g. a declined request: the lead's drawer drops its "waiting" banner and shows the timeline entry
        queryClient.invalidateQueries({ queryKey: queryKeys.lead(notification.lead.id) })
        queryClient.invalidateQueries({ queryKey: queryKeys.leadActivity(notification.lead.id) })
      }

      const link = notificationLink(notification)
      const { toast: show, navigate: go } = handlers.current
      show.info(
        notification.title,
        notification.body || undefined,
        link ? { label: toastActionLabel(notification), onClick: () => go(link) } : undefined,
      )
    }

    function scheduleReconnect(delay) {
      if (stopped) return
      clearTimeout(retryTimer)
      retryTimer = setTimeout(connect, delay)
    }

    async function connect() {
      if (stopped) return
      controller = new AbortController()
      try {
        const response = await api.stream('/notifications/stream', { signal: controller.signal })
        const reader = response.body.pipeThrough(new TextDecoderStream()).getReader()
        let buffer = ''
        for (;;) {
          const { value, done } = await reader.read()
          if (done) break
          buffer += value.replace(/\r\n?/g, '\n')
          let boundary = buffer.indexOf('\n\n')
          while (boundary !== -1) {
            const event = parseEvent(buffer.slice(0, boundary))
            buffer = buffer.slice(boundary + 2)
            if (event) {
              if (event.type === 'ready') failures = 0
              handle(event)
              if (event.type === 'ready') connectedBefore = true
            }
            boundary = buffer.indexOf('\n\n')
          }
        }
        scheduleReconnect(QUICK_RECONNECT_MS)
      } catch (error) {
        // If the session ended, the auth provider signs out and this effect is cleaned up.
        if (stopped || error?.name === 'AbortError') return
        failures += 1
        const wait = Math.min(MAX_RETRY_MS, MIN_RETRY_MS * 2 ** (failures - 1))
        scheduleReconnect(wait + Math.random() * 1000)
      }
    }

    // Reconnect at once when the device comes back online instead of waiting out the backoff.
    function onOnline() {
      failures = 0
      controller?.abort()
      scheduleReconnect(0)
    }

    connect()
    window.addEventListener('online', onOnline)
    return () => {
      stopped = true
      clearTimeout(retryTimer)
      controller?.abort()
      window.removeEventListener('online', onOnline)
    }
  }, [userId, queryClient])
}
