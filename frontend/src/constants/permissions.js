/** Permission keys used by the UI. They mirror backend/src/constants/permissions.js. */
export const P = Object.freeze({
  LEAD_VIEW: 'lead.view',
  LEAD_CREATE: 'lead.create',
  LEAD_UPDATE: 'lead.update',
  LEAD_ASSIGN: 'lead.assign',
  LEAD_TRANSFER: 'lead.transfer',
  LEAD_DISTRIBUTION_MANAGE: 'lead.distribution.manage',
  // The IVR desk: runs it (Super Admin) / works on it (given to the desk's members automatically)
  IVR_DESK_MANAGE: 'ivr.desk.manage',
  IVR_DESK_WORK: 'ivr.desk.work',
  LEAD_EXPORT: 'lead.export',
  LEAD_PHONE_VIEW: 'lead.phone.view',
  LEAD_PHONE_REVEAL: 'lead.phone.reveal',
  // Field visits: go on visits / see them / manage dealers, plans and approvals
  VISIT_FIELD: 'visit.field',
  VISIT_VIEW: 'visit.view',
  VISIT_MANAGE: 'visit.manage',
  REPORT_VIEW: 'report.view',
  USER_VIEW: 'user.view',
  USER_MANAGE: 'user.manage',
  ROLE_MANAGE: 'role.manage',
  ORG_MANAGE: 'org.manage',
  AUDIT_VIEW: 'audit.view',
  INTEGRATION_MANAGE: 'integration.manage',
  SETTINGS_MANAGE: 'settings.manage',
})

/** Wider scopes rank higher. Used to stop people granting more than they have (same rule as the API). */
export const SCOPE_RANK = Object.freeze({ own: 0, team: 1, region: 2, all: 3 })

export const SCOPE_INFO = Object.freeze({
  own: { label: 'Own', sees: 'Only records assigned to them', tone: 'mint' },
  team: { label: 'Team', sees: "Their team's records", tone: 'peach' },
  region: { label: 'Region', sees: "Their region's records", tone: 'sky' },
  all: { label: 'All', sees: 'All records', tone: 'lavender' },
})
