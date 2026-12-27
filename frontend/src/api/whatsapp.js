import { keepPreviousData, useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useCallback } from 'react'
import { api } from '../lib/api'
import { isChatOpen } from '../lib/openChats'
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

/** Approved templates for this lead's brand (each brand's WhatsApp account has its own). */
export function useWhatsAppTemplates(leadId, { enabled = true } = {}) {
  return useQuery({
    queryKey: [...queryKeys.whatsappTemplates, leadId],
    queryFn: ({ signal }) => api.get('/whatsapp/templates', { query: { leadId }, signal }).then((res) => res.data),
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

/** `replyTo`: the id of the chat message this one answers (shown quoted). */
export function useSendWhatsAppText(leadId) {
  return useChatMutation(leadId, ({ text, replyTo }) =>
    api.post(`/whatsapp/leads/${leadId}/messages`, { text, replyTo }).then((res) => res.data.message),
  )
}

/** Our reaction on a message ('' removes it). Shows at once; undone if WhatsApp refuses it. */
export function useSendWhatsAppReaction(leadId) {
  const queryClient = useQueryClient()
  const key = queryKeys.whatsappChat(leadId)
  const setReaction = (messageId, emoji) =>
    queryClient.setQueryData(key, (data) =>
      data
        ? {
            ...data,
            pages: data.pages.map((page) => ({
              ...page,
              messages: page.messages.map((message) =>
                message.id === messageId
                  ? { ...message, reactions: { ...message.reactions, business: emoji || null } }
                  : message,
              ),
            })),
          }
        : data,
    )
  return useMutation({
    mutationFn: ({ messageId, emoji }) =>
      api.post(`/whatsapp/leads/${leadId}/messages/${messageId}/reaction`, { emoji }).then((res) => res.data.reactions),
    onMutate: async ({ messageId, emoji, previous }) => {
      await queryClient.cancelQueries({ queryKey: key })
      setReaction(messageId, emoji)
      return { messageId, previous }
    },
    onError: (_error, _vars, context) => context && setReaction(context.messageId, context.previous),
    onSettled: () => queryClient.invalidateQueries({ queryKey: key }),
  })
}

export function useSendWhatsAppTemplate(leadId) {
  return useChatMutation(leadId, ({ name, language, params }) =>
    api.post(`/whatsapp/leads/${leadId}/templates`, { name, language, params }).then((res) => res.data.message),
  )
}

// ---- Sending templates (the Template service) ----

/** The lead's brand's approved templates, each saying whether the CRM can send it and why not. */
export function useLeadTemplates(leadId, { enabled = true } = {}) {
  return useQuery({
    queryKey: ['whatsapp', 'lead-templates', leadId],
    queryFn: ({ signal }) => api.get(`/whatsapp/leads/${leadId}/templates`, { signal }).then((res) => res.data),
    staleTime: 60_000,
    enabled: enabled && Boolean(leadId),
  })
}

/**
 * The server's view of sending this template to this lead with these values (nothing is sent):
 * every blank with its CRM value, the preview, problems, recipient, brand and estimate.
 */
export function usePrepareTemplate(leadId, input, { enabled = true } = {}) {
  return useQuery({
    queryKey: ['whatsapp', 'template-prepare', leadId, input],
    queryFn: ({ signal }) =>
      api.post(`/whatsapp/leads/${leadId}/templates/prepare`, input, { signal }).then((res) => res.data),
    placeholderData: keepPreviousData,
    staleTime: 0,
    enabled: enabled && Boolean(leadId && input?.template),
  })
}

/** Sends once per sendKey: the same key again returns what the first send did (never a second message). */
export function useSendLeadTemplate(leadId) {
  return useChatMutation(leadId, (input) =>
    api.post(`/whatsapp/leads/${leadId}/templates/send`, input).then((res) => res.data),
  )
}

/** The brand's header files of one kind (IMAGE, VIDEO or DOCUMENT), for this lead's brand. */
export function useLeadTemplateMedia(leadId, kind, { enabled = true } = {}) {
  return useQuery({
    queryKey: ['whatsapp', 'template-media', leadId, kind],
    queryFn: ({ signal }) =>
      api.get(`/whatsapp/leads/${leadId}/template-media`, { query: { kind }, signal }).then((res) => res.data.items),
    enabled: enabled && Boolean(leadId && kind),
  })
}

export function useUploadLeadTemplateMedia(leadId) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (file) =>
      api
        .post(`/whatsapp/leads/${leadId}/template-media`, file, {
          headers: { 'X-Filename': encodeURIComponent(file.name ?? '') },
        })
        .then((res) => res.data.item),
    onSettled: () => queryClient.invalidateQueries({ queryKey: ['whatsapp', 'template-media', leadId] }),
  })
}

