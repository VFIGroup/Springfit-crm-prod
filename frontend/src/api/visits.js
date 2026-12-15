import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { api } from '../lib/api'
import { queryKeys } from './keys'

/**
 * Field visits: My day, visits, the team map, dealers and beat plans.
 * Every change refreshes everything under ['visits'] (lists, my day, maps), because one action
 * (a check-in, an approved plan) shows up in several places.
 */

const data = (res) => res.data

export function useVisitConfig() {
  return useQuery({
    queryKey: queryKeys.visitConfig,
    queryFn: ({ signal }) => api.get('/visits/config', { signal }).then(data),
    staleTime: 5 * 60_000,
  })
}

export function useMyDay() {
  return useQuery({
    queryKey: queryKeys.myDay,
    queryFn: ({ signal }) => api.get('/visits/my-day', { signal }).then(data),
    refetchInterval: 60_000,
  })
}

export function useVisits(filters, { enabled = true } = {}) {
  return useQuery({
    queryKey: queryKeys.visitList(filters),
    queryFn: ({ signal }) => api.get('/visits', { query: filters, signal }).then(data),
    placeholderData: keepPreviousData,
    enabled,
  })
}

export function useVisit(id) {
  return useQuery({
    queryKey: queryKeys.visit(id),
    queryFn: ({ signal }) => api.get(`/visits/${id}`, { signal }).then((res) => res.data.visit),
    enabled: Boolean(id),
  })
}

export function useTeamMap(filters, { live = false } = {}) {
  return useQuery({
    queryKey: queryKeys.teamMap(filters),
    queryFn: ({ signal }) => api.get('/visits/team-map', { query: filters, signal }).then(data),
    placeholderData: keepPreviousData,
    refetchInterval: live ? 60_000 : false,
  })
}

export function useFieldPeople({ enabled = true } = {}) {
  return useQuery({
    queryKey: queryKeys.fieldPeople,
    queryFn: ({ signal }) => api.get('/visits/people', { signal }).then((res) => res.data.people),
    staleTime: 60_000,
    enabled,
  })
}

export function useDealers(filters, { enabled = true } = {}) {
  return useQuery({
    queryKey: queryKeys.dealerList(filters),
    queryFn: ({ signal }) => api.get('/dealers', { query: filters, signal }).then(data),
    placeholderData: keepPreviousData,
    enabled,
  })
}

export function useDealer(id) {
  return useQuery({
    queryKey: queryKeys.dealer(id),
    queryFn: ({ signal }) => api.get(`/dealers/${id}`, { signal }).then((res) => res.data.dealer),
    enabled: Boolean(id),
  })
}

export function usePlans(filters) {
  return useQuery({
    queryKey: queryKeys.planList(filters),
    queryFn: ({ signal }) => api.get('/beat-plans', { query: filters, signal }).then((res) => res.data.plans),
  })
}

export function usePlanOverview({ enabled = true } = {}) {
  return useQuery({
    queryKey: queryKeys.planOverview,
    queryFn: ({ signal }) => api.get('/beat-plans/people', { signal }).then((res) => res.data.people),
    enabled,
  })
}

export function usePlan(id) {
  return useQuery({
    queryKey: queryKeys.plan(id),
    queryFn: ({ signal }) => api.get(`/beat-plans/${id}`, { signal }).then((res) => res.data.plan),
    enabled: Boolean(id),
  })
}

function useVisitMutation(mutationFn) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn,
    onSuccess: () => queryClient.invalidateQueries({ queryKey: queryKeys.visits }),
  })
}

/** Sends a photo (JPEG Blob) and returns its id. */
export const uploadPhoto = (blob) => api.post('/visits/photos', blob).then((res) => res.data.photo.id)

export const useStartDay = () => useVisitMutation((position) => api.post('/visits/my-day/start', position ?? {}).then(data))
export const useEndDay = () => useVisitMutation((position) => api.post('/visits/my-day/end', position ?? {}).then(data))

/** Check in: uploads the photo, then checks in with it and the GPS position. */
export const useCheckIn = () =>
  useVisitMutation(async ({ id, photo, position }) => {
    const photoId = await uploadPhoto(photo)
    return api
      .post(`/visits/${id}/check-in`, { photoId, ...position, deviceAt: new Date().toISOString() })
      .then((res) => res.data.visit)
  })

export const useCheckOut = () =>
  useVisitMutation(({ id, position, feedback }) =>
    api
      .post(`/visits/${id}/check-out`, { ...(position ?? {}), feedback, deviceAt: new Date().toISOString() })
      .then((res) => res.data.visit),
  )

