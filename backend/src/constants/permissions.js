/**
 * Every permission the app understands.
 *
 * Code only ever checks permissions (`requirePermission(PERMISSIONS.LEAD_ASSIGN)`), never role
 * names. Roles are just named bundles of these, stored in the database and editable by admins.
 *
 * Adding a permission: add it here and to PERMISSION_GROUPS. Super Admin receives it
 * automatically on the next server start; other roles get it when an admin grants it.
 */
export const PERMISSIONS = Object.freeze({
  // Leads (always limited by the role's scope)
  LEAD_VIEW: 'lead.view',
  LEAD_CREATE: 'lead.create',
  LEAD_UPDATE: 'lead.update',
  LEAD_ASSIGN: 'lead.assign',
  LEAD_TRANSFER: 'lead.transfer',
  LEAD_DISTRIBUTION_MANAGE: 'lead.distribution.manage',
  LEAD_DELETE: 'lead.delete',
  LEAD_EXPORT: 'lead.export',
  LEAD_PHONE_VIEW: 'lead.phone.view',
  LEAD_PHONE_REVEAL: 'lead.phone.reveal',

  // IVR desk: phone-call leads, worked apart from the Leads tab
  IVR_DESK_MANAGE: 'ivr.desk.manage',

  // Field visits to dealers and distributors (limited by scope)
  VISIT_FIELD: 'visit.field',
  VISIT_VIEW: 'visit.view',
  VISIT_MANAGE: 'visit.manage',

  // Reports and dashboards (limited by scope)
  REPORT_VIEW: 'report.view',

  // Lead configuration
  LEAD_CONFIG_MANAGE: 'lead_config.manage',

  // People and access
  USER_VIEW: 'user.view',
  USER_MANAGE: 'user.manage',
  ROLE_MANAGE: 'role.manage',
  ORG_MANAGE: 'org.manage',
  AUDIT_VIEW: 'audit.view',

  // System
  INTEGRATION_MANAGE: 'integration.manage',
  SETTINGS_MANAGE: 'settings.manage',
});

export const ALL_PERMISSIONS = Object.freeze(Object.values(PERMISSIONS));

/**
 * Permissions that come from what a person is, not from their role, so they are never stored on
 * a role. Added to req.user.permissions by authenticate() (and to the login payload).
 *
 *   IVR_DESK_WORK  the person is a member of the IVR desk team: they work IVR leads
 */
export const COMPUTED_PERMISSIONS = Object.freeze({ IVR_DESK_WORK: 'ivr.desk.work' });

/** Human-readable catalog for the role editor (GET /roles/permissions). */
export const PERMISSION_GROUPS = Object.freeze([
  {
    group: 'Leads',
    permissions: [
      { key: PERMISSIONS.LEAD_VIEW, description: 'View leads within their scope' },
      { key: PERMISSIONS.LEAD_CREATE, description: 'Add leads manually' },
      { key: PERMISSIONS.LEAD_UPDATE, description: 'Update status, add notes and follow-ups' },
      { key: PERMISSIONS.LEAD_ASSIGN, description: 'Assign and reassign leads within their scope' },
      {
        key: PERMISSIONS.LEAD_TRANSFER,
        description: 'Ask a teammate to take over one of their leads (the teammate must accept)',
      },
      {
        key: PERMISSIONS.LEAD_DISTRIBUTION_MANAGE,
        description: 'Run automatic lead distribution: switch it on or off, rules, team rotation, live view',
      },
      { key: PERMISSIONS.LEAD_DELETE, description: 'Delete leads' },
      { key: PERMISSIONS.LEAD_EXPORT, description: 'Export leads (every export is logged)' },
      { key: PERMISSIONS.LEAD_PHONE_VIEW, description: 'See full phone numbers' },
      {
        key: PERMISSIONS.LEAD_PHONE_REVEAL,
        description: 'Reveal one phone number at a time (logged, daily limit)',
      },
    ],
  },
  {
    group: 'IVR desk',
    permissions: [
      {
        key: PERMISSIONS.IVR_DESK_MANAGE,
        description:
          'Run the IVR desk: see every IVR lead, choose who handles calls, round robin settings. ' +
          '(People in the IVR desk team work its leads without this.)',
      },
    ],
  },
  {
    group: 'Field visits',
    permissions: [
      {
        key: PERMISSIONS.VISIT_FIELD,
        description:
          'Go on field visits: My day, check in at shops with a photo and location, feedback, add new shops',
      },
      {
        key: PERMISSIONS.VISIT_VIEW,
        description: 'See visits, dealers, beat plans and the team map within their scope',
      },
      {
        key: PERMISSIONS.VISIT_MANAGE,
        description: 'Add and edit dealers, schedule visits and approve beat plans within their scope',
      },
    ],
  },
  {
    group: 'Reports',
    permissions: [{ key: PERMISSIONS.REPORT_VIEW, description: 'View dashboards and reports' }],
  },
  {
    group: 'Lead configuration',
    permissions: [
      {
        key: PERMISSIONS.LEAD_CONFIG_MANAGE,
        description: 'Manage lead sources, statuses and routing rules',
      },
    ],
  },
  {
    group: 'People and access',
    permissions: [
      { key: PERMISSIONS.USER_VIEW, description: 'View users within their scope' },
      { key: PERMISSIONS.USER_MANAGE, description: 'Invite, edit and deactivate users' },
      { key: PERMISSIONS.ROLE_MANAGE, description: 'Create and edit roles' },
      { key: PERMISSIONS.ORG_MANAGE, description: 'Manage regions and teams' },
      { key: PERMISSIONS.AUDIT_VIEW, description: 'View the audit log' },
    ],
  },
  {
    group: 'System',
    permissions: [
      { key: PERMISSIONS.INTEGRATION_MANAGE, description: 'Manage integrations (Meta, Google)' },
      { key: PERMISSIONS.SETTINGS_MANAGE, description: 'Manage system settings' },
    ],
  },
]);
