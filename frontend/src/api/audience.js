import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { api } from '../lib/api'

/** WhatsApp → Audience & Segments (backend: modules/audience, docs/whatsapp-audience.md). */
const BASE = '/whatsapp/audience'

/** Everything under ['audience'] refreshes together after a change. */
export const audienceKeys = {
  all: ['audience'],
  config: (brand) => ['audience', 'config', brand ?? 'all'],
  overview: (brand) => ['audience', 'overview', brand ?? 'all'],
  contacts: (filters) => ['audience', 'contacts', filters],
  contact: (id) => ['audience', 'contact', id],
  segments: (filters) => ['audience', 'segments', filters],
  segment: (id) => ['audience', 'segment', id],
  preview: (body) => ['audience', 'preview', body],
  tags: (filters) => ['audience', 'tags', filters],
  imports: (filters) => ['audience', 'imports', filters],
  import: (id) => ['audience', 'import', id],
  suppression: (filters) => ['audience', 'suppression', filters],
  consent: (part, filters) => ['audience', 'consent', part, filters ?? null],
}

const data = (res) => res.data

export function useAudienceConfig(brand, { enabled = true } = {}) {
  return useQuery({
    queryKey: audienceKeys.config(brand),
    queryFn: ({ signal }) => api.get(`${BASE}/config`, { query: { brand }, signal }).then(data),
    staleTime: 5 * 60_000,
    enabled,
  })
}

export function useAudienceOverview(brand) {
  return useQuery({
    queryKey: audienceKeys.overview(brand),
    queryFn: ({ signal }) => api.get(`${BASE}/overview`, { query: { brand }, signal }).then(data),
    placeholderData: keepPreviousData,
  })
}

export function useAudienceContacts(filters) {
  return useQuery({
    queryKey: audienceKeys.contacts(filters),
    queryFn: ({ signal }) => api.get(`${BASE}/contacts`, { query: filters, signal }).then(data),
    placeholderData: keepPreviousData,
  })
}

export function useAudienceContact(id) {
  return useQuery({
    queryKey: audienceKeys.contact(id),
    queryFn: ({ signal }) => api.get(`${BASE}/contacts/${id}`, { signal }).then((res) => res.data.contact),
    enabled: Boolean(id),
  })
}

export function useAudienceSegments(filters, { enabled = true } = {}) {
  return useQuery({
    queryKey: audienceKeys.segments(filters),
    queryFn: ({ signal }) => api.get(`${BASE}/segments`, { query: filters, signal }).then(data),
    placeholderData: keepPreviousData,
    enabled,
  })
}

export function useAudienceSegment(id) {
  return useQuery({
    queryKey: audienceKeys.segment(id),
    queryFn: ({ signal }) => api.get(`${BASE}/segments/${id}`, { signal }).then((res) => res.data.segment),
    enabled: Boolean(id),
  })
}

/** Live count and first page while building a segment (the body changes as the person types). */
export function useSegmentPreview(body, { enabled = true } = {}) {
  return useQuery({
    queryKey: audienceKeys.preview(body),
    queryFn: ({ signal }) => api.post(`${BASE}/segments/preview`, body, { signal }).then(data),
    placeholderData: keepPreviousData,
    enabled,
    retry: false,
  })
}

export function useAudienceTags(filters) {
  return useQuery({
    queryKey: audienceKeys.tags(filters),
    queryFn: ({ signal }) => api.get(`${BASE}/tags`, { query: filters, signal }).then(data),
  })
}

export function useAudienceImports(filters, { enabled = true } = {}) {
  return useQuery({
    queryKey: audienceKeys.imports(filters),
    queryFn: ({ signal }) => api.get(`${BASE}/imports`, { query: filters, signal }).then(data),
    placeholderData: keepPreviousData,
    enabled,
  })
}

/** One import; polls while it runs. */
export function useAudienceImport(id) {
  return useQuery({
    queryKey: audienceKeys.import(id),
    queryFn: ({ signal }) => api.get(`${BASE}/imports/${id}`, { signal }).then(data),
    enabled: Boolean(id),
    refetchInterval: (query) => (query.state.data?.import?.status === 'importing' ? 1500 : false),
  })
}

export function useSuppressionList(filters) {
  return useQuery({
    queryKey: audienceKeys.suppression(filters),
    queryFn: ({ signal }) => api.get(`${BASE}/suppression`, { query: filters, signal }).then(data),
    placeholderData: keepPreviousData,
  })
}

/** A POST/PATCH that refreshes everything audience-related when it succeeds. */
function useAudienceMutation(request) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: request,
    onSuccess: () => queryClient.invalidateQueries({ queryKey: audienceKeys.all }),
  })
}

