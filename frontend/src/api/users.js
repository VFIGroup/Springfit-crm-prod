import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { api } from '../lib/api'
import { invalidatePeopleData, queryKeys } from './keys'

/** Paginated, filtered user list. Keeps showing the previous page while the next one loads. */
export function useUsers(filters) {
  return useQuery({
    queryKey: queryKeys.userList(filters),
    queryFn: ({ signal }) => api.get('/users', { query: filters, signal }).then((res) => res.data),
    placeholderData: keepPreviousData,
  })
}

export function useUser(id) {
  return useQuery({
    queryKey: queryKeys.user(id),
    queryFn: ({ signal }) => api.get(`/users/${id}`, { signal }).then((res) => res.data.user),
    enabled: Boolean(id),
  })
}

export function useCreateUser() {
  const queryClient = useQueryClient()
  return useMutation({
    // Resolves to { user, welcomeEmail: 'sent' | 'off' | 'failed' | 'not_asked' }.
    mutationFn: (body) => api.post('/users', body).then((res) => res.data),
    onSuccess: () => invalidatePeopleData(queryClient),
  })
}

export function useUpdateUser() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: ({ id, ...changes }) => api.patch(`/users/${id}`, changes).then((res) => res.data.user),
    onSuccess: () => invalidatePeopleData(queryClient),
  })
}

export function useResetUserPassword() {
  const queryClient = useQueryClient()
  return useMutation({
    // adminPassword: the admin's own password, re-checked by the server before anything changes.
    mutationFn: ({ id, adminPassword, password }) =>
      api.post(`/users/${id}/reset-password`, { adminPassword, password }),
    onSuccess: () => invalidatePeopleData(queryClient),
  })
}

/** Emails a person a fresh "set your password" link (any earlier link stops working). */
export function useSendWelcomeEmail() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (id) => api.post(`/users/${id}/welcome-email`),
    onSuccess: () => invalidatePeopleData(queryClient),
  })
}

/** Whether account emails go out (AWS SES is set up). Public, cached for a while. */
export function useEmailEnabled() {
  const query = useQuery({
    queryKey: queryKeys.authOptions,
    queryFn: ({ signal }) => api.get('/auth/options', { signal }).then((res) => res.data),
    staleTime: 5 * 60 * 1000,
  })
  return query.data?.passwordResetByEmail === true
}

// ---- Profile photos ------------------------------------------------------------------------------

/**
 * Links to everyone's profile photo ({ [userId]: url }). The links last about 20 minutes, so they
 * are fetched again every 5; a photo that changes refreshes everyone at once (photos_changed).
 */
export function useUserPhotos({ enabled = true } = {}) {
  return useQuery({
    queryKey: queryKeys.userPhotos,
    queryFn: ({ signal }) => api.get('/users/photos', { signal }).then((res) => res.data.photos),
    staleTime: 4 * 60_000,
    refetchInterval: 5 * 60_000,
    enabled,
  })
}

/** Saves your own photo (a Blob already cropped and shrunk in the browser). */
export function useSetMyPhoto() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (blob) => api.post('/users/me/photo', blob).then((res) => res.data),
    onSettled: () => queryClient.invalidateQueries({ queryKey: queryKeys.userPhotos }),
  })
}

export function useRemoveMyPhoto() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: () => api.delete('/users/me/photo').then((res) => res.data),
    onSettled: () => queryClient.invalidateQueries({ queryKey: queryKeys.userPhotos }),
  })
}

/** Removes someone else's photo (people who manage users). */
export function useRemoveUserPhoto() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (id) => api.delete(`/users/${id}/photo`).then((res) => res.data),
    onSettled: () => queryClient.invalidateQueries({ queryKey: queryKeys.userPhotos }),
  })
}