/** A short-lived link to a header file (for the preview). */
export function fetchLeadTemplateMediaLink(leadId, mediaId) {
  return api.get(`/whatsapp/leads/${leadId}/template-media/${mediaId}/link`).then((res) => res.data)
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
      const refresh = () => {
        if (event.leadId) queryClient.invalidateQueries({ queryKey: queryKeys.whatsappChat(event.leadId) })
        queryClient.invalidateQueries({ queryKey: ['whatsapp', 'inbox'] })
        queryClient.invalidateQueries({ queryKey: queryKeys.whatsappSummary })
      }
      // A new message in a chat that's on screen: it has been seen. Mark it read first, so the
      // list and the menu never count it as unread.
      if (event.kind === 'message' && isChatOpen(event.leadId)) {
        api.post(`/whatsapp/leads/${event.leadId}/read`).catch(() => {}).finally(refresh)
      } else refresh()
    },
    [queryClient],
  )
  useEventStream('/whatsapp/stream', onEvent, { enabled })
}

// ---- AI assistant ----

const aiKeys = {
  settings: ['whatsapp', 'ai', 'settings'],
  stats: (days) => ['whatsapp', 'ai', 'stats', days],
  usage: (days) => ['whatsapp', 'ai', 'usage', days],
  credit: ['whatsapp', 'ai', 'credit'],
  sending: ['whatsapp', 'ai', 'sending'],
}

/** The assistant's settings, models and which providers have a key (people who run WhatsApp). */
export function useAiSettings() {
  return useQuery({
    queryKey: aiKeys.settings,
    queryFn: ({ signal }) => api.get('/whatsapp/ai/settings', { signal }).then((res) => res.data),
  })
}

export function useSaveAiSettings() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (body) => api.patch('/whatsapp/ai/settings', body).then((res) => res.data),
    onSuccess: (data) => {
      queryClient.setQueryData(aiKeys.settings, data)
      // The warning amount lives in the credit overview too.
      queryClient.invalidateQueries({ queryKey: aiKeys.credit })
    },
  })
}

/** Which WhatsApp numbers the CRM can send from (Meta refuses numbers billed on a partner's credit line). */
/**
 * Developers: each brand's WhatsApp sending profile, its numbers' status, the emergency switch
 * and the AI's permission (WhatsApp → AI assistant → Sending). Never carries a token or secret.
 */
export function useSending() {
  return useQuery({
    queryKey: aiKeys.sending,
    queryFn: ({ signal }) => api.get('/whatsapp/ai/sending', { signal }).then((res) => res.data),
  })
}

function useSendingMutation(send) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: send,
    onSuccess: (data) => queryClient.setQueryData(aiKeys.sending, data),
  })
}

/** "Check health now": Meta's health status for every number (read-only; it never verifies a number). */
export function useCheckSending() {
  return useSendingMutation(() => api.post('/whatsapp/ai/sending/check').then((res) => res.data))
}

/** The emergency switch: every send from the CRM for a brand, on or off. */
export function useSetBrandSending() {
  return useSendingMutation(({ brand, enabled, note }) =>
    api.patch(`/whatsapp/ai/sending/brands/${brand}`, { enabled, ...(note && { note }) }).then((res) => res.data),
  )
}

/** Let a brand that has been independent send in legacy mode again (may bill the partner). */
export function useReleaseIndependent() {
  return useSendingMutation(({ brand }) =>
    api
      .post(`/whatsapp/ai/sending/brands/${brand}/release-independent`, { confirmPartnerBilling: true })
      .then((res) => res.data),
  )
}

/** Allow (or stop) AI auto-replies from one verified number. */
export function useSetNumberAi() {
  return useSendingMutation(({ phoneNumberId, allow }) =>
    (allow
      ? api.post(`/whatsapp/ai/sending/numbers/${phoneNumberId}/ai`, { confirmNoOtherBot: true })
      : api.delete(`/whatsapp/ai/sending/numbers/${phoneNumberId}/ai`)
    ).then((res) => res.data),
  )
}

/** A refused or blocked number back to unverified, so staff may try sending again. */
export function useResetNumber() {
  return useSendingMutation(({ phoneNumberId }) =>
    api.post(`/whatsapp/ai/sending/numbers/${phoneNumberId}/reset`).then((res) => res.data),
  )
}

/** Tokens and estimated cost of the AI: per day, purpose, brand, model and person, and recent runs. */
export function useAiUsage(days) {
  return useQuery({
    queryKey: aiKeys.usage(days),
    queryFn: ({ signal }) => api.get('/whatsapp/ai/usage', { query: { days }, signal }).then((res) => res.data),
    placeholderData: keepPreviousData,
    refetchInterval: 60_000,
  })
}

