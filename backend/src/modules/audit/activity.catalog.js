/**
 * Everything the Activity logs page can show, from four records:
 *   audit   the audit log (sign-ins, account and role changes, exports, contact reveals, settings)
 *   lead    lead timelines (calls, notes, status changes, assignments, transfers)
 *   service the customer service timeline (customers, warranties, tickets, inspection visits)
 *   visit   field visits (check-in and check-out at a shop or a customer's home)
 *
 * Each kind of entry has one action key ('auth.login', 'lead.call_logged', 'service.ticket_note',
 * 'visit.check_in'), a plain label and a category for the filters.
 */
import { LEAD_ACTIVITY_TYPES } from '#modules/lead/lead-activity.model.js';
import { SERVICE_EVENT_TYPES } from '#modules/service/service-event.model.js';
import { AUDIT_ACTIONS } from './audit-log.model.js';

export const ACTIVITY_SOURCES = Object.freeze(['audit', 'lead', 'service', 'visit']);

export const ACTIVITY_CATEGORIES = Object.freeze([
  { key: 'sign_in', label: 'Sign-ins and passwords' },
  { key: 'access', label: 'Users, roles and teams' },
  { key: 'data', label: 'Data access and exports' },
  { key: 'leads', label: 'Leads' },
  { key: 'service', label: 'Customer service' },
  { key: 'visits', label: 'Field visits' },
  { key: 'settings', label: 'Integrations and settings' },
]);
export const ACTIVITY_CATEGORY_KEYS = Object.freeze(ACTIVITY_CATEGORIES.map((category) => category.key));

