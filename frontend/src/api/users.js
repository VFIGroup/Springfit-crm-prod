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
    mutationFn: (body) => api.post('/users', body).then((res) => res.data.user),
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
    mutationFn: ({ id, password }) => api.post(`/users/${id}/reset-password`, { password }),
    onSuccess: () => invalidatePeopleData(queryClient),
  })
}
