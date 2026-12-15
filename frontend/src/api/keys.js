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
  // Everything under ['leads'] is refreshed together after a lead changes.
  leads: ['leads'],
  leadList: (filters) => ['leads', 'list', filters],
  leadSummary: ['leads', 'summary'],
  leadUpdates: (filters, since) => ['leads', 'updates', filters, since],
  lead: (id) => ['leads', 'detail', id],
  leadActivity: (id) => ['leads', 'activity', id],
  leadAssignees: (search) => ['leads', 'assignees', search],
  leadTeams: ['leads', 'teams'],
  personProfile: (userId, period) => ['leads', 'people', userId, period],
  leadConfig: ['lead-config'],
  // Notifications and transfer requests (refreshed live by the notification stream).
  notifications: ['notifications'],
  notificationList: (filter) => ['notifications', 'list', filter],
  unreadCount: ['notifications', 'unread-count'],
  transfers: ['transfers'],
  transferList: (box, status) => ['transfers', box, status ?? 'all'],
  transferTargets: ['transfer-targets'],
  // Automatic lead distribution (Super Admin)
  distribution: ['distribution'],
  distributionOverview: ['distribution', 'overview'],
  distributionStatus: ['distribution', 'status'],
  distributionPreview: (startFrom) => ['distribution', 'preview', startFrom],
  distributionEvents: (filters) => ['distribution', 'events', filters],
  // The IVR desk. A lead's call history sits under ['leads'] so it refreshes with the lead.
  ivr: ['ivr'],
  ivrOverview: ['ivr', 'overview'],
  ivrSummary: ['ivr', 'summary'],
  ivrLeads: (filters) => ['ivr', 'leads', filters],
  ivrHandoverTargets: ['ivr', 'handover-targets'],
  ivrAgents: ['ivr', 'agents'],
  ivrCalls: (leadId) => ['leads', 'ivr-calls', leadId],
  // Field visits: everything under ['visits'] refreshes together after a visit, plan or dealer changes.
  visits: ['visits'],
  visitConfig: ['visits', 'config'],
  myDay: ['visits', 'my-day'],
  visitList: (filters) => ['visits', 'list', filters],
  visit: (id) => ['visits', 'detail', id],
  teamMap: (filters) => ['visits', 'team-map', filters],
  fieldPeople: ['visits', 'people'],
  dealerList: (filters) => ['visits', 'dealers', filters],
  dealer: (id) => ['visits', 'dealer', id],
  planList: (filters) => ['visits', 'plans', filters],
  planOverview: ['visits', 'plans', 'people'],
  plan: (id) => ['visits', 'plan', id],
  travelPlans: ['visits', 'travel-plans'],
  ticketVisits: ['visits', 'ticket-visits'],
  visitTicket: (id) => ['visits', 'ticket', id],
  inspectionPhoto: (visitId, fileId) => ['visits', 'inspection-photo', visitId, fileId],
  serviceFieldPeople: ['service', 'field-people'],
  // Account management: everything under ['service'] refreshes together after a change.
  service: ['service'],
  serviceConfig: ['service', 'config'],
  customerList: (filters) => ['service', 'customers', filters],
  customer: (id) => ['service', 'customer', id],
  customerTimeline: (id) => ['service', 'customer', id, 'timeline'],
  customerLeads: (id) => ['service', 'customer', id, 'leads'],
  customerImports: ['service', 'customer-imports'],
  customerOrders: (id) => ['service', 'customer', id, 'orders'],
  shopifySkus: (filters) => ['service', 'shopify-skus', filters],
  shopifyGroups: (filters) => ['service', 'shopify-groups', filters],
  shopifyNoCustomer: ['service', 'shopify-no-customer'],
  productList: (filters) => ['service', 'products', filters],
  product: (id) => ['service', 'product', id],
  warrantyList: (filters) => ['service', 'warranties', filters],
  warranty: (id) => ['service', 'warranty', id],
  serviceShops: (q) => ['service', 'shops', q],
  serviceSettings: ['service', 'settings'],
  serviceCounts: ['service', 'counts'],
  servicePeople: ['service', 'people'],
  ticketList: (filters) => ['service', 'tickets', filters],
  ticket: (id) => ['service', 'ticket', id],
  metaIntegration: ['integrations', 'meta'],
  emailIntegration: ['integrations', 'email'],
  shopifyIntegration: ['integrations', 'shopify'],
  authOptions: ['auth', 'options'],
  metaLoginSession: (id) => ['integrations', 'meta', 'login', id],
}

/** After changing people or structure, counts and names shown elsewhere can change too. */
export function invalidatePeopleData(queryClient) {
  for (const key of [queryKeys.users, queryKeys.roles, queryKeys.regions, queryKeys.teams, queryKeys.audit]) {
    queryClient.invalidateQueries({ queryKey: key })
  }
}
