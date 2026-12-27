import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { api } from '../lib/api'

// WhatsApp → Automations (docs/whatsapp-automations.md). Active automations refresh while open.
const BASE = '/whatsapp/automations'
const keys = {
  all: ['whatsapp-automations'],
  meta: ['whatsapp-automations', 'meta'],
  summary: (filters) => ['whatsapp-automations', 'summary', filters],
  list: (filters) => ['whatsapp-automations', 'list', filters],
  one: (id) => ['whatsapp-automations', 'one', id],
  runs: (id, filters) => ['whatsapp-automations', 'runs', id, filters],
  run: (runId) => ['whatsapp-automations', 'run', runId],
  failures: (id, filters) => ['whatsapp-automations', 'failures', id, filters],
  templates: (brand) => ['whatsapp-automations', 'templates', brand],
  samples: (id) => ['whatsapp-automations', 'samples', id],
  settings: ['whatsapp-automations', 'settings'],
  shopping: ['whatsapp-automations', 'shopping'],
}
const ACTIVE_MS = 15_000

/** Triggers (with what each needs), brands, condition fields, variables, limits, server mode. */
export function useAutomationMeta() {
  return useQuery({
    queryKey: keys.meta,
    queryFn: ({ signal }) => api.get(`${BASE}/meta`, { signal }).then((res) => res.data),
    staleTime: 60_000,
  })
}

/** Per brand: whether checkouts and website events arrive, when last, and the website code (managers). */
export function useShoppingSetup() {
  return useQuery({
    queryKey: keys.shopping,
    queryFn: ({ signal }) => api.get(`${BASE}/shopping`, { signal }).then((res) => res.data),
    staleTime: 60_000,
  })
}

export function useAutomationSummary(filters) {
  return useQuery({
    queryKey: keys.summary(filters),
    queryFn: ({ signal }) => api.get(`${BASE}/summary`, { query: filters, signal }).then((res) => res.data),
    placeholderData: keepPreviousData,
    refetchInterval: 60_000,
  })
}

export function useAutomations(filters) {
  return useQuery({
    queryKey: keys.list(filters),
    queryFn: ({ signal }) => api.get(BASE, { query: filters, signal }).then((res) => res.data),
    placeholderData: keepPreviousData,
    refetchInterval: (query) =>
      (query.state.data?.items ?? []).some((item) => item.status === 'active') ? ACTIVE_MS : 60_000,
  })
}

export function useAutomation(id, { enabled = true } = {}) {
  return useQuery({
    queryKey: keys.one(id),
    queryFn: ({ signal }) => api.get(`${BASE}/${id}`, { signal }).then((res) => res.data),
    enabled: enabled && Boolean(id),
    refetchInterval: (query) => (query.state.data?.status === 'active' ? ACTIVE_MS : false),
  })
}

export function useAutomationRuns(id, filters) {
  return useQuery({
    queryKey: keys.runs(id, filters),
    queryFn: ({ signal }) => api.get(`${BASE}/${id}/runs`, { query: filters, signal }).then((res) => res.data),
    enabled: Boolean(id),
    placeholderData: keepPreviousData,
    refetchInterval: ACTIVE_MS,
  })
}

export function useAutomationRun(runId) {
  return useQuery({
    queryKey: keys.run(runId),
    queryFn: ({ signal }) => api.get(`${BASE}/runs/${runId}`, { signal }).then((res) => res.data),
    enabled: Boolean(runId),
  })
}

export function useAutomationFailures(id, filters) {
  return useQuery({
    queryKey: keys.failures(id, filters),
    queryFn: ({ signal }) =>
      api.get(`${BASE}/${id}/failures`, { query: filters, signal }).then((res) => res.data),
    enabled: Boolean(id),
    placeholderData: keepPreviousData,
  })
}

/** The brand's Meta-approved templates, each with a preview filled with its examples. */
export function useAutomationTemplates(brand, { enabled = true } = {}) {
  return useQuery({
    queryKey: keys.templates(brand),
    queryFn: ({ signal }) => api.get(`${BASE}/templates`, { query: { brand }, signal }).then((res) => res.data),
    enabled: enabled && Boolean(brand),
    staleTime: 60_000,
  })
}

export function useAutomationSamples(id, { enabled = true } = {}) {
  return useQuery({
    queryKey: keys.samples(id),
    queryFn: ({ signal }) => api.get(`${BASE}/${id}/samples`, { signal }).then((res) => res.data),
    enabled: enabled && Boolean(id),
  })
}

/** What the journey would do for one real lead or order. Sends and saves nothing. */
export function usePreviewAutomation(id) {
  return useMutation({
    mutationFn: (body) => api.post(`${BASE}/${id}/preview`, body).then((res) => res.data),
  })
}

function useAutomationMutation(mutationFn) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn,
    onSuccess: (automation) => {
      if (automation?.id && automation.readiness) queryClient.setQueryData(keys.one(automation.id), automation)
    },
    onSettled: () => queryClient.invalidateQueries({ queryKey: keys.all }),
  })
}

export function useCreateAutomation() {
  return useAutomationMutation((body) => api.post(BASE, body).then((res) => res.data))
}

export function useUpdateAutomation(id) {
  return useAutomationMutation((body) => api.patch(`${BASE}/${id}`, body).then((res) => res.data))
}

export function useDuplicateAutomation() {
  return useAutomationMutation((id) => api.post(`${BASE}/${id}/duplicate`).then((res) => res.data))
}

/** submit, approval, activate, pause, resume, archive: `{ action, body }`. */
export function useAutomationAction(id) {
  return useAutomationMutation(({ action, body = {} }) =>
    api.post(`${BASE}/${id}/${action}`, body).then((res) => res.data),
  )
}

export function useCancelRun() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (runId) => api.post(`${BASE}/runs/${runId}/cancel`).then((res) => res.data),
    onSuccess: (run) => queryClient.setQueryData(keys.run(run.id), run),
    onSettled: () => queryClient.invalidateQueries({ queryKey: keys.all }),
  })
}

export function useAutomationSettings({ enabled = true } = {}) {
  return useQuery({
    queryKey: keys.settings,
    queryFn: ({ signal }) => api.get(`${BASE}/settings`, { signal }).then((res) => res.data),
    enabled,
  })
}

export function useUpdateAutomationSettings() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (body) => api.patch(`${BASE}/settings`, body).then((res) => res.data),
    onSettled: () => queryClient.invalidateQueries({ queryKey: keys.all }),
  })
}
