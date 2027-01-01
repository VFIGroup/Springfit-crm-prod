import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useAuth } from '../auth/useAuth'
import { P } from '../constants/permissions'
import { api } from '../lib/api'
import { useChatUnread } from './chat'
import { queryKeys } from './keys'
import { useDistributionStatus } from './distribution'
import { useIvrSummary } from './ivr'
import { useUnreadCount } from './notifications'
import { useServiceCounts } from './service'
import { useHelpQuestionCount, useNewFeedbackCount, useWhatsNew } from './help'
import { useWhatsAppSummary } from './whatsapp'

const DISTRIBUTION_BADGE = { off: 'Off', dry_run: 'Dry run', live: 'Live' }

const LIVE_POLL_MS = 20_000
const NAV_POLL_MS = 60_000

/** Sources, brands, statuses (labels + tones) and limits. Changes only with a deploy. */
export function useLeadConfig() {
  return useQuery({
    queryKey: queryKeys.leadConfig,
    queryFn: ({ signal }) => api.get('/leads/config', { signal }).then((res) => res.data),
    staleTime: Infinity,
  })
}

/** Paginated, filtered list. Keeps showing the previous page while the next one loads. */
export function useLeads(filters, { enabled = true } = {}) {
  return useQuery({
    queryKey: queryKeys.leadList(filters),
    queryFn: ({ signal }) => api.get('/leads', { query: filters, signal }).then((res) => res.data),
    placeholderData: keepPreviousData,
    enabled,
  })
}

/** View counts and the "waiting" headline. Also feeds the sidebar badge. */
export function useLeadSummary({ teamId, ownerId, enabled = true } = {}) {
  const focused = Boolean(teamId || ownerId)
  return useQuery({
    // The nav badge uses the plain key; the Leads page adds its team / person.
    queryKey: focused ? [...queryKeys.leadSummary, { teamId, ownerId }] : queryKeys.leadSummary,
    queryFn: ({ signal }) =>
      api.get('/leads/summary', { query: { teamId, ownerId }, signal }).then((res) => res.data),
    placeholderData: focused ? keepPreviousData : undefined,
    refetchInterval: NAV_POLL_MS,
    enabled,
  })
}

/**
 * Polls "how many leads matching these filters arrived since `since`?" every 20s while the tab
 * is visible (React Query pauses polling in background tabs).
 */
export function useLeadUpdates(filters, since) {
  return useQuery({
    queryKey: queryKeys.leadUpdates(filters, since),
    queryFn: ({ signal }) =>
      api.get('/leads/updates', { query: { ...filters, since }, signal }).then((res) => res.data),
    enabled: Boolean(since),
    refetchInterval: LIVE_POLL_MS,
    staleTime: LIVE_POLL_MS / 2,
  })
}

/** Future tab headline numbers (due buckets, by brand), for the same filters as the list. */
export function useFutureSummary(filters, { enabled = true } = {}) {
  return useQuery({
    queryKey: ['leads', 'future-summary', filters],
    queryFn: ({ signal }) =>
      api.get('/leads/future-summary', { query: { ...filters, view: 'future' }, signal }).then((res) => res.data),
    placeholderData: keepPreviousData,
    enabled,
  })
}

export function useLead(id) {
  return useQuery({
    queryKey: queryKeys.lead(id),
    queryFn: ({ signal }) => api.get(`/leads/${id}`, { signal }).then((res) => res.data.lead),
    enabled: Boolean(id),
  })
}

/** Folds another lead for the same person into this one (the other lead is deleted). */
export function useMergeLeads(leadId) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (otherId) => api.post(`/leads/${leadId}/merge`, { otherId }).then((res) => res.data.lead),
    onSuccess: (lead) => {
      queryClient.setQueryData(queryKeys.lead(leadId), lead)
      queryClient.invalidateQueries({ queryKey: queryKeys.leads })
      queryClient.invalidateQueries({ queryKey: queryKeys.leadActivity(leadId) })
    },
  })
}

export function useLeadActivity(id) {
  return useQuery({
    queryKey: queryKeys.leadActivity(id),
    queryFn: ({ signal }) =>
      api.get(`/leads/${id}/activity`, { query: { limit: 100 }, signal }).then((res) => res.data),
    enabled: Boolean(id),
  })
}

