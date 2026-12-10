import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { api } from '../lib/api'
import { invalidatePeopleData, queryKeys } from './keys'

/** Regions with `teamCount` and `userCount`. */
export function useRegions() {
  return useQuery({
    queryKey: queryKeys.regions,
    queryFn: ({ signal }) => api.get('/org/regions', { signal }).then((res) => res.data.regions),
  })
}

/** All teams with their region and `userCount`. */
export function useTeams() {
  return useQuery({
    queryKey: queryKeys.teams,
    queryFn: ({ signal }) => api.get('/org/teams', { signal }).then((res) => res.data.teams),
  })
}

function useOrgMutation(mutationFn) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn,
    onSuccess: () => {
      invalidatePeopleData(queryClient)
      queryClient.invalidateQueries({ queryKey: queryKeys.distribution }) // rotations shown in the Studio
    },
  })
}

export const useCreateRegion = () => useOrgMutation((body) => api.post('/org/regions', body).then((res) => res.data.region))

export const useUpdateRegion = () =>
  useOrgMutation(({ id, ...changes }) => api.patch(`/org/regions/${id}`, changes).then((res) => res.data.region))

export const useCreateTeam = () => useOrgMutation((body) => api.post('/org/teams', body).then((res) => res.data.team))

export const useUpdateTeam = () =>
  useOrgMutation(({ id, ...changes }) => api.patch(`/org/teams/${id}`, changes).then((res) => res.data.team))

/** Pause or resume one person in their team's round-robin rotation. */
export const useUpdateTeamMember = () =>
  useOrgMutation(({ teamId, userId, ...changes }) =>
    api.patch(`/org/teams/${teamId}/members/${userId}`, changes).then((res) => res.data.member),
  )
