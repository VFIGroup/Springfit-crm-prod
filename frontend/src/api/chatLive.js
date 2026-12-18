import { api } from '../lib/api'
import { clearTyping, setTyping } from '../lib/chatTyping'
import { notifyDesktop } from '../lib/desktopNotify'
import { isChatOpen } from '../lib/openChats'
import { previewFor } from '../pages/messages/chatFormat'
import { patchConversation, upsertMessage } from './chat'
import { queryKeys } from './keys'

/** Chats open on screen are tracked under this key (see lib/openChats.js). */
export const staffChatKey = (conversationId) => `staff:${conversationId}`

const onMessagesPage = () => window.location.pathname.startsWith('/messages')

/**
 * Applies one live event about staff messages (they arrive on the notification stream) straight
 * to the cached chat list and history, so nothing reloads. `me` is the signed-in person's id.
 */
export function handleChatEvent(queryClient, event, { me, toast, navigate }) {
  switch (event.type) {
    case 'chat.message': {
      const { conversationId, message } = event
      const mine = message.sender?.id === me
      const tagged = (message.mentions ?? []).some((person) => person.id === me)
      upsertMessage(queryClient, conversationId, message)
      if (message.sender) clearTyping(conversationId, message.sender.id)

      const chats = queryClient.getQueryData(queryKeys.chatConversations)
      const chat = chats?.find((item) => item.id === conversationId)
      if (!chat) queryClient.invalidateQueries({ queryKey: queryKeys.chatConversations }) // a new chat we haven't seen
      else {
        patchConversation(queryClient, conversationId, {
          lastMessage: { id: message.id, sender: message.sender, preview: previewFor(message), at: message.createdAt },
          lastMessageAt: message.createdAt,
          // The open chat clears this itself once it is read (see ChatPane).
          unread: chat.unread + (!mine && message.kind === 'text' ? 1 : 0),
          mentions: (chat.mentions ?? 0) + (!mine && message.kind === 'text' && tagged ? 1 : 0),
        })
      }
      if (!mine && message.kind === 'text') {
        queryClient.invalidateQueries({ queryKey: queryKeys.chatUnread })
        const watching = isChatOpen(staffChatKey(conversationId)) && document.visibilityState === 'visible'
        // A muted chat stays quiet, unless the message tags you.
        const wanted = !watching && (!chat?.muted || tagged)
        const place = chat?.type === 'group' ? ` in ${chat.name}` : ''
        const title = `${message.sender?.name ?? 'Someone'}${place}${tagged ? ' mentioned you' : ''}`
        const open = () => navigate(`/messages/${conversationId}`)
        if (wanted && !onMessagesPage()) toast.info(title, previewFor(message), { label: 'Open', onClick: open })
        if (wanted) notifyDesktop({ title, body: previewFor(message), tag: `chat-${conversationId}`, onClick: open })
      }
      return
    }
    case 'chat.update': {
      const { conversationId, message } = event
      upsertMessage(queryClient, conversationId, message)
      queryClient.invalidateQueries({ queryKey: queryKeys.chatPinned(conversationId) })
      patchConversation(queryClient, conversationId, (chat) =>
        chat.lastMessage?.id === message.id ? { lastMessage: { ...chat.lastMessage, preview: previewFor(message) } } : {},
      )
      return
    }
    case 'chat.read': {
      // Someone read the chat: their "seen" ticks. If it was me (another tab), clear my badge.
      patchConversation(queryClient, event.conversationId, (chat) => ({
        members: chat.members.map((member) => (member.id === event.userId ? { ...member, lastReadAt: event.at } : member)),
        ...(event.userId === me ? { unread: 0, mentions: 0 } : {}),
      }))
      if (event.userId === me) queryClient.invalidateQueries({ queryKey: queryKeys.chatUnread })
      return
    }
    case 'chat.typing':
      setTyping(event.conversationId, event.user)
      return
    case 'chat.conversation': {
      if (event.removed) {
        queryClient.setQueryData(queryKeys.chatConversations, (old) => old?.filter((chat) => chat.id !== event.conversationId))
        queryClient.invalidateQueries({ queryKey: queryKeys.chatUnread })
      } else queryClient.invalidateQueries({ queryKey: queryKeys.chatConversations })
      return
    }
    default:
  }
}

/** After a reconnection something may have been missed: reload what is on screen. */
export function refreshChatAfterReconnect(queryClient) {
  queryClient.invalidateQueries({ queryKey: queryKeys.chat })
}

/** Marks a chat read on the server without waiting (used when it is on screen). */
export const markChatReadQuietly = (conversationId) => api.post(`/chat/conversations/${conversationId}/read`).catch(() => {})
