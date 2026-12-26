import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { api, saveFile } from '../lib/api'

// WhatsApp → Campaigns (docs/whatsapp-campaigns.md). Running campaigns refresh while open.
const BASE = '/whatsapp/campaigns'
const keys = {
  all: ['whatsapp-campaigns'],
  meta: ['whatsapp-campaigns', 'meta'],
  list: (filters) => ['whatsapp-campaigns', 'list', filters],
  one: (id) => ['whatsapp-campaigns', 'one', id],
  recipients: (id, filters) => ['whatsapp-campaigns', 'recipients', id, filters],
  templates: (brand, purpose) => ['whatsapp-campaigns', 'templates', brand, purpose],
  segments: (id) => ['whatsapp-campaigns', 'segments', id],
  imports: (id) => ['whatsapp-campaigns', 'imports', id],
  media: (brand, kind) => ['whatsapp-campaigns', 'media', brand, kind],
  leads: (id, q) => ['whatsapp-campaigns', 'leads', id, q],
}
const LIVE_MS = 5_000
const SETTLING_MS = 30_000
const isLive = (status) => status === 'running' || status === 'scheduled'
// Delivery and read receipts keep arriving after the last message: refresh for an hour after.
const settling = (campaign) =>
  Boolean(campaign?.completedAt) && Date.now() - new Date(campaign.completedAt).getTime() < 3_600_000
const refreshEvery = (campaign) => (isLive(campaign?.status) ? LIVE_MS : settling(campaign) ? SETTLING_MS : false)

/** Brands, statuses, sources, rates and whether this server sends at all. */
export function useCampaignMeta() {
  return useQuery({
    queryKey: keys.meta,
    queryFn: ({ signal }) => api.get(`${BASE}/meta`, { signal }).then((res) => res.data),
    staleTime: 60_000,
  })
}

export function useCampaigns(filters) {
  return useQuery({
    queryKey: keys.list(filters),
    queryFn: ({ signal }) => api.get(BASE, { query: filters, signal }).then((res) => res.data),
    placeholderData: keepPreviousData,
    refetchInterval: (query) => {
      const campaigns = query.state.data?.campaigns ?? []
      if (campaigns.some((c) => isLive(c.status))) return LIVE_MS
      return campaigns.some(settling) ? SETTLING_MS : 60_000
    },
  })
}

export function useCampaign(id, { enabled = true } = {}) {
  return useQuery({
    queryKey: keys.one(id),
    queryFn: ({ signal }) => api.get(`${BASE}/${id}`, { signal }).then((res) => res.data.campaign),
    enabled: enabled && Boolean(id),
    refetchInterval: (query) => refreshEvery(query.state.data),
  })
}

export function useCampaignRecipients(id, filters, { live = false } = {}) {
  return useQuery({
    queryKey: keys.recipients(id, filters),
    queryFn: ({ signal }) => api.get(`${BASE}/${id}/recipients`, { query: filters, signal }).then((res) => res.data),
    placeholderData: keepPreviousData,
    enabled: Boolean(id),
    refetchInterval: live ? LIVE_MS : false,
  })
}

export function useCampaignTemplates(brand, purpose, { enabled = true } = {}) {
  return useQuery({
    queryKey: keys.templates(brand, purpose),
    queryFn: ({ signal }) =>
      api.get(`${BASE}/templates`, { query: { brand, purpose }, signal }).then((res) => res.data.templates),
    enabled: enabled && Boolean(brand),
    staleTime: 60_000,
  })
}

export function useAudienceSegments(id, { enabled = true } = {}) {
  return useQuery({
    queryKey: keys.segments(id),
    queryFn: ({ signal }) => api.get(`${BASE}/${id}/audience/segments`, { signal }).then((res) => res.data.segments),
    enabled: enabled && Boolean(id),
    staleTime: 5 * 60_000,
  })
}

export function useAudienceLeadSearch(id, q, { enabled = true } = {}) {
  return useQuery({
    queryKey: keys.leads(id, q),
    queryFn: ({ signal }) => api.get(`${BASE}/${id}/audience/leads`, { query: { q }, signal }).then((res) => res.data.leads),
    enabled: enabled && Boolean(id),
    placeholderData: keepPreviousData,
  })
}

