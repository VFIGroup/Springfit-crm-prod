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