// tone: how the page marks the entry ('rose' for things worth a second look).
const AUDIT_ENTRIES = {
  [AUDIT_ACTIONS.AUTH_LOGIN]: ['Signed in', 'sign_in', 'mint'],
  [AUDIT_ACTIONS.AUTH_LOGIN_FAILED]: ['Sign-in failed', 'sign_in', 'rose'],
  [AUDIT_ACTIONS.AUTH_LOGIN_CODE_SENT]: ['Sign-in code emailed', 'sign_in'],
  [AUDIT_ACTIONS.AUTH_LOGOUT]: ['Signed out', 'sign_in'],
  [AUDIT_ACTIONS.AUTH_LOGOUT_ALL]: ['Signed out of all devices', 'sign_in'],
  [AUDIT_ACTIONS.AUTH_SESSION_REVOKE]: ['Signed out by an admin', 'sign_in', 'sun'],
  [AUDIT_ACTIONS.AUTH_PASSWORD_CHANGE]: ['Changed password', 'sign_in'],
  [AUDIT_ACTIONS.AUTH_PASSWORD_RESET]: ['Reset password by email', 'sign_in', 'sun'],
  [AUDIT_ACTIONS.AUTH_PASSWORD_RESET_CODE_SENT]: ['Password reset code emailed', 'sign_in'],

  [AUDIT_ACTIONS.USER_CREATE]: ['Created a user', 'access'],
  [AUDIT_ACTIONS.USER_UPDATE]: ['Changed a user', 'access'],
  [AUDIT_ACTIONS.USER_PASSWORD_RESET]: ['Gave a temporary password', 'access', 'sun'],
  [AUDIT_ACTIONS.USER_WELCOME_EMAIL]: ['Sent a welcome email', 'access'],
  [AUDIT_ACTIONS.ROLE_CREATE]: ['Created a role', 'access'],
  [AUDIT_ACTIONS.ROLE_UPDATE]: ['Changed a role', 'access', 'sun'],
  [AUDIT_ACTIONS.ROLE_DELETE]: ['Deleted a role', 'access', 'rose'],
  [AUDIT_ACTIONS.REGION_CREATE]: ['Created a region', 'access'],
  [AUDIT_ACTIONS.REGION_UPDATE]: ['Changed a region', 'access'],
  [AUDIT_ACTIONS.TEAM_CREATE]: ['Created a team', 'access'],
  [AUDIT_ACTIONS.TEAM_UPDATE]: ['Changed a team', 'access'],
  [AUDIT_ACTIONS.CHAT_GROUP_CREATE]: ['Created a message group', 'access'],
  [AUDIT_ACTIONS.CHAT_MESSAGE_REMOVED]: ['Removed someone’s message from a group', 'access', 'sun'],

  [AUDIT_ACTIONS.LEAD_EXPORT]: ['Exported leads', 'data', 'sun'],
  [AUDIT_ACTIONS.LEAD_PHONE_REVEAL]: ['Revealed a lead’s phone', 'data'],
  [AUDIT_ACTIONS.LEAD_CALL]: ['Called a customer from the CRM', 'leads'],
  [AUDIT_ACTIONS.AI_CALL_PLACE]: ['Asked the AI to call a customer', 'leads'],
  [AUDIT_ACTIONS.AI_CALL_SETTINGS]: ['Changed the AI call settings', 'settings', 'sun'],
  [AUDIT_ACTIONS.CUSTOMER_CONTACT_REVEAL]: ['Revealed a customer’s contact', 'data'],
  [AUDIT_ACTIONS.CUSTOMER_IMPORT]: ['Imported customers', 'data'],
  [AUDIT_ACTIONS.AUDIT_EXPORT]: ['Downloaded activity logs', 'data', 'sun'],

  [AUDIT_ACTIONS.LEAD_BULK_ASSIGN]: ['Assigned leads in bulk', 'leads'],
  [AUDIT_ACTIONS.DISTRIBUTION_UPDATE]: ['Changed lead distribution', 'leads'],
  [AUDIT_ACTIONS.LEAD_FRESH_START]: ['Changed the leads fresh start', 'leads', 'sun'],
  [AUDIT_ACTIONS.LEAD_MERGE]: ['Merged two leads', 'leads'],

  [AUDIT_ACTIONS.CUSTOMER_UPDATE]: ['Changed a customer', 'service'],
  [AUDIT_ACTIONS.WARRANTY_VOID]: ['Voided a warranty', 'service', 'rose'],
  [AUDIT_ACTIONS.WARRANTY_CANCEL]: ['Cancelled a warranty', 'service', 'sun'],
  [AUDIT_ACTIONS.SERVICE_SETTINGS_UPDATE]: ['Changed service settings', 'settings'],
  [AUDIT_ACTIONS.WHATSAPP_SENDING_UPDATE]: ['Changed WhatsApp sending', 'settings', 'sun'],
  [AUDIT_ACTIONS.WHATSAPP_TEMPLATE_DRAFT]: ['Worked on a WhatsApp template draft', 'settings'],
  [AUDIT_ACTIONS.WHATSAPP_TEMPLATE_SUBMIT]: [
    'Sent a WhatsApp template to Meta for review',
    'settings',
    'sun',
  ],
  [AUDIT_ACTIONS.WHATSAPP_TEMPLATE_EDIT]: ['Changed a WhatsApp template at Meta', 'settings', 'sun'],
  [AUDIT_ACTIONS.WHATSAPP_TEMPLATE_DELETE]: ['Deleted a WhatsApp template at Meta', 'settings', 'rose'],
  [AUDIT_ACTIONS.WHATSAPP_TEMPLATE_MAPPING]: ['Changed how a WhatsApp template is filled in', 'settings'],
  [AUDIT_ACTIONS.WHATSAPP_TEMPLATE_MEDIA]: ['Changed WhatsApp template header files', 'settings'],
  [AUDIT_ACTIONS.WHATSAPP_AUTOMATION_CREATE]: ['Created or copied a WhatsApp automation', 'settings'],
  [AUDIT_ACTIONS.WHATSAPP_AUTOMATION_UPDATE]: ['Changed a WhatsApp automation', 'settings'],
  [AUDIT_ACTIONS.WHATSAPP_AUTOMATION_APPROVAL]: [
    'Sent, approved or rejected a WhatsApp automation',
    'settings',
    'sun',
  ],
  [AUDIT_ACTIONS.WHATSAPP_AUTOMATION_ACTIVATE]: ['Switched a WhatsApp automation on', 'settings', 'sun'],
  [AUDIT_ACTIONS.WHATSAPP_AUTOMATION_CONTROL]: [
    'Paused, resumed or archived a WhatsApp automation',
    'settings',
    'sun',
  ],
  [AUDIT_ACTIONS.WHATSAPP_AUTOMATION_SETTINGS]: [
    'Changed WhatsApp automation switches or limits',
    'settings',
    'sun',
  ],
  [AUDIT_ACTIONS.WHATSAPP_AUTOMATION_RUN]: ['Previewed or stopped a WhatsApp automation journey', 'settings'],
  [AUDIT_ACTIONS.WHATSAPP_HISTORY_IMPORT]: ['Imported or rolled back WhatsApp chat history', 'data', 'sun'],
  [AUDIT_ACTIONS.WHATSAPP_HISTORY_VIEW]: ['Opened an imported WhatsApp chat', 'data'],

  [AUDIT_ACTIONS.AUDIENCE_SEGMENT_CREATE]: ['Created an audience segment', 'data'],
  [AUDIT_ACTIONS.AUDIENCE_SEGMENT_UPDATE]: ['Changed an audience segment', 'data'],
  [AUDIT_ACTIONS.AUDIENCE_SEGMENT_ARCHIVE]: ['Archived or restored a segment', 'data'],
  [AUDIT_ACTIONS.AUDIENCE_MEMBERS_UPDATE]: ['Changed who is in a static segment', 'data'],
  [AUDIT_ACTIONS.AUDIENCE_TAG_UPDATE]: ['Changed an audience tag', 'data'],
  [AUDIT_ACTIONS.AUDIENCE_CONTACT_TAGS]: ['Tagged audience contacts', 'data'],
  [AUDIT_ACTIONS.AUDIENCE_IMPORT]: ['Imported audience contacts', 'data', 'sun'],
  [AUDIT_ACTIONS.AUDIENCE_EXPORT]: ['Exported audience contacts', 'data', 'sun'],
  [AUDIT_ACTIONS.AUDIENCE_CONSENT_UPDATE]: ['Changed WhatsApp consent', 'data', 'sun'],
  [AUDIT_ACTIONS.AUDIENCE_SUPPRESSION_UPDATE]: ['Changed the do-not-contact list', 'data', 'sun'],
  [AUDIT_ACTIONS.AUDIENCE_CONTACT_REVEAL]: ['Revealed an audience contact’s phone', 'data'],
  [AUDIT_ACTIONS.AUDIENCE_SNAPSHOT_CREATE]: ['Fixed a campaign audience', 'data'],
  [AUDIT_ACTIONS.AUDIENCE_CONSENT_WORDING]: ['Changed WhatsApp consent wording', 'data', 'sun'],
  [AUDIT_ACTIONS.AUDIENCE_CONSENT_SETTINGS]: ['Changed WhatsApp consent settings', 'data', 'sun'],
  [AUDIT_ACTIONS.AUDIENCE_CONSENT_PROMPT]: ['Asked for WhatsApp consent', 'data'],
  [AUDIT_ACTIONS.AUDIENCE_CONSENT_IMPORT]: ['Imported or approved WhatsApp consent', 'data', 'sun'],

  [AUDIT_ACTIONS.SECURITY_SETTINGS_UPDATE]: ['Changed sign-in security', 'settings', 'sun'],
  [AUDIT_ACTIONS.META_PAGE_CONNECT]: ['Connected a Facebook page', 'settings'],
  [AUDIT_ACTIONS.META_PAGE_DISCONNECT]: ['Disconnected a Facebook page', 'settings', 'sun'],
  [AUDIT_ACTIONS.META_PAGE_IMPORT]: ['Imported Facebook leads', 'settings'],
};

