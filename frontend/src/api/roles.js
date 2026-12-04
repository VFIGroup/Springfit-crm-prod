import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { api } from '../lib/api'
import { invalidatePeopleData, queryKeys } from './keys'

/** All roles, each with `userCount`. */
export function useRoles({ enabled = true } = {}) {
  return useQuery({
    queryKey: queryKeys.roles,
    queryFn: ({ signal }) => api.get('/roles', { signal }).then((res) => res.data.roles),
    enabled,
  })
}

/** What each permission and scope means: { groups: [{ group, permissions: [{ key, description }] }], scopes }. */
export function usePermissionCatalog({ enabled = true } = {}) {
  return useQuery({
    queryKey: queryKeys.permissionCatalog,
    queryFn: ({ signal }) => api.get('/roles/permissions', { signal }).then((res) => res.data),
    staleTime: Infinity, // only changes with a deploy
    enabled,
  })
}

export function useCreateRole() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (body) => api.post('/roles', body).then((res) => res.data.role),
    onSuccess: () => invalidatePeopleData(queryClient),
  })
}

export function useUpdateRole() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: ({ id, ...changes }) => api.patch(`/roles/${id}`, changes).then((res) => res.data.role),
    onSuccess: () => invalidatePeopleData(queryClient),
  })
}

export function useDeleteRole() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (id) => api.delete(`/roles/${id}`),
    onSuccess: () => invalidatePeopleData(queryClient),
  })
}