export function useSaveFeedback() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: ({ id, ...feedback }) => api.patch(`/visits/${id}/feedback`, feedback).then((res) => res.data.visit),
    onSuccess: (visit) => queryClient.setQueryData(queryKeys.visit(visit.id), visit),
  })
}

export const useCreateVisit = () => useVisitMutation((body) => api.post('/visits', body).then((res) => res.data.visit))
export const useCancelVisit = () =>
  useVisitMutation(({ id, reason }) => api.post(`/visits/${id}/cancel`, { reason }).then((res) => res.data.visit))
export const useRescheduleVisit = () =>
  useVisitMutation(({ id, plannedDate }) => api.post(`/visits/${id}/reschedule`, { plannedDate }).then((res) => res.data.visit))

export const useCreateDealer = () => useVisitMutation((body) => api.post('/dealers', body).then((res) => res.data.dealer))
export const useUpdateDealer = () =>
  useVisitMutation(({ id, ...changes }) => api.patch(`/dealers/${id}`, changes).then((res) => res.data.dealer))
export const useImportDealers = () => useVisitMutation((body) => api.post('/dealers/import', body).then(data))

export const useCreatePlan = () => useVisitMutation((body) => api.post('/beat-plans', body).then((res) => res.data.plan))
export const useUpdatePlan = () =>
  useVisitMutation(({ id, ...changes }) => api.patch(`/beat-plans/${id}`, changes).then((res) => res.data.plan))
export const usePlanAction = () =>
  useVisitMutation(({ id, action, body }) => api.post(`/beat-plans/${id}/${action}`, body ?? {}).then((res) => res.data.plan))
export const useDiscardPlan = () => useVisitMutation((id) => api.delete(`/beat-plans/${id}`).then(data))

/** Uploaded travel plans (Excel), newest first, with how their visits are going. */
export function useTravelPlans({ enabled = true } = {}) {
  return useQuery({
    queryKey: queryKeys.travelPlans,
    queryFn: ({ signal }) => api.get('/visits/travel-plans', { signal }).then((res) => res.data.travelPlans),
    enabled,
  })
}

/** Reads uploaded sheets and matches executives and shops. Saves nothing. */
export const useCheckTravelPlans = () =>
  useMutation({ mutationFn: (body) => api.post('/visits/travel-plans/check', body).then(data) })
export const useScheduleTravelPlans = () => useVisitMutation((body) => api.post('/visits/travel-plans', body).then(data))
export const useWithdrawTravelPlan = () =>
  useVisitMutation((id) => api.post(`/visits/travel-plans/${id}/withdraw`).then((res) => res.data.travelPlan))

export function useSaveVisitSettings() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (changes) => api.patch('/visits/settings', changes).then((res) => res.data.settings),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: queryKeys.visits }),
  })
}

// ---- Ticket visits: inspections at a customer's home, sent by the service team ----

/** The executive's ticket visits: { today, upcoming, done }. */
export function useTicketVisits({ enabled = true } = {}) {
  return useQuery({
    queryKey: queryKeys.ticketVisits,
    queryFn: ({ signal }) => api.get('/visits/ticket-visits', { signal }).then(data),
    refetchInterval: 60_000,
    enabled,
  })
}

/** One ticket visit for its executive: the ticket, the customer's address, updates, the report. */
export function useVisitTicket(visitId) {
  return useQuery({
    queryKey: queryKeys.visitTicket(visitId),
    queryFn: ({ signal }) => api.get(`/visits/${visitId}/ticket`, { signal }).then(data),
    enabled: Boolean(visitId),
    refetchInterval: 60_000,
  })
}

export function useSaveInspection() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: ({ id, ...changes }) => api.patch(`/visits/${id}/inspection`, changes).then(data),
    onSuccess: (result, { id }) => queryClient.setQueryData(queryKeys.visitTicket(id), result),
  })
}

export function useAddInspectionPhoto() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: ({ id, photo }) => api.post(`/visits/${id}/inspection/photos`, photo).then(data),
    onSuccess: (result, { id }) => queryClient.setQueryData(queryKeys.visitTicket(id), result),
  })
}

/** A short-lived link to one inspection photo. */
export function useInspectionPhoto(visitId, fileId) {
  return useQuery({
    queryKey: queryKeys.inspectionPhoto(visitId, fileId),
    queryFn: ({ signal }) =>
      api.get(`/visits/${visitId}/inspection/photos/${fileId}`, { signal }).then((res) => res.data.file),
    staleTime: 4 * 60_000,
  })
}

/** The customer's phone for an open ticket visit (each reveal is recorded on the ticket). */
export const useRevealVisitContact = () =>
  useMutation({ mutationFn: (id) => api.post(`/visits/${id}/contact`).then((res) => res.data.contact) })

