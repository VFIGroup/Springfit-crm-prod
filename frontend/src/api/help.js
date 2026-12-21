import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { api } from '../lib/api'
import { queryKeys } from './keys'

/** Help page: FAQs, the help contact, feedback; Developer: the feedback inbox and the welcome email. */

export function useHelpFaq() {
  return useQuery({
    queryKey: queryKeys.helpFaq,
    queryFn: ({ signal }) => api.get('/help/faq', { signal }).then((res) => res.data.groups),
    staleTime: 10 * 60_000,
  })
}

/** Who "Message the developer" opens a chat with ({ id, name } or null). */
export function useHelpContact() {
  return useQuery({
    queryKey: queryKeys.helpContact,
    queryFn: ({ signal }) => api.get('/help/contact', { signal }).then((res) => res.data.contact),
    staleTime: 10 * 60_000,
  })
}

export function useSetHelpContact() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (userId) => api.patch('/help/contact', { userId }).then((res) => res.data.contact),
    onSuccess: (contact) => queryClient.setQueryData(queryKeys.helpContact, contact),
  })
}

export function useMyFeedback() {
  return useQuery({
    queryKey: queryKeys.myFeedback,
    queryFn: ({ signal }) => api.get('/help/feedback/mine', { signal }).then((res) => res.data.items),
  })
}

/** Sends feedback, then its screenshot (if any). */
export function useSendFeedback() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async ({ screenshot, ...body }) => {
      const { feedback } = (await api.post('/help/feedback', body)).data
      if (screenshot) {
        await api.post(`/help/feedback/${feedback.id}/screenshot`, screenshot, {
          headers: { 'Content-Type': screenshot.type },
        })
      }
      return feedback
    },
    onSettled: () => queryClient.invalidateQueries({ queryKey: queryKeys.myFeedback }),
  })
}

export async function feedbackScreenshotLink(id) {
  const { data } = await api.get(`/help/feedback/${id}/screenshot`)
  return data.link.url
}

// ---- Developer -----------------------------------------------------------------------------------

export function useFeedbackInbox(params) {
  return useQuery({
    queryKey: [...queryKeys.feedbackInbox, params],
    queryFn: ({ signal }) => api.get('/help/feedback', { query: params, signal }).then((res) => res.data),
    placeholderData: keepPreviousData,
  })
}

export function useNewFeedbackCount({ enabled }) {
  return useQuery({
    queryKey: queryKeys.feedbackCount,
    queryFn: ({ signal }) => api.get('/help/feedback/count', { signal }).then((res) => res.data.new),
    enabled,
    refetchInterval: 2 * 60_000,
  })
}

export function useUpdateFeedback() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: ({ id, ...body }) => api.patch(`/help/feedback/${id}`, body).then((res) => res.data.feedback),
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: queryKeys.feedbackInbox })
      queryClient.invalidateQueries({ queryKey: queryKeys.feedbackCount })
    },
  })
}

export function useWelcomeStatus() {
  return useQuery({
    queryKey: queryKeys.welcomeStatus,
    queryFn: ({ signal }) => api.get('/help/welcome', { signal }).then((res) => res.data),
    // Progress while it sends.
    refetchInterval: (query) => (query.state.data?.job && !query.state.data.job.done ? 2_000 : false),
  })
}

export function useWelcomePreview(roleId) {
  return useQuery({
    queryKey: [...queryKeys.welcomeStatus, 'preview', roleId],
    queryFn: ({ signal }) => api.get('/help/welcome/preview', { query: { roleId }, signal }).then((res) => res.data),
    enabled: Boolean(roleId),
    placeholderData: keepPreviousData,
  })
}

export function useSendWelcomeTest() {
  return useMutation({ mutationFn: () => api.post('/help/welcome/test').then((res) => res.data) })
}

export function useSendWelcome() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (again) => api.post('/help/welcome/send', { again }).then((res) => res.data),
    onSettled: () => queryClient.invalidateQueries({ queryKey: queryKeys.welcomeStatus }),
  })
}
