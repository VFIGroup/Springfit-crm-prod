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

// ---- Developer → Emails → Announcements ---------------------------------------------------------

/** What was sent (newest first), the roles to choose from, and whether email works. */
export function useAnnouncements() {
  return useQuery({
    queryKey: queryKeys.announcements,
    queryFn: ({ signal }) => api.get('/help/announcements', { signal }).then((res) => res.data),
    // Progress while one is being sent.
    refetchInterval: (query) => (query.state.data?.sending ? 2_000 : false),
  })
}

/** draft: { subject, body, buttonLabel?, buttonUrl?, roleIds? }; null = nothing to show yet. */
export function useAnnouncementPreview(draft) {
  return useQuery({
    queryKey: [...queryKeys.announcements, 'preview', draft],
    queryFn: ({ signal }) => api.post('/help/announcements/preview', draft, { signal }).then((res) => res.data),
    enabled: Boolean(draft),
    placeholderData: keepPreviousData,
    retry: false,
  })
}

export function useSendAnnouncementTest() {
  return useMutation({ mutationFn: (draft) => api.post('/help/announcements/test', draft).then((res) => res.data) })
}

export function useSendAnnouncement() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (draft) => api.post('/help/announcements', draft).then((res) => res.data.announcement),
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: queryKeys.announcements })
      queryClient.invalidateQueries({ queryKey: queryKeys.whatsNew })
    },
  })
}

// ---- What's new, the tour, the help bot (everyone) ------------------------------------------------

/** The notes this person may see, and how many are new to them. */
export function useWhatsNew() {
  return useQuery({
    queryKey: queryKeys.whatsNew,
    queryFn: ({ signal }) => api.get('/help/whats-new', { signal }).then((res) => res.data),
    staleTime: 5 * 60_000,
    refetchInterval: 15 * 60_000,
  })
}

export function useMarkWhatsNewSeen() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: () => api.post('/help/whats-new/seen').then((res) => res.data),
    onSuccess: () =>
      queryClient.setQueryData(queryKeys.whatsNew, (current) =>
        current ? { ...current, unseen: 0, items: current.items.map((item) => ({ ...item, isNew: false })) } : current,
      ),
  })
}

export function useFinishTour() {
  return useMutation({ mutationFn: () => api.post('/help/tour/done').then((res) => res.data) })
}

/** 👍 / 👎 on a help-bot answer (value null clears it). */
export function useRateBotAnswer() {
  return useMutation({ mutationFn: ({ runId, value }) => api.post('/help/bot/rating', { runId, value }) })
}

/** "Send this question to the developer": the only way a help-bot question is kept. */
export function useShareBotQuestion() {
  return useMutation({
    mutationFn: ({ runId, question, answer }) =>
      api.post('/help/bot/questions', { ...(runId && { runId }), question, ...(answer && { answer }) }),
  })
}

// ---- Developer → Help content --------------------------------------------------------------------

export function useFaqAdmin() {
  return useQuery({
    queryKey: queryKeys.faqAdmin,
    queryFn: ({ signal }) => api.get('/help/manage/faq', { signal }).then((res) => res.data),
  })
}

function useHelpContentMutation(mutationFn, keys) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn,
    onSuccess: () => {
      for (const key of keys) queryClient.invalidateQueries({ queryKey: key })
    },
  })
}

export const useSaveFaq = () =>
  useHelpContentMutation(
    ({ id, ...body }) =>
      (id ? api.patch(`/help/manage/faq/${id}`, body) : api.post('/help/manage/faq', body)).then((res) => res.data.item),
    [queryKeys.faqAdmin, queryKeys.helpFaq],
  )

export const useMoveFaq = () =>
  useHelpContentMutation(
    ({ id, direction }) => api.post(`/help/manage/faq/${id}/move`, { direction }).then((res) => res.data),
    [queryKeys.faqAdmin, queryKeys.helpFaq],
  )

export function useWhatsNewAdmin() {
  return useQuery({
    queryKey: queryKeys.whatsNewAdmin,
    queryFn: ({ signal }) => api.get('/help/manage/whats-new', { signal }).then((res) => res.data.items),
  })
}

export const useSaveWhatsNew = () =>
  useHelpContentMutation(
    ({ id, ...body }) =>
      (id ? api.patch(`/help/manage/whats-new/${id}`, body) : api.post('/help/manage/whats-new', body)).then(
        (res) => res.data.item,
      ),
    [queryKeys.whatsNewAdmin, queryKeys.whatsNew],
  )

export function useHelpBotStats(days) {
  return useQuery({
    queryKey: queryKeys.helpBotStats(days),
    queryFn: ({ signal }) => api.get('/help/manage/bot', { query: { days }, signal }).then((res) => res.data),
  })
}

export function useHelpQuestions(filters) {
  return useQuery({
    queryKey: queryKeys.helpQuestions(filters),
    queryFn: ({ signal }) => api.get('/help/manage/questions', { query: filters, signal }).then((res) => res.data),
    placeholderData: keepPreviousData,
  })
}

export function useHelpQuestionCount({ enabled }) {
  return useQuery({
    queryKey: queryKeys.helpQuestionCount,
    queryFn: ({ signal }) => api.get('/help/manage/questions/count', { signal }).then((res) => res.data.new),
    enabled,
    refetchInterval: 5 * 60_000,
  })
}

export const useUpdateHelpQuestion = () =>
  useHelpContentMutation(
    ({ id, status }) => api.patch(`/help/manage/questions/${id}`, { status }).then((res) => res.data.item),
    [['help', 'manage', 'questions'], ['help', 'manage', 'bot']],
  )