/** The estimated credit left per provider, the warning amount, and the credit history. */
export function useAiCredit() {
  return useQuery({
    queryKey: aiKeys.credit,
    queryFn: ({ signal }) => api.get('/whatsapp/ai/credit', { signal }).then((res) => res.data),
    refetchInterval: 60_000,
  })
}

/** Records credit: { provider, type: 'topup' | 'sync', amountUsd, at?, note? }. */
export function useAddAiCredit() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (body) => api.post('/whatsapp/ai/credit', body).then((res) => res.data),
    onSuccess: (data) => queryClient.setQueryData(aiKeys.credit, data),
  })
}

export function useRemoveAiCredit() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (id) => api.delete(`/whatsapp/ai/credit/${id}`).then((res) => res.data),
    onSuccess: (data) => queryClient.setQueryData(aiKeys.credit, data),
  })
}

/** One test run: { brand, model, messages: [{ from, text }], customerName?, knowledge? }. */
export function useAiTest() {
  return useMutation({ mutationFn: (body) => api.post('/whatsapp/ai/test', body).then((res) => res.data) })
}

export function useAiStats(days) {
  return useQuery({
    queryKey: aiKeys.stats(days),
    queryFn: ({ signal }) => api.get('/whatsapp/ai/stats', { query: { days }, signal }).then((res) => res.data),
    refetchInterval: 60_000,
  })
}

/** "✨ Suggest": the assistant writes a reply for this chat (staff decide whether to send it). */
export function useSuggestReply(leadId) {
  return useMutation({
    mutationFn: () => api.post(`/whatsapp/leads/${leadId}/ai/suggest`).then((res) => res.data.suggestion),
  })
}

/** "Take over": a person steps into a chat the AI is answering (works like a reply). */
export function useTakeOverChat(leadId) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: () => api.post(`/whatsapp/leads/${leadId}/ai/take-over`).then((res) => res.data.ai),
    onSettled: () => queryClient.invalidateQueries({ queryKey: queryKeys.whatsappChat(leadId) }),
  })
}

/** The one-line summary after Take over (one cheap AI call; reused until a new message comes in). */
export function useSummariseChat(leadId) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: () => api.post(`/whatsapp/leads/${leadId}/ai/summary`).then((res) => res.data.summary),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: queryKeys.whatsappChat(leadId) }),
  })
}

/** 👍 / 👎 on an assistant message (0 clears). */
export function useRateAiMessage(leadId) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: ({ messageId, value }) =>
      api.post(`/whatsapp/messages/${messageId}/rating`, { value }).then((res) => res.data),
    onSettled: () => queryClient.invalidateQueries({ queryKey: queryKeys.whatsappChat(leadId) }),
  })
}

// ---- WhatsApp → Templates (people who run WhatsApp) ----

const templateLibraryKey = ['whatsapp-template-library']

/**
 * Every brand's template sync state, and the chosen brand's templates with the filters applied.
 * The server reads Meta every 15 minutes; this re-reads the server every minute while open.
 */
export function useTemplateLibrary(filters) {
  return useQuery({
    queryKey: [...templateLibraryKey, filters],
    queryFn: ({ signal }) => api.get('/whatsapp/templates/library', { query: filters, signal }).then((res) => res.data),
    placeholderData: keepPreviousData,
    refetchInterval: 60_000,
  })
}

/** "Refresh now": the server reads the brand's templates from Meta again (read-only). */
export function useRefreshTemplates() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (brand) => api.post('/whatsapp/templates/library/refresh', { brand }).then((res) => res.data.result),
    onSettled: () => queryClient.invalidateQueries({ queryKey: templateLibraryKey }),
  })
}

// ---- Template editor (whatsapp.templates) ----

const draftsKey = ['whatsapp-template-drafts']

export function useTemplateEditorOptions() {
  return useQuery({
    queryKey: ['whatsapp-template-editor'],
    queryFn: ({ signal }) => api.get('/whatsapp/templates/editor', { signal }).then((res) => res.data),
    staleTime: 60 * 60_000,
  })
}

export function useTemplateDrafts(brand, status) {
  return useQuery({
    queryKey: [...draftsKey, brand, status],
    queryFn: ({ signal }) =>
      api.get('/whatsapp/templates/drafts', { query: { brand, status }, signal }).then((res) => res.data.drafts),
    enabled: Boolean(brand),
  })
}

export function useTemplateDraft(draftId) {
  return useQuery({
    queryKey: [...draftsKey, 'one', draftId],
    queryFn: ({ signal }) => api.get(`/whatsapp/templates/drafts/${draftId}`, { signal }).then((res) => res.data.draft),
    enabled: Boolean(draftId),
  })
}

