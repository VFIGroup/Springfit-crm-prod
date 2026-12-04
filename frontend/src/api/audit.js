import { useQuery } from '@tanstack/react-query'
import { api } from '../lib/api'
import { queryKeys } from './keys'

/** Latest audit entries about one record (e.g. a user). Needs the audit.view permission. */
export function useAuditTrail(targetId, { enabled = true, limit = 8 } = {}) {
  return useQuery({
    queryKey: queryKeys.auditFor(targetId),
    queryFn: ({ signal }) =>
      api.get('/audit-logs', { query: { targetId, limit }, signal }).then((res) => res.data.logs),
    enabled: enabled && Boolean(targetId),
  })
}
