import { useQueryClient } from '@tanstack/react-query'
import { useCallback } from 'react'
import { useNavigate } from 'react-router'
import { useAuth } from '../auth/useAuth'
import { useToast } from '../components/toast/useToast'
import { api } from '../lib/api'
import { isChatOpen } from '../lib/openChats'
import { useEventStream } from '../lib/useEventStream'
import {
  changesLeads,
  isServiceNotification,
  isVisitNotification,
  notificationLink,
  toastActionLabel,
  TRANSFER_TYPES,
} from '../pages/notifications/notificationFormat'
import { handleChatEvent, refreshChatAfterReconnect } from './chatLive'
import { queryKeys } from './keys'

/**
 * Live notifications while signed in (mounted once, in the layout): updates the unread badge,
 * refreshes the inbox, transfer requests and lead lists, and shows a toast.
 * The unread count also polls every minute as a fallback (see useUnreadCount).
 */
export function useNotificationStream() {
  const { user } = useAuth()
  const queryClient = useQueryClient()
  const toast = useToast()
  const navigate = useNavigate()

  const onEvent = useCallback(
    (event, { reconnected }) => {
      if (event.type === 'ready' || event.type === 'unread_count') {
        queryClient.setQueryData(queryKeys.unreadCount, event.unreadCount)
        if (reconnected) {
          // Something may have arrived while we were reconnecting.
          queryClient.invalidateQueries({ queryKey: queryKeys.notifications })
          queryClient.invalidateQueries({ queryKey: queryKeys.transfers })
          refreshChatAfterReconnect(queryClient)
        }
        if (event.type === 'unread_count') {
          queryClient.invalidateQueries({ queryKey: queryKeys.notificationList('unread') })
        }
        return
      }
      // Staff messages: applied straight to the chat list and history.
      if (event.type?.startsWith('chat.')) {
        handleChatEvent(queryClient, event, { me: user?.id, toast, navigate })
        return
      }
      // Developer → Fresh start was pressed (or undone): which leads people see changed, everywhere.
      if (event.type === 'leads_reset') {
        queryClient.invalidateQueries()
        return
      }
      // Someone set, changed or removed their profile photo.
      if (event.type === 'photos_changed') {
        queryClient.invalidateQueries({ queryKey: queryKeys.userPhotos })
        return
      }
      // A WhatsApp message arrived, or ticks changed, on one of the person's chats.
      // (An open chat refreshes itself from the WhatsApp live stream, after marking itself read.)
      if (event.type === 'whatsapp') {
        if (!isChatOpen(event.leadId)) queryClient.invalidateQueries({ queryKey: queryKeys.whatsapp })
        return
      }
      if (event.type !== 'notification' || !event.notification) return

      const notification = event.notification
      // A WhatsApp message in a chat you're looking at: no pop-up, and it's already read.
      if (notification.type === 'whatsapp_message' && isChatOpen(notification.lead?.id)) {
        api.post(`/notifications/${notification.id}/read`).catch(() => {})
        return
      }
      queryClient.setQueryData(queryKeys.unreadCount, event.unreadCount)
      queryClient.invalidateQueries({ queryKey: queryKeys.notifications, refetchType: 'active' })
      if (TRANSFER_TYPES.has(notification.type)) queryClient.invalidateQueries({ queryKey: queryKeys.transfers })
      if (changesLeads(notification)) queryClient.invalidateQueries({ queryKey: queryKeys.leads })
      else if (notification.lead?.id) {
        // e.g. a declined request: the lead's drawer drops its "waiting" banner and shows the timeline entry
        queryClient.invalidateQueries({ queryKey: queryKeys.lead(notification.lead.id) })
        queryClient.invalidateQueries({ queryKey: queryKeys.leadActivity(notification.lead.id) })
      }

      if (isVisitNotification(notification)) queryClient.invalidateQueries({ queryKey: queryKeys.visits })
      if (isServiceNotification(notification)) queryClient.invalidateQueries({ queryKey: queryKeys.service })

      const link = notificationLink(notification)
      toast.info(
        notification.title,
        notification.body || undefined,
        link ? { label: toastActionLabel(notification), onClick: () => navigate(link) } : undefined,
      )
    },
    [queryClient, toast, navigate, user?.id],
  )

  useEventStream('/notifications/stream', onEvent, { enabled: Boolean(user?.id) })
}