/** Meta's rules for the fields as typed (nothing is saved). */
export function useCheckTemplateDraft(fields, { enabled = true } = {}) {
  return useQuery({
    queryKey: ['whatsapp-template-check', fields],
    queryFn: ({ signal }) => api.post('/whatsapp/templates/drafts/check', fields, { signal }).then((res) => res.data),
    placeholderData: keepPreviousData,
    enabled: enabled && Boolean(fields?.brand),
  })
}

function useTemplateMutation(fn) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: fn,
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: draftsKey })
      queryClient.invalidateQueries({ queryKey: templateLibraryKey })
    },
  })
}

export const useSaveTemplateDraft = () =>
  useTemplateMutation(({ id, ...fields }) =>
    (id ? api.put(`/whatsapp/templates/drafts/${id}`, fields) : api.post('/whatsapp/templates/drafts', fields)).then(
      (res) => res.data.draft,
    ),
  )
export const useSubmitTemplateDraft = () =>
  useTemplateMutation((id) => api.post(`/whatsapp/templates/drafts/${id}/submit`).then((res) => res.data.draft))
export const useDeleteTemplateDraft = () =>
  useTemplateMutation((id) => api.delete(`/whatsapp/templates/drafts/${id}`).then((res) => res.data))
export const useDuplicateTemplate = () =>
  useTemplateMutation(({ templateId, draftId, name }) =>
    api
      .post(
        templateId ? `/whatsapp/templates/library/${templateId}/duplicate` : `/whatsapp/templates/drafts/${draftId}/duplicate`,
        name ? { name } : {},
      )
      .then((res) => res.data.draft),
  )
export const useEditTemplate = () =>
  useTemplateMutation((templateId) =>
    api.post(`/whatsapp/templates/library/${templateId}/edit`).then((res) => res.data.draft),
  )
export const useDeleteTemplate = () =>
  useTemplateMutation(({ templateId, confirmName }) =>
    api.delete(`/whatsapp/templates/library/${templateId}`, { body: { confirmName } }).then((res) => res.data),
  )
export const useSaveTemplateMapping = () =>
  useTemplateMutation(({ templateId, mapping }) =>
    api.put(`/whatsapp/templates/library/${templateId}/mapping`, { mapping }).then((res) => res.data.variableMap),
  )

export function useTemplateHistory({ templateId, draftId }) {
  return useQuery({
    queryKey: ['whatsapp-template-history', templateId, draftId],
    queryFn: ({ signal }) =>
      api
        .get(templateId ? `/whatsapp/templates/library/${templateId}/history` : `/whatsapp/templates/drafts/${draftId}/history`, {
          signal,
        })
        .then((res) => res.data.events),
  })
}

export function useTemplateFields() {
  return useQuery({
    queryKey: ['whatsapp-template-fields'],
    queryFn: ({ signal }) => api.get('/whatsapp/template-fields', { signal }).then((res) => res.data.fields),
    staleTime: 60 * 60_000,
  })
}

/** A brand's header files (template managers), for samples in the editor. */
export function useBrandTemplateMedia(brand, kind) {
  return useQuery({
    queryKey: ['whatsapp', 'brand-template-media', brand, kind],
    queryFn: ({ signal }) =>
      api.get('/whatsapp/templates/media', { query: { brand, kind }, signal }).then((res) => res.data.items),
    enabled: Boolean(brand && kind),
  })
}

export function useUploadBrandTemplateMedia(brand) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (file) =>
      api
        .post('/whatsapp/templates/media', file, {
          query: { brand },
          headers: { 'X-Filename': encodeURIComponent(file.name ?? '') },
        })
        .then((res) => res.data.item),
    onSettled: () => queryClient.invalidateQueries({ queryKey: ['whatsapp', 'brand-template-media', brand] }),
  })
}

// ---- Template analytics (whatsapp.templates) ----

export function useTemplateAnalytics(filters) {
  return useQuery({
    queryKey: ['whatsapp-template-analytics', filters],
    queryFn: ({ signal }) => api.get('/whatsapp/templates/analytics', { query: filters, signal }).then((res) => res.data),
    placeholderData: keepPreviousData,
  })
}

/** What Meta itself reports as cost for the brand's account in the period (asks Meta; approximate). */
export function useMetaReportedCosts(filters) {
  return useQuery({
    queryKey: ['whatsapp-meta-costs', filters],
    queryFn: ({ signal }) => api.get('/whatsapp/templates/analytics/meta-costs', { query: filters, signal }).then((res) => res.data),
    staleTime: 10 * 60 * 1000,
  })
}

/** The report as a CSV file: { blob, filename }. */
export async function downloadTemplateAnalytics(filters) {
  const response = await api.stream('/whatsapp/templates/analytics/export', { query: filters })
  const match = /filename="([^"]+)"/.exec(response.headers.get('content-disposition') ?? '')
  return { blob: await response.blob(), filename: match?.[1] ?? 'whatsapp-templates.csv' }
}