/** People and teams the signed-in user may assign leads to. */
export function useAssignees(search, { enabled = true } = {}) {
  return useQuery({
    queryKey: queryKeys.leadAssignees(search),
    queryFn: ({ signal }) =>
      api.get('/leads/assignees', { query: { search }, signal }).then((res) => res.data),
    placeholderData: keepPreviousData,
    enabled,
  })
}

function useLeadMutation(mutationFn, options = {}) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn,
    ...options,
    onSettled: () => queryClient.invalidateQueries({ queryKey: queryKeys.leads }),
  })
}

/** Resolves to { outcome: 'created' | 'merged' | 'duplicate_ignored', lead, message }. */
export function useCreateLead() {
  return useLeadMutation((body) =>
    api.post('/leads', body).then((res) => ({ ...res.data, message: res.message })),
  )
}

/** body: { leadIds, assigneeId } | { leadIds, teamId } | { leadIds, distributeTo } */
export function useAssignLeads() {
  return useLeadMutation((body) => api.post('/leads/assign', body).then((res) => res.data))
}

/** Adds the note to the timeline straight away; rolls back if the server refuses it. */
export function useAddLeadNote(leadId, author) {
  const queryClient = useQueryClient()
  const key = queryKeys.leadActivity(leadId)
  return useMutation({
    mutationFn: (text) => api.post(`/leads/${leadId}/notes`, { text }).then((res) => res.data.activity),
    onMutate: async (text) => {
      await queryClient.cancelQueries({ queryKey: key })
      const previous = queryClient.getQueryData(key)
      const optimistic = {
        id: `pending-${Date.now()}`,
        type: 'note',
        actor: author,
        data: { text },
        createdAt: new Date().toISOString(),
        pending: true,
      }
      queryClient.setQueryData(key, (current) =>
        current ? { ...current, activities: [optimistic, ...current.activities] } : current,
      )
      return { previous }
    },
    onError: (_error, _text, context) => queryClient.setQueryData(key, context?.previous),
    onSettled: () => queryClient.invalidateQueries({ queryKey: key }),
  })
}

/** Puts the updated lead straight into the cache, then refreshes lists and the timeline. */
function useLeadFlowMutation(leadId, path) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (body) => api.post(`/leads/${leadId}/${path}`, body).then((res) => res.data.lead),
    onSuccess: (lead) => queryClient.setQueryData(queryKeys.lead(leadId), lead),
    onSettled: () => queryClient.invalidateQueries({ queryKey: queryKeys.leads }),
  })
}

/** body: { outcome, note?, status?, followUpAt?, junkReason?, junkNote?, sale? } */
export function useLogCall(leadId) {
  return useLeadFlowMutation(leadId, 'calls')
}

/**
 * body: { status, followUpAt?, junkReason?, junkNote?, sale? }
 * sale (status "sale"): { items: [{ productId?, name, size?, quantity, unitPrice }] }
 */
export function useChangeStatus(leadId) {
  return useLeadFlowMutation(leadId, 'status')
}

/** Catalogue products for the Sale form (the lead's brand), with sizes and prices. */
export function useSaleProducts(brand, { enabled = true } = {}) {
  return useQuery({
    queryKey: queryKeys.saleProducts(brand),
    queryFn: ({ signal }) =>
      api.get('/leads/sale-products', { query: brand ? { brand } : {}, signal }).then((res) => res.data.products),
    staleTime: 5 * 60_000,
    enabled,
  })
}

/** My customers: sold leads in the person's scope, with totals. filters: { search, from, to, ownerId, page } */
export function useLeadSales(filters) {
  return useQuery({
    queryKey: queryKeys.leadSales(filters),
    queryFn: ({ signal }) => api.get('/leads/sales', { query: filters, signal }).then((res) => res.data),
    placeholderData: keepPreviousData,
  })
}

/** Teams the manager looks after, each with its people and their open leads. */
export function useLeadTeams({ enabled = true } = {}) {
  return useQuery({
    queryKey: queryKeys.leadTeams,
    queryFn: ({ signal }) => api.get('/leads/teams', { signal }).then((res) => res.data.teams),
    refetchInterval: NAV_POLL_MS,
    enabled,
  })
}

/** One person's profile page: today, pipeline and week/month/year numbers. */
export function usePersonProfile(userId, period) {
  return useQuery({
    queryKey: queryKeys.personProfile(userId, period),
    queryFn: ({ signal }) =>
      api.get(`/leads/people/${userId}/profile`, { query: { period }, signal }).then((res) => res.data),
    enabled: Boolean(userId),
    placeholderData: keepPreviousData,
    refetchInterval: 60_000,
  })
}

