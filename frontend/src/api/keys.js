/**
 * Cache keys for server data. Invalidating a prefix (e.g. ['users']) refreshes every
 * query under it (lists and details).
 */
export const queryKeys = {
  users: ['users'],
  userList: (filters) => ['users', 'list', filters],
  user: (id) => ['users', 'detail', id],
  roles: ['roles'],
  permissionCatalog: ['permission-catalog'],
  regions: ['regions'],
  teams: ['teams'],
  audit: ['audit'],
  auditFor: (targetId) => ['audit', targetId],
}

/** After changing people or structure, counts and names shown elsewhere can change too. */
export function invalidatePeopleData(queryClient) {
  for (const key of [queryKeys.users, queryKeys.roles, queryKeys.regions, queryKeys.teams, queryKeys.audit]) {
    queryClient.invalidateQueries({ queryKey: key })
  }
}
