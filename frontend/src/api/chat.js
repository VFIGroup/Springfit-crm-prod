import { keepPreviousData, useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useAuth } from '../auth/useAuth'
import { api } from '../lib/api'
import { previewFor } from '../pages/messages/chatFormat'
import { queryKeys } from './keys'

/** Staff messages: queries, mutations, and the cache edits the live stream (chatLive.js) uses. */

// ---- Cache edits ----

/** Adds a message to an opened chat's history, or replaces it (matched by id, or by clientId for our own sends). */
export function upsertMessage(queryClient, conversationId, message) {
  queryClient.setQueryData(queryKeys.chatMessages(conversationId), (old) => {
    if (!old) return old // that chat isn't loaded: it loads fresh when opened
    let found = false
    const same = (candidate) => candidate.id === message.id || (message.clientId && candidate.clientId === message.clientId)
    const pages = old.pages.map((page) => ({
      ...page,
      messages: page.messages.map((candidate) => {
        if (!same(candidate)) return candidate
        found = true
        return message
      }),
    }))
    if (!found) pages[0] = { ...pages[0], messages: [...pages[0].messages, message] }
    return { ...old, pages }
  })
}

/** Replaces one chat in the list (or adds it). */
export function upsertConversation(queryClient, conversation) {
  queryClient.setQueryData(queryKeys.chatConversations, (old) => {
    if (!old) return old
    return old.some((item) => item.id === conversation.id)
      ? old.map((item) => (item.id === conversation.id ? conversation : item))
      : [conversation, ...old]
  })
}

export function patchConversation(queryClient, conversationId, change) {
  queryClient.setQueryData(queryKeys.chatConversations, (old) =>
    old?.map((item) => (item.id === conversationId ? { ...item, ...(typeof change === 'function' ? change(item) : change) } : item)),
  )
}

/** Oldest first, from the pages the infinite query keeps (newest page first). */
export const flattenMessages = (data) => (data ? [...data.pages].reverse().flatMap((page) => page.messages) : [])

// ---- Reading ----

export function useChatConversations() {
  return useQuery({
    queryKey: queryKeys.chatConversations,
    queryFn: ({ signal }) => api.get('/chat/conversations', { signal }).then((res) => res.data.conversations),
    refetchInterval: 60_000, // keeps the online dots fresh; messages arrive live
  })
}

/** { messages, chats }: unread numbers for the menu badge. */
export function useChatUnread() {
  return useQuery({
    queryKey: queryKeys.chatUnread,
    queryFn: ({ signal }) => api.get('/chat/unread', { signal }).then((res) => res.data),
    refetchInterval: 60_000,
  })
}

export function useChatPeople(search, { enabled = true } = {}) {
  return useQuery({
    queryKey: queryKeys.chatPeople(search),
    queryFn: ({ signal }) => api.get('/chat/people', { query: { q: search, limit: 100 }, signal }).then((res) => res.data.people),
    placeholderData: keepPreviousData,
    staleTime: 30_000,
    enabled,
  })
}

/** A chat's history, newest page first; `fetchNextPage` loads older messages. */
export function useChatMessages(conversationId) {
  return useInfiniteQuery({
    queryKey: queryKeys.chatMessages(conversationId),
    queryFn: ({ pageParam, signal }) =>
      api.get(`/chat/conversations/${conversationId}/messages`, { query: { before: pageParam, limit: 30 }, signal }).then((res) => res.data),
    initialPageParam: undefined,
    getNextPageParam: (last) => (last.hasMore ? last.messages[0]?.id : undefined),
    enabled: Boolean(conversationId),
  })
}

// ---- Sending ----

const pendingMessage = (conversationId, user, { clientId, text, replyTo, files, mentions = [] }) => ({
  id: `pending-${clientId}`,
  clientId,
  conversationId,
  kind: 'text',
  sender: { id: user.id, name: user.name },
  text,
  attachments: files,
  mentions,
  forwarded: false,
  pinned: false,
  replyTo: replyTo ? { id: replyTo.id, sender: replyTo.sender, deleted: false, preview: replyTo.preview ?? previewFor(replyTo) } : null,
  reactions: [],
  editedAt: null,
  deleted: false,
  createdAt: new Date().toISOString(),
  status: 'sending',
})

/**
 * Sends a message. It shows at once (a clock), is swapped for the saved one when the server
 * answers, and stays on screen marked "failed" (with Retry) if it can't be sent.
 * Variables: { clientId, text, replyTo (a message), files (uploaded: [{id, name, mime, bytes}]), mentions: [{ id, name }] }.
 */