function useCampaignMutation(fn, { invalidateList = true } = {}) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: fn,
    onSuccess: (campaign) => {
      if (campaign?.id) queryClient.setQueryData(keys.one(campaign.id), (old) => ({ ...old, ...campaign }))
    },
    onSettled: (campaign) => {
      if (campaign?.id) queryClient.invalidateQueries({ queryKey: keys.one(campaign.id) })
      if (invalidateList) queryClient.invalidateQueries({ queryKey: ['whatsapp-campaigns', 'list'] })
    },
  })
}

export function useCreateCampaign() {
  return useCampaignMutation((body) => api.post(BASE, body).then((res) => res.data.campaign))
}

export function useUpdateCampaign(id) {
  return useCampaignMutation((body) => api.patch(`${BASE}/${id}`, body).then((res) => res.data.campaign), {
    invalidateList: false,
  })
}

export function useDiscardCampaign() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (id) => api.delete(`${BASE}/${id}`),
    onSettled: () => queryClient.invalidateQueries({ queryKey: keys.all }),
  })
}

export function useDuplicateCampaign() {
  return useCampaignMutation((id) => api.post(`${BASE}/${id}/duplicate`).then((res) => res.data.campaign))
}

/** Finished imports (WhatsApp → Audience & Segments → Imports) this campaign can be sent to. */
export function useCampaignImports(id) {
  return useQuery({
    queryKey: keys.imports(id),
    queryFn: ({ signal }) => api.get(`${BASE}/${id}/audience/imports`, { signal }).then((res) => res.data.imports),
    enabled: Boolean(id),
  })
}

/** The brand's files for a photo, video or document header. */
export function useCampaignMedia(brand, kind) {
  return useQuery({
    queryKey: keys.media(brand, kind),
    queryFn: ({ signal }) => api.get(`${BASE}/media`, { query: { brand, kind }, signal }).then((res) => res.data.items),
    enabled: Boolean(brand && kind),
  })
}

export function useUploadCampaignMedia(brand) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (file) =>
      api
        .post(`${BASE}/media`, file, { query: { brand }, headers: { 'X-Filename': encodeURIComponent(file.name ?? '') } })
        .then((res) => res.data.item),
    onSettled: () => queryClient.invalidateQueries({ queryKey: ['whatsapp-campaigns', 'media', brand] }),
  })
}

/** A short-lived link to show a header picture. Null while it loads, or for a file that isn't one. */
export function useCampaignMediaLink(brand, mediaId, { enabled = true } = {}) {
  const link = useQuery({
    queryKey: ['whatsapp-campaigns', 'media-link', brand, mediaId],
    queryFn: ({ signal }) => api.get(`${BASE}/media/${mediaId}/link`, { query: { brand }, signal }).then((res) => res.data),
    enabled: enabled && Boolean(brand && mediaId),
    staleTime: 5 * 60_000,
  })
  return link.data?.url ?? null
}

export function usePreviewAudience(id) {
  return useMutation({ mutationFn: () => api.post(`${BASE}/${id}/audience/preview`).then((res) => res.data) })
}

const action = (path) => (id, body) => api.post(`${BASE}/${id}/${path}`, body).then((res) => res.data.campaign)
export const useSubmitCampaign = () => useCampaignMutation((id) => action('submit')(id))
export const useDecideCampaign = () => useCampaignMutation(({ id, ...body }) => action('approval')(id, body))
export const useLaunchCampaign = () => useCampaignMutation(({ id, ...body }) => action('launch')(id, body))
export const usePauseCampaign = () => useCampaignMutation(({ id, ...body }) => action('pause')(id, body))
export const useResumeCampaign = () => useCampaignMutation(({ id, ...body }) => action('resume')(id, body))
export const useUnscheduleCampaign = () => useCampaignMutation((id) => action('unschedule')(id))
export const useCancelCampaign = () => useCampaignMutation(({ id, ...body }) => action('cancel')(id, body))

/** The recipient report as a CSV file (masked numbers; the download is logged). */
export async function downloadCampaignReport(id) {
  const { blob, filename } = await api.download(`${BASE}/${id}/export`)
  saveFile(blob, filename)
}

export function useCampaignSettings({ enabled = true } = {}) {
  return useQuery({
    queryKey: [...keys.all, 'settings'],
    queryFn: ({ signal }) => api.get(`${BASE}/settings`, { signal }).then((res) => res.data.settings),
    enabled,
  })
}

export function useUpdateCampaignSettings() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (body) => api.patch(`${BASE}/settings`, body).then((res) => res.data.settings),
    onSettled: () => queryClient.invalidateQueries({ queryKey: keys.all }),
  })
}
