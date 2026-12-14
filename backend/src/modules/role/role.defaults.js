/**
 * Roles created on the very first start. After that they live in the database and admins can
 * edit them, except Super Admin, which is a locked system role that always has every permission.
 */
import { ALL_PERMISSIONS, PERMISSIONS as P } from '#constants/permissions.js';
import { SCOPES } from '#constants/scopes.js';

export const SUPER_ADMIN_SLUG = 'super-admin';

export const SUPER_ADMIN_ROLE = Object.freeze({
  slug: SUPER_ADMIN_SLUG,
  name: 'Super Admin',
  description: 'Full access to everything, including integrations, settings and roles.',
  scope: SCOPES.ALL,
  permissions: ALL_PERMISSIONS,
  isSystem: true,
});

export const DEFAULT_ROLES = Object.freeze([
  {
    slug: 'admin',
    name: 'Admin / CRM Manager',
    description: 'Manages users, teams, lead sources, statuses and routing rules.',
    scope: SCOPES.ALL,
    permissions: [
      P.LEAD_VIEW,
      P.LEAD_CREATE,
      P.LEAD_UPDATE,
      P.LEAD_ASSIGN,
      P.LEAD_TRANSFER,
      P.LEAD_DELETE,
      P.LEAD_EXPORT,
      P.LEAD_PHONE_VIEW,
      // Also needed so Admin can assign the roles below (you can only grant what you hold).
      P.LEAD_PHONE_REVEAL,
      P.REPORT_VIEW,
      P.LEAD_CONFIG_MANAGE,
      P.USER_VIEW,
      P.USER_MANAGE,
      P.ORG_MANAGE,
      P.AUDIT_VIEW,
      P.VISIT_FIELD,
      P.VISIT_VIEW,
      P.VISIT_MANAGE,
    ],
  },
  {
    slug: 'sales-manager',
    name: 'Sales Manager',
    description: 'Assigns and reassigns leads and views reports for their region.',
    scope: SCOPES.REGION,
    permissions: [
      P.LEAD_VIEW,
      P.LEAD_UPDATE,
      P.LEAD_ASSIGN,
      P.LEAD_TRANSFER,
      P.LEAD_PHONE_REVEAL,
      P.REPORT_VIEW,
      P.USER_VIEW,
    ],
  },
  {
    slug: 'team-lead',
    name: 'Team Lead',
    description: 'Assigns leads within their team and monitors follow-ups.',
    scope: SCOPES.TEAM,
    permissions: [
      P.LEAD_VIEW,
      P.LEAD_CREATE,
      P.LEAD_UPDATE,
      P.LEAD_ASSIGN,
      P.LEAD_TRANSFER,
      P.LEAD_PHONE_REVEAL,
      P.REPORT_VIEW,
      P.USER_VIEW,
    ],
  },
  {
    slug: 'sales-exec',
    name: 'Sales Exec / Telecaller',
    description: 'Calls leads assigned to them, updates status, adds notes and follow-ups.',
    scope: SCOPES.OWN,
    permissions: [P.LEAD_VIEW, P.LEAD_CREATE, P.LEAD_UPDATE, P.LEAD_TRANSFER, P.LEAD_PHONE_REVEAL],
  },
  {
    slug: 'field-exec',
    name: 'Field Sales Executive',
    description: 'Visits dealers on their beat plan: check-in photo and location, feedback, new shops.',
    scope: SCOPES.OWN,
    permissions: [P.VISIT_FIELD, P.VISIT_VIEW],
  },
  {
    slug: 'marketing',
    name: 'Marketing',
    description: 'Campaign, source and lead-quality reports. Read-only, phone numbers masked.',
    scope: SCOPES.ALL,
    permissions: [P.LEAD_VIEW, P.REPORT_VIEW],
  },
  {
    slug: 'management',
    name: 'Management',
    description: 'Dashboards across the business. Read-only.',
    scope: SCOPES.ALL,
    permissions: [P.REPORT_VIEW],
  },
]);