export function useSendMessage(conversationId) {
  const queryClient = useQueryClient()
  const { user } = useAuth()
  return useMutation({
    mutationFn: ({ clientId, text, replyTo, files, mentions = [] }) =>
      api
        .post(`/chat/conversations/${conversationId}/messages`, {
          text,
          clientId,
          replyTo: replyTo?.id ?? null,
          fileIds: files.map((file) => file.id),
          mentions: mentions.map((person) => person.id),
        })
        .then((res) => res.data.message),
    onMutate: (variables) => {
      upsertMessage(queryClient, conversationId, pendingMessage(conversationId, user, variables))
      patchConversation(queryClient, conversationId, (chat) => ({
        lastMessage: { id: `pending-${variables.clientId}`, sender: { id: user.id, name: user.name }, preview: previewFor(variables.files.length ? { text: variables.text, attachments: variables.files } : { text: variables.text }), at: new Date().toISOString() },
        lastMessageAt: new Date().toISOString(),
        unread: chat.unread,
      }))
    },
    onSuccess: (message) => {
      upsertMessage(queryClient, conversationId, message)
      patchConversation(queryClient, conversationId, {
        lastMessage: { id: message.id, sender: message.sender, preview: previewFor(message), at: message.createdAt },
        lastMessageAt: message.createdAt,
      })
    },
    onError: (_error, variables) => {
      upsertMessage(queryClient, conversationId, { ...pendingMessage(conversationId, user, variables), status: 'failed' })
    },
  })
}

/** Uploads one photo or PDF to a chat; it goes out with the next message. */
export const uploadChatFile = (conversationId, blob, name) =>
  api.post(`/chat/conversations/${conversationId}/files`, blob, { query: { name } }).then((res) => res.data.file)

/** A short-lived link for a file in a chat (photos show through it). */
export function useChatFileLink(fileId, { enabled = true } = {}) {
  return useQuery({
    queryKey: queryKeys.chatFile(fileId),
    queryFn: () => api.get(`/chat/files/${fileId}`).then((res) => res.data.file),
    staleTime: 9 * 60_000, // links last 20 minutes
    gcTime: 15 * 60_000,
    enabled: enabled && Boolean(fileId),
  })
}

export const fetchChatFileLink = (fileId) => api.get(`/chat/files/${fileId}`).then((res) => res.data.file)

/** Sent while typing. Failures don't matter. */
export const sendTyping = (conversationId) => api.post(`/chat/conversations/${conversationId}/typing`).catch(() => {})

// ---- Changing messages ----

export function useEditMessage(conversationId) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: ({ id, text }) => api.patch(`/chat/messages/${id}`, { text }).then((res) => res.data.message),
    onSuccess: (message) => {
      upsertMessage(queryClient, conversationId, message)
      patchConversation(queryClient, conversationId, (chat) =>
        chat.lastMessage?.id === message.id ? { lastMessage: { ...chat.lastMessage, preview: previewFor(message) } } : {},
      )
    },
  })
}

export function useDeleteMessage(conversationId) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (id) => api.delete(`/chat/messages/${id}`).then((res) => res.data.message),
    onSuccess: (message) => {
      upsertMessage(queryClient, conversationId, message)
      patchConversation(queryClient, conversationId, (chat) =>
        chat.lastMessage?.id === message.id ? { lastMessage: { ...chat.lastMessage, preview: 'Message deleted' } } : {},
      )
    },
  })
}

/** Messages in a chat that contain the text (starts at two letters). */
export function useChatSearch(conversationId, text) {
  return useQuery({
    queryKey: queryKeys.chatSearch(conversationId, text),
    queryFn: ({ signal }) =>
      api.get(`/chat/conversations/${conversationId}/search`, { query: { q: text }, signal }).then((res) => res.data.messages),
    enabled: text.trim().length >= 2,
    staleTime: 15_000,
    placeholderData: keepPreviousData,
  })
}

/** A chat's pinned messages, most recently pinned first. */
export function useChatPinned(conversationId) {
  return useQuery({
    queryKey: queryKeys.chatPinned(conversationId),
    queryFn: ({ signal }) => api.get(`/chat/conversations/${conversationId}/pinned`, { signal }).then((res) => res.data.messages),
  })
}

export function useTogglePin(conversationId) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: ({ id, pinned }) => api.patch(`/chat/messages/${id}/pin`, { pinned }).then((res) => res.data.message),
    onSuccess: (message) => {
      upsertMessage(queryClient, conversationId, message)
      queryClient.invalidateQueries({ queryKey: queryKeys.chatPinned(conversationId) })
    },
  })
}

/** Sends a copy of a message to other chats; the new messages arrive on the live stream. */
export function useForwardMessage() {
  return useMutation({
    mutationFn: ({ id, conversationIds }) => api.post(`/chat/messages/${id}/forward`, { conversationIds }).then((res) => res.data.messages),
  })
}

/**
 * A small card for a ticket or customer link in a message. The server checks this viewer's own
 * access; if they cannot open it (or it is gone) there is simply no card, only the plain link.
 */
export function useLinkPreview(link) {
  return useQuery({
    queryKey: queryKeys.chatLink(link.type, link.id),
    queryFn: ({ signal }) => api.get('/chat/link-preview', { query: { type: link.type, id: link.id }, signal }).then((res) => res.data.preview),
    retry: false,
    staleTime: 5 * 60_000,
  })
}

