import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { api } from '../lib/api'
import { queryKeys } from './keys'

/** Orbi, the helper on every page. The conversation itself lives in the browser (components/orbi). */

/** { enabled, available, reason, dailyLimit, left, leads } */
export function useOrbiStatus({ enabled = true } = {}) {
  return useQuery({
    queryKey: queryKeys.orbiStatus,
    queryFn: ({ signal }) => api.get('/orbi/status', { signal }).then((res) => res.data),
    staleTime: 5 * 60_000,
    // The button hides while this is unknown, so a failed check (a blip, a busy server) keeps
    // retrying, a little more slowly each time, instead of hiding Orbi until the next page load.
    retry: 8,
    retryDelay: (attempt) => Math.min(60_000, 2_000 * 2 ** attempt),
    enabled,
  })
}

/** Asks Orbi: { messages: [{ role, text }], page } -> { text, blocks, usage }. */
export function useOrbiAsk() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (body) => api.post('/orbi/ask', body).then((res) => res.data),
    // The "questions left today" number.
    onSettled: () => queryClient.invalidateQueries({ queryKey: queryKeys.orbiStatus }),
  })
}

/** Sends Orbi's draft as a normal Messages message (opens the direct chat first). */
export async function sendDraft({ userId, text, clientId }) {
  const { data } = await api.post('/chat/conversations/direct', { userId })
  const conversation = data.conversation
  await api.post(`/chat/conversations/${conversation.id}/messages`, { text, clientId, replyTo: null, fileIds: [], mentions: [] })
  return conversation
}