const LEAD_LABELS = {
  [LEAD_ACTIVITY_TYPES.RECEIVED]: 'Lead received',
  [LEAD_ACTIVITY_TYPES.RE_ENQUIRED]: 'Lead enquired again',
  [LEAD_ACTIVITY_TYPES.ASSIGNED]: 'Assigned a lead',
  [LEAD_ACTIVITY_TYPES.NOTE]: 'Added a lead note',
  [LEAD_ACTIVITY_TYPES.CALL_LOGGED]: 'Logged a call',
  [LEAD_ACTIVITY_TYPES.STATUS_CHANGED]: 'Changed a lead’s status',
  [LEAD_ACTIVITY_TYPES.TRANSFER_REQUESTED]: 'Asked to transfer a lead',
  [LEAD_ACTIVITY_TYPES.TRANSFERRED]: 'Lead transferred',
  [LEAD_ACTIVITY_TYPES.TRANSFER_DECLINED]: 'Declined a lead transfer',
  [LEAD_ACTIVITY_TYPES.TRANSFER_CANCELLED]: 'Cancelled a lead transfer',
  [LEAD_ACTIVITY_TYPES.TRANSFER_EXPIRED]: 'Lead transfer expired',
  [LEAD_ACTIVITY_TYPES.HANDED_OVER]: 'Handed a lead to sales',
};

