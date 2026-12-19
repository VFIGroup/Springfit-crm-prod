import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { api } from '../lib/api'
import { queryKeys } from './keys'

/**
 * The Lead dashboard for a range (today | 7d | 30d | 90d) and an optional brand key.
 * Keyed under ['leads'], so it refreshes whenever a lead changes. While a new range or brand
 * loads, the old numbers stay on screen and the charts animate to the new ones.
 */
export function useLeadDashboard(range, brand) {
  return useQuery({
    queryKey: queryKeys.leadDashboard(range, brand),
    queryFn: ({ signal }) =>
      api.get('/leads/dashboard', { query: { range, brand: brand || undefined }, signal }).then((res) => res.data),
    placeholderData: keepPreviousData,
    staleTime: 60_000,
    refetchInterval: 120_000,
  })
}
