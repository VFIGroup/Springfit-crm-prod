import { keepPreviousData, useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { api } from '../lib/api'
import { queryKeys } from './keys'

// Importing old ConvertWay chats (WhatsApp → Settings, docs/whatsapp-history.md).
const BASE = '/whatsapp/history'
// The API allows 1,000 requests in 15 minutes a person, and an import can take longer than that.
const WORKING_POLL_MS = 3000
const PART_TRIES = 4

/** The server is busy with this import: look again soon. */
export const isWorking = (item) => ['checking', 'importing', 'rolling_back'].includes(item?.status)

const pollWhileWorking = (busy) => (query) => (busy(query.state.data) ? WORKING_POLL_MS : false)

export function useHistoryImports(filters) {
  return useQuery({
    queryKey: [...queryKeys.chatHistory, 'imports', filters],
    queryFn: ({ signal }) => api.get(`${BASE}/imports`, { query: filters, signal }).then((res) => res.data),
    placeholderData: keepPreviousData,
    refetchInterval: pollWhileWorking((data) => data?.imports.some(isWorking)),
  })
}

export function useHistoryImport(id) {
  return useQuery({
    queryKey: [...queryKeys.chatHistory, 'import', id],
    queryFn: ({ signal }) => api.get(`${BASE}/imports/${id}`, { signal }).then((res) => res.data),
    refetchInterval: pollWhileWorking((data) => isWorking(data?.import)),
  })
}

/** check, start, stop, cancel, rollback, review. `mutate({ action, body })`. */
export function useHistoryAction(id) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: ({ action, body = {} }) => api.post(`${BASE}/imports/${id}/${action}`, body).then((res) => res.data),
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: queryKeys.chatHistory })
      // Lead chats show the imported messages too.
      queryClient.invalidateQueries({ queryKey: ['whatsapp', 'chat'] })
    },
  })
}

export function useHistoryReview(id, filters) {
  return useQuery({
    queryKey: [...queryKeys.chatHistory, 'review', id, filters],
    queryFn: ({ signal }) => api.get(`${BASE}/imports/${id}/review`, { query: filters, signal }).then((res) => res.data),
    placeholderData: keepPreviousData,
  })
}

/** Where the links of one file come from: of a message in a chat, or of one waiting for a decision. */
export const messageFilePath = (messageId, index) => `/whatsapp/messages/${messageId}/history-files/${index}`
export const reviewFilePath = (reviewId, index) => `${BASE}/review/${reviewId}/files/${index}`

/** Short-lived links to show and download a file. Not renewed by itself: that would restart a playing video. */
export function useHistoryFile(path, { enabled, staleTime }) {
  return useQuery({
    queryKey: ['whatsapp', 'history-file', path],
    queryFn: ({ signal }) => api.get(path, { signal }).then((res) => res.data.file),
    enabled,
    staleTime,
    retry: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  })
}

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

/** A short network problem shouldn't cost a whole upload: each part is tried a few times. */
async function sendPart(path, blob) {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await api.put(path, blob)
    } catch (error) {
      const passing = error.status === 0 || error.status === 429 || error.status >= 500
      if (!passing || attempt === PART_TRIES) throw error
      await wait(1000 * 2 ** (attempt - 1))
    }
  }
}

/** Uploads one file in parts and starts its dry run. `onProgress(0…1)`. Resolves to the import. */
export async function uploadHistoryFile(file, { brand, timezone, dateOrder }, onProgress) {
  const { data } = await api.post(`${BASE}/imports`, { brand, timezone, dateOrder, fileName: file.name, size: file.size })
  const { id } = data.import
  try {
    for (let part = 0; part < data.parts; part += 1) {
      const start = part * data.partBytes
      await sendPart(`${BASE}/imports/${id}/parts/${part}`, file.slice(start, start + data.partBytes, 'application/octet-stream'))
      onProgress((part + 1) / data.parts)
    }
  } catch (error) {
    await api.post(`${BASE}/imports/${id}/cancel`, {}).catch(() => {})
    throw error
  }
  return api.post(`${BASE}/imports/${id}/check`, {}).then((res) => res.data.import)
}

export async function historyReport(id) {
  const response = await api.stream(`${BASE}/imports/${id}/report.csv`)
  return response.blob()
}

export function useHistoryChats(filters) {
  return useQuery({
    queryKey: [...queryKeys.chatHistory, 'chats', filters],
    queryFn: ({ signal }) => api.get(`${BASE}/chats`, { query: filters, signal }).then((res) => res.data),
    placeholderData: keepPreviousData,
  })
}

/** One imported chat; pages go back in time. */
export function useHistoryChat(id) {
  return useInfiniteQuery({
    queryKey: [...queryKeys.chatHistory, 'chat', id],
    queryFn: ({ signal, pageParam }) =>
      api.get(`${BASE}/chats/${id}`, { query: { before: pageParam }, signal }).then((res) => res.data),
    initialPageParam: undefined,
    getNextPageParam: (page) => (page.hasMore && page.messages.length > 0 ? page.messages[0].id : undefined),
    // Opening a chat is logged: don't open it again just because the window got focus.
    refetchOnWindowFocus: false,
    staleTime: 5 * 60_000,
  })
}