export const useCreateSegment = () => useAudienceMutation((body) => api.post(`${BASE}/segments`, body).then((res) => res.data.segment))
export const useUpdateSegment = () =>
  useAudienceMutation(({ id, ...body }) => api.patch(`${BASE}/segments/${id}`, body).then((res) => res.data.segment))
export const useSegmentAction = () =>
  useAudienceMutation(({ id, action }) => api.post(`${BASE}/segments/${id}/${action}`).then((res) => res.data.segment))
export const useSegmentMembers = () =>
  useAudienceMutation(({ id, ...body }) => api.post(`${BASE}/segments/${id}/members`, body).then(data))
export const useCreateTag = () => useAudienceMutation((body) => api.post(`${BASE}/tags`, body).then((res) => res.data.tag))
export const useUpdateTag = () => useAudienceMutation(({ id, ...body }) => api.patch(`${BASE}/tags/${id}`, body).then((res) => res.data.tag))
export const useTagContacts = () => useAudienceMutation((body) => api.post(`${BASE}/contacts/tags`, body).then(data))
export const useSetConsent = () => useAudienceMutation((body) => api.post(`${BASE}/contacts/consent`, body).then(data))
export const useSuppress = () => useAudienceMutation((body) => api.post(`${BASE}/suppression`, body).then(data))
export const useLiftSuppression = () => useAudienceMutation((body) => api.post(`${BASE}/suppression/lift`, body).then(data))
export const useRefreshAudience = () => useAudienceMutation(() => api.post(`${BASE}/sync`).then(data))
export const useCommitImport = () => useAudienceMutation((id) => api.post(`${BASE}/imports/${id}/commit`).then(data))
export const useCancelImport = () => useAudienceMutation((id) => api.post(`${BASE}/imports/${id}/cancel`).then(data))

// ---- Consent collection (docs/whatsapp-audience.md, "Collecting consent") ----

const consentQuery = (part, path, filters, options = {}) => ({
  queryKey: audienceKeys.consent(part, filters),
  queryFn: ({ signal }) => api.get(`${BASE}/consent/${path}`, { query: filters, signal }).then(data),
  placeholderData: keepPreviousData,
  ...options,
})
export const useConsentAnalytics = (filters) => useQuery(consentQuery('analytics', 'analytics', filters))
export const useConsentEvents = (filters, options) => useQuery(consentQuery('events', 'events', filters, options))
export const useConsentPrompts = (filters, options) => useQuery(consentQuery('prompts', 'prompts', filters, options))
export const useConsentWordings = (filters) => useQuery(consentQuery('wordings', 'wordings', filters))
export const useConsentSettings = () => useQuery(consentQuery('settings', 'settings'))
export const useConsentImports = (filters, options) => useQuery(consentQuery('imports', 'imports', filters, options))
/** One consent import; polls while it is being applied. */
export function useConsentImport(id, filters) {
  return useQuery({
    queryKey: audienceKeys.consent('import', { id, ...filters }),
    queryFn: ({ signal }) => api.get(`${BASE}/consent/imports/${id}`, { query: filters, signal }).then(data),
    enabled: Boolean(id),
    placeholderData: keepPreviousData,
    refetchInterval: (query) => (query.state.data?.import?.status === 'applying' ? 1500 : false),
  })
}
export const useCreateWording = () => useAudienceMutation((body) => api.post(`${BASE}/consent/wordings`, body).then(data))
export const useRetireWording = () => useAudienceMutation((id) => api.post(`${BASE}/consent/wordings/${id}/retire`).then(data))
export const useUpdateConsentSettings = () =>
  useAudienceMutation(({ brand, ...body }) => api.patch(`${BASE}/consent/settings/${brand}`, body).then(data))
export const useConsentImportAction = () =>
  useAudienceMutation(({ id, action, body }) => api.post(`${BASE}/consent/imports/${id}/${action}`, body ?? {}).then(data))
export const createConsentImport = (body) => api.post(`${BASE}/consent/imports`, body).then((res) => res.data.import)
export const sendConsentRows = (id, rows) => api.post(`${BASE}/consent/imports/${id}/rows`, { rows }).then(data)

export const createImport = (body) => api.post(`${BASE}/imports`, body).then((res) => res.data.import)
export const sendImportRows = (id, rows) => api.post(`${BASE}/imports/${id}/rows`, { rows }).then(data)
export const revealContact = (id) => api.post(`${BASE}/contacts/${id}/reveal`).then(data)

/** GET a CSV (sample file, import report) through the signed-in API, as a Blob download. */
export async function downloadCsv(path, filename) {
  const response = await api.stream(`${BASE}${path}`)
  return { blob: await response.blob(), filename }
}

export const exportContacts = (filters, reason) => api.download(`${BASE}/contacts/export`, { filters, reason })
