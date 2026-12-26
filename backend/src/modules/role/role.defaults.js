/**
 * Roles created on the very first start. After that they live in the database and admins can
 * edit them, except Super Admin, which is a locked system role that always has every permission.
 *
 * New permissions reach existing roles only through ROLE_GRANTS below: each grant runs once ever
 * (see migration.model.js), so a permission an admin later removes is never put back.
 */
import { ALL_PERMISSIONS, DEVELOPER_PERMISSIONS, PERMISSIONS as P } from '#constants/permissions.js';
import { SCOPES } from '#constants/scopes.js';

export const SUPER_ADMIN_SLUG = 'super-admin';

export const SUPER_ADMIN_ROLE = Object.freeze({
  slug: SUPER_ADMIN_SLUG,
  name: 'Super Admin',
  description:
    'Full access to everything, including settings and roles (not the developer tools: integrations, AI assistant and more).',
  scope: SCOPES.ALL,
  permissions: ALL_PERMISSIONS.filter((key) => !DEVELOPER_PERMISSIONS.includes(key)),
  isSystem: true,
});

/**
 * Developer: everything Super Admin has, plus the developer tools (AI assistant…). Built in and
 * kept in sync like Super Admin. Only a Developer can give it (you can only give permissions you
 * have).
 */
export const DEVELOPER_ROLE = Object.freeze({
  slug: 'developer',
  name: 'Developer',
  description: 'Everything Super Admin has, plus the developer tools (integrations, AI assistant and more).',
  scope: SCOPES.ALL,
  permissions: ALL_PERMISSIONS,
  isSystem: true,
});

/** Built-in roles: re-set on every start, so they always match the code. */
export const BUILT_IN_ROLES = Object.freeze([SUPER_ADMIN_ROLE, DEVELOPER_ROLE]);

/** Everything in Account management. Admin holds all of it so it can assign the roles below. */
const ACCOUNT_MANAGEMENT = Object.freeze([
  P.CUSTOMER_VIEW,
  P.CUSTOMER_MANAGE,
  P.CUSTOMER_CONTACT_VIEW,
  P.SERVICE_WORK,
  P.SERVICE_MANAGE,
  P.CLAIM_APPROVE,
  P.CLAIM_APPROVE_GOODWILL,
  P.REPORT_EXPORT,
]);

/**
 * WhatsApp → Audience & Segments. Admin gets all of it on a new database; on an existing one an
 * admin grants it in Roles (no automatic grant: a live role never gains marketing access unasked).
 */
export const AUDIENCE_PERMISSIONS = Object.freeze([
  P.AUDIENCE_VIEW,
  P.AUDIENCE_SEGMENT_CREATE,
  P.AUDIENCE_SEGMENT_EDIT,
  P.AUDIENCE_SEGMENT_ARCHIVE,
  P.AUDIENCE_IMPORT,
  P.AUDIENCE_EXPORT,
  P.AUDIENCE_TAG_MANAGE,
  P.AUDIENCE_SUPPRESSION_MANAGE,
  P.AUDIENCE_CONTACT_REVEAL,
  P.AUDIENCE_CONSENT_MANAGE,
  P.AUDIENCE_CONSENT_IMPORT,
  P.AUDIENCE_CONSENT_APPROVE,
]);

/**
 * WhatsApp → Campaigns, for Admin on a new database only. Admin checks and stops campaigns; building
 * and launching them belong to two other roles (docs/whatsapp-marketing.md → "Roles").
 */
export const ADMIN_CAMPAIGN_PERMISSIONS = Object.freeze([
  P.CAMPAIGN_VIEW,
  P.CAMPAIGN_APPROVE,
  P.CAMPAIGN_CANCEL,
]);

/** CCEs work tickets and claims as well as leads. */
const SERVICE_WORKER = Object.freeze([P.CUSTOMER_VIEW, P.SERVICE_WORK]);

export const SERVICE_MANAGER_ROLE = Object.freeze({
  slug: 'service-manager',
  name: 'Service Manager',
  description:
    'Runs customer service: assigns tickets and claims, approves claim decisions, service reports. ' +
    'Goodwill decisions still need a second approval from Admin.',
  scope: SCOPES.ALL,
  permissions: [...ACCOUNT_MANAGEMENT.filter((key) => key !== P.CLAIM_APPROVE_GOODWILL), P.REPORT_VIEW],
});