/** Who has seen one of my messages. */
export function useMessageInfo(messageId) {
  return useQuery({
    queryKey: queryKeys.chatMessageInfo(messageId),
    queryFn: ({ signal }) => api.get(`/chat/messages/${messageId}/info`, { signal }).then((res) => res.data),
    gcTime: 0,
  })
}

/** Add or remove my reaction. It changes on screen straight away and is corrected by the server's answer. */
export function useToggleReaction(conversationId) {
  const queryClient = useQueryClient()
  const { user } = useAuth()
  return useMutation({
    mutationFn: ({ id, emoji }) => api.post(`/chat/messages/${id}/reactions`, { emoji }).then((res) => res.data.message),
    onMutate: ({ id, emoji }) => {
      queryClient.setQueryData(queryKeys.chatMessages(conversationId), (old) => {
        if (!old) return old
        return {
          ...old,
          pages: old.pages.map((page) => ({
            ...page,
            messages: page.messages.map((message) => {
              if (message.id !== id) return message
              const existing = message.reactions.find((reaction) => reaction.emoji === emoji)
              let reactions
              if (!existing) reactions = [...message.reactions, { emoji, users: [user.id] }]
              else if (existing.users.includes(user.id)) {
                reactions = message.reactions
                  .map((reaction) => (reaction.emoji === emoji ? { ...reaction, users: reaction.users.filter((userId) => userId !== user.id) } : reaction))
                  .filter((reaction) => reaction.users.length > 0)
              } else {
                reactions = message.reactions.map((reaction) => (reaction.emoji === emoji ? { ...reaction, users: [...reaction.users, user.id] } : reaction))
              }
              return { ...message, reactions }
            }),
          })),
        }
      })
    },
    onSuccess: (message) => upsertMessage(queryClient, conversationId, message),
    onError: () => queryClient.invalidateQueries({ queryKey: queryKeys.chatMessages(conversationId) }),
  })
}

// ---- Chats ----

/** Tells the server this chat is read up to now (and clears its badge at once). */
export function useMarkChatRead() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (conversationId) => api.post(`/chat/conversations/${conversationId}/read`).then((res) => res.data),
    onMutate: (conversationId) => patchConversation(queryClient, conversationId, { unread: 0, mentions: 0 }),
    onSuccess: (summary) => queryClient.setQueryData(queryKeys.chatUnread, summary),
  })
}

export function useOpenDirectChat() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (userId) => api.post('/chat/conversations/direct', { userId }).then((res) => res.data.conversation),
    onSuccess: (conversation) => upsertConversation(queryClient, conversation),
  })
}

export function useCreateGroup() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (body) => api.post('/chat/conversations/group', body).then((res) => res.data.conversation),
    onSuccess: (conversation) => upsertConversation(queryClient, conversation),
  })
}

function useConversationMutation(request) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: request,
    onSuccess: (conversation) => conversation && upsertConversation(queryClient, conversation),
  })
}

export const useRenameGroup = () =>
  useConversationMutation(({ id, name }) => api.patch(`/chat/conversations/${id}`, { name }).then((res) => res.data.conversation))
export const useChatPreferences = () =>
  useConversationMutation(({ id, ...body }) => api.patch(`/chat/conversations/${id}/me`, body).then((res) => res.data.conversation))
export const useAddGroupMembers = () =>
  useConversationMutation(({ id, userIds }) => api.post(`/chat/conversations/${id}/members`, { userIds }).then((res) => res.data.conversation))
export const useSetGroupAdmin = () =>
  useConversationMutation(({ id, userId, admin }) =>
    api.patch(`/chat/conversations/${id}/members/${userId}`, { admin }).then((res) => res.data.conversation),
  )

/** An admin removes someone, or a person leaves (their own id). */
export function useRemoveGroupMember() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: ({ id, userId }) => api.delete(`/chat/conversations/${id}/members/${userId}`).then((res) => res.data),
    onSuccess: (data, { id }) => {
      if (data.left) queryClient.setQueryData(queryKeys.chatConversations, (old) => old?.filter((chat) => chat.id !== id))
      else if (data.conversation) upsertConversation(queryClient, data.conversation)
      queryClient.invalidateQueries({ queryKey: queryKeys.chatUnread })
    },
  })
}

// ---- ✨ Writing help ----

/** { available, modes: [{ key, label }] }: whether the AI helper works on this server. */
export function useRewriteStatus() {
  return useQuery({
    queryKey: queryKeys.chatAiStatus,
    queryFn: ({ signal }) => api.get('/chat/ai/status', { signal }).then((res) => res.data),
    staleTime: 10 * 60_000,
  })
}

/** Rewrites a draft: { text, mode } -> { text, mode, unchanged }. Nothing is saved or sent. */
export function useRewrite() {
  return useMutation({ mutationFn: (body) => api.post('/chat/ai/rewrite', body).then((res) => res.data) })
}
