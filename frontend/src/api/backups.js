import { useQuery } from '@tanstack/react-query'
import { api } from '../lib/api'
import { queryKeys } from './keys'

/** Developer → Backups: health, what is kept and the last runs. No bucket name, keys or paths. */
export function useBackups() {
  return useQuery({
    queryKey: queryKeys.backups,
    queryFn: ({ signal }) => api.get('/backups', { signal }).then((res) => res.data),
    // Every minute, and faster while one is running.
    refetchInterval: (query) => (query.state.data?.runs?.some((run) => run.status === 'running') ? 5_000 : 60_000),
  })
}