export const SALES_TEAM_LEAD_ROLE = Object.freeze({
  slug: 'sales-team-lead',
  name: 'Sales Team Lead (all teams)',
  description:
    'Leads every sales team and sells too: sees all teams’ leads team-wise and person-wise, assigns ' +
    'and transfers them, and works their own leads (Mine) like a Sales Exec.',
  scope: SCOPES.ALL,
  permissions: [
    P.LEAD_VIEW,
    P.LEAD_UPDATE,
    P.LEAD_ASSIGN,
    P.LEAD_TRANSFER,
    P.LEAD_PHONE_REVEAL,
    P.REPORT_VIEW,
    P.USER_VIEW,
  ],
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
      P.LEAD_OLD_VIEW,
      P.REPORT_VIEW,
      P.LEAD_CONFIG_MANAGE,
      P.USER_VIEW,
      P.USER_MANAGE,
      P.ORG_MANAGE,
      P.AUDIT_VIEW,
      P.VISIT_FIELD,
      P.VISIT_VIEW,
      P.VISIT_MANAGE,
      // WhatsApp → Templates (and later broadcasts and automated messages); writing templates.
      P.WHATSAPP_MANAGE,
      P.WHATSAPP_TEMPLATES,
      ...ACCOUNT_MANAGEMENT,
      ...AUDIENCE_PERMISSIONS,
      ...ADMIN_CAMPAIGN_PERMISSIONS,
    ],
  },
  SERVICE_MANAGER_ROLE,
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
    description:
      'Calls leads assigned to them, updates status, adds notes and follow-ups, and sees their own sales.',
    scope: SCOPES.OWN,
    // No adding leads by hand, and no Tickets / Customers / Warranties (2026-12-21): their
    // customers are under My customers (the leads they sold).
    permissions: [P.LEAD_VIEW, P.LEAD_UPDATE, P.LEAD_TRANSFER, P.LEAD_PHONE_REVEAL],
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
    // Audience view: segments and counts for campaigns, phones masked (new databases only).
    permissions: [P.LEAD_VIEW, P.REPORT_VIEW, P.AUDIENCE_VIEW],
  },
  {
    slug: 'management',
    name: 'Management',
    description: 'Dashboards across the business. Read-only.',
    scope: SCOPES.ALL,
    permissions: [P.REPORT_VIEW],
  },
]);

/**
 * One-time changes to roles that already exist. Each runs once ever, keyed by `key`:
 *   add     permissions added to existing roles, by slug (a missing role is skipped)
 *   remove  permissions taken away from existing roles, by slug
 *   create  roles created if no role has that slug or name yet
 * Never edit a grant that has shipped; add a new one with a new key.
 */
export const ROLE_GRANTS = Object.freeze([
  {
    key: 'grant-2026-12-account-management',
    add: { admin: ACCOUNT_MANAGEMENT, 'sales-exec': SERVICE_WORKER },
    create: [SERVICE_MANAGER_ROLE],
  },
  {
    // Admin keeps seeing leads from before the fresh start (Super Admin and Developer get every permission).
    key: 'grant-2026-12-old-leads',
    add: { admin: [P.LEAD_OLD_VIEW] },
  },
  {
    // Sales Executives: no "Add lead", and no Tickets / Customers / Warranties (their sold leads
    // show under My customers instead).
    key: 'grant-2026-12-sales-exec-focus',
    remove: { 'sales-exec': [P.LEAD_CREATE, P.CUSTOMER_VIEW, P.SERVICE_WORK] },
  },
  {
    // A team lead over every sales team who also sells: sees all teams' leads (team-wise and
    // person-wise under Leads), assigns and transfers them, and keeps her own leads (My leads tab, and
    // the lead rotation of her own team, like a Sales Exec).
    key: 'grant-2026-12-sales-team-lead',
    create: [SALES_TEAM_LEAD_ROLE],
  },
  {
    // Admin gets Users (add, edit, deactivate staff). Not roles or the Developer role: only the
    // Developer gives or takes that (canGrantRole).
    key: 'grant-2026-12-admin-users',
    add: { admin: [P.USER_VIEW, P.USER_MANAGE] },
  },
]);