const SERVICE_LABELS = {
  customer_created: 'Added a customer',
  customer_updated: 'Changed a customer',
  customer_imported: 'Customer imported',
  lead_sale: 'Recorded a sale for a customer',
  contact_revealed: 'Revealed a customer’s contact',
  email_preference: 'Customer email preference changed',
  warranty_registered: 'Registered a warranty',
  warranty_updated: 'Changed a warranty',
  warranty_voided: 'Voided a warranty',
  warranty_cancelled: 'Cancelled a warranty',
  warranty_replaced: 'Replaced a warranty',
  ticket_created: 'Raised a ticket',
  ticket_assigned: 'Assigned a ticket',
  ticket_taken: 'Took a ticket',
  ticket_updated: 'Changed a ticket',
  ticket_note: 'Added a ticket note',
  ticket_call: 'Logged a ticket call',
  ticket_status: 'Moved a ticket to another stage',
  ticket_escalated: 'Ticket escalated',
  ticket_closed: 'Closed a ticket',
  ticket_reopened: 'Reopened a ticket',
  ticket_attachment: 'Added a file to a ticket',
  visit_scheduled: 'Sent a ticket for a visit',
  visit_changed: 'Changed an inspection visit',
  visit_cancelled: 'Cancelled an inspection visit',
  visit_checked_in: 'Arrived for an inspection',
  visit_reported: 'Sent an inspection report',
  visit_missed: 'Inspection visit missed',
  email_sent: 'Emailed a customer',
  order_received: 'Shopify order received',
  order_updated: 'Shopify order updated',
};

const humanize = (key) => {
  const text = String(key).replace(/_/g, ' ');
  return text.charAt(0).toUpperCase() + text.slice(1);
};

/** action key → { action, source, type, label, category, tone } */
export const ACTIVITY_CATALOG = Object.freeze(
  Object.fromEntries(
    [
      ...Object.values(AUDIT_ACTIONS).map((type) => {
        const [label, category, tone] = AUDIT_ENTRIES[type] ?? [humanize(type), 'settings'];
        return { action: type, source: 'audit', type, label, category, tone: tone ?? 'neutral' };
      }),
      ...Object.values(LEAD_ACTIVITY_TYPES).map((type) => ({
        action: `lead.${type}`,
        source: 'lead',
        type,
        label: LEAD_LABELS[type] ?? humanize(type),
        category: 'leads',
        tone: 'neutral',
      })),
      ...SERVICE_EVENT_TYPES.map((type) => ({
        action: `service.${type}`,
        source: 'service',
        type,
        label: SERVICE_LABELS[type] ?? humanize(type),
        category: type.startsWith('visit_') ? 'visits' : 'service',
        tone: type === 'contact_revealed' ? 'sun' : 'neutral',
      })),
      {
        action: 'visit.check_in',
        source: 'visit',
        type: 'check_in',
        label: 'Checked in',
        category: 'visits',
      },
      {
        action: 'visit.check_out',
        source: 'visit',
        type: 'check_out',
        label: 'Checked out',
        category: 'visits',
      },
    ].map((entry) => [entry.action, { tone: 'neutral', ...entry }]),
  ),
);
export const ACTIVITY_ACTION_KEYS = Object.freeze(Object.keys(ACTIVITY_CATALOG));

/** The audit actions in a category, e.g. data → exports and contact reveals. */
export const auditActionsIn = (category) =>
  Object.values(ACTIVITY_CATALOG)
    .filter((entry) => entry.source === 'audit' && entry.category === category)
    .map((entry) => entry.type);

/** The catalog entry for an action key, or a plain fallback. */
export const activityEntry = (action) =>
  ACTIVITY_CATALOG[action] ?? { action, label: humanize(action), category: 'settings', tone: 'neutral' };

/** Catalog for the page's filters: categories with their actions. */
export function activityCatalogForClient() {
  return ACTIVITY_CATEGORIES.map((category) => ({
    ...category,
    actions: Object.values(ACTIVITY_CATALOG)
      .filter((entry) => entry.category === category.key)
      .map(({ action, label }) => ({ key: action, label })),
  }));
}

export { humanize };