/** Moves a person's open leads in one team: { userId, teamId, to: 'team' } or { …, to: 'person', toUserId }. */
export function useMoveLeads() {
  return useLeadMutation(({ userId, ...body }) =>
    api.post(`/leads/people/${userId}/move-leads`, body).then((res) => res.data),
  )
}

/** Missed IVR calls of the signed-in person's brand teams, waiting to be picked up. */
export function useMissedIvr(query, { enabled = true } = {}) {
  return useQuery({
    queryKey: ['leads', 'missed-ivr', query],
    queryFn: ({ signal }) => api.get('/leads/missed-ivr', { query, signal }).then((res) => res.data),
    placeholderData: keepPreviousData,
    refetchInterval: LIVE_POLL_MS,
    enabled,
  })
}

/** Picks up a missed call: it becomes the signed-in person's lead. */
export function usePickUpMissedIvr() {
  return useLeadMutation((leadId) => api.post(`/leads/${leadId}/pick-up`).then((res) => res.data.lead))
}

/** Never cached: the full number lives only in the component that asked for it. */
export function useRevealPhone() {
  return useMutation({
    mutationFn: (leadId) => api.post(`/leads/${leadId}/reveal-phone`).then((res) => res.data),
  })
}

/** Badge numbers for the sidebar. Undefined numbers aren't shown. */
export function useNavCounts() {
  const { can } = useAuth()
  const summary = useLeadSummary({ enabled: can(P.LEAD_VIEW) })
  const unread = useUnreadCount()
  const distribution = useDistributionStatus({ enabled: can(P.LEAD_DISTRIBUTION_MANAGE) })
  const ivr = useIvrSummary({ enabled: can(P.IVR_DESK_MANAGE) || can(P.IVR_DESK_WORK) })
  const whatsapp = useWhatsAppSummary({ enabled: can(P.LEAD_VIEW) })
  const messages = useChatUnread()
  const service = useServiceCounts({ enabled: can(P.SERVICE_WORK) || can(P.SERVICE_MANAGE) || can(P.CUSTOMER_MANAGE) })
  const feedback = useNewFeedbackCount({ enabled: can(P.FEEDBACK_MANAGE) })
  const helpQuestions = useHelpQuestionCount({ enabled: can(P.FEEDBACK_MANAGE) })
  const whatsNew = useWhatsNew()
  return {
    feedbackNew: feedback.data || undefined,
    helpQuestionsNew: helpQuestions.data || undefined,
    whatsNew: whatsNew.data?.unseen || undefined,
    myTickets: service.data?.tickets.mine || undefined,
    ticketQueue: service.data?.tickets.queue || undefined,
    // Item codes from online orders waiting for a product (Products -> Shopify items).
    shopifySkus: service.data?.shopifySkus || undefined,
    newLeads: summary.data?.waiting.count,
    ivrCallBacks: ivr.data?.badge || undefined,
    notifications: unread.data || undefined,
    messages: messages.data?.messages || undefined,
    whatsappUnread: whatsapp.data?.mine || undefined,
    // Features set up on the server (menu items with `feature` wait for these).
    // Only people with leads may ask; others (e.g. someone who only approves automations) see the item.
    features: { whatsapp: can(P.LEAD_VIEW) ? Boolean(whatsapp.data?.enabled) : true },
    distribution: DISTRIBUTION_BADGE[distribution.data?.status],
  }
}

/** Developer → Fresh start: what it sets aside, and who is online. */
export function useFreshStart() {
  return useQuery({
    queryKey: queryKeys.freshStart,
    queryFn: ({ signal }) => api.get('/leads/fresh-start', { signal }).then((res) => res.data),
    refetchInterval: 30_000,
  })
}

/** Starts the fresh start (`on: true`) or undoes it. Every screen reloads its leads afterwards. */
export function useSetFreshStart() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: ({ on, sendWelcome = false }) =>
      (on ? api.post('/leads/fresh-start', { sendWelcome }) : api.delete('/leads/fresh-start')).then((res) => res.data),
    onSuccess: (data) => {
      queryClient.setQueryData(queryKeys.freshStart, data)
      queryClient.invalidateQueries()
    },
  })
}

