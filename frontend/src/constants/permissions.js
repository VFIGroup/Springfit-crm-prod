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
  WHATSAPP_MANAGE: 'whatsapp.manage',
  // WhatsApp templates: write, submit to Meta, edit, delete, map blanks, header files, analytics
  WHATSAPP_TEMPLATES: 'whatsapp.templates',
  // WhatsApp → Settings → Import chat history: Super Admin and Developer, can't be given to other roles
  WHATSAPP_HISTORY_IMPORT: 'whatsapp.history.import',
  // WhatsApp → Audience & Segments
  AUDIENCE_VIEW: 'audience.view',
  AUDIENCE_SEGMENT_CREATE: 'audience.segment.create',
  AUDIENCE_SEGMENT_EDIT: 'audience.segment.edit',
  AUDIENCE_SEGMENT_ARCHIVE: 'audience.segment.archive',
  AUDIENCE_IMPORT: 'audience.import',
  AUDIENCE_EXPORT: 'audience.export',
  AUDIENCE_TAG_MANAGE: 'audience.tag.manage',
  AUDIENCE_SUPPRESSION_MANAGE: 'audience.suppression.manage',
  AUDIENCE_CONTACT_REVEAL: 'audience.contact.reveal',
  AUDIENCE_CONSENT_MANAGE: 'audience.consent.manage',
  AUDIENCE_CONSENT_IMPORT: 'audience.consent.import',
  AUDIENCE_CONSENT_APPROVE: 'audience.consent.approve',
  // WhatsApp → Campaigns: see / build / approve / launch (and pause, resume) / cancel
  CAMPAIGN_VIEW: 'campaign.view',
  CAMPAIGN_CREATE: 'campaign.create',
  CAMPAIGN_APPROVE: 'campaign.approve',
  CAMPAIGN_LAUNCH: 'campaign.launch',
  CAMPAIGN_CANCEL: 'campaign.cancel',
  // WhatsApp → Automations: see / build / approve / switch on / pause, resume, archive and settings
  AUTOMATION_VIEW: 'automation.view',
  AUTOMATION_CREATE: 'automation.create',
  AUTOMATION_APPROVE: 'automation.approve',
  AUTOMATION_ACTIVATE: 'automation.activate',
  AUTOMATION_MANAGE: 'automation.manage',
  AI_MANAGE: 'ai.manage',
  // AI calls (Bolna): Super Admin and Developer, can't be given to other roles
  AI_CALL_MANAGE: 'ai_call.manage',
  LEAD_FRESH_START: 'lead.fresh_start',
  LEAD_OLD_VIEW: 'lead.old.view',
  FEEDBACK_MANAGE: 'feedback.manage',
  WELCOME_SEND: 'welcome.send',
  IVR_DESK_WORK: 'ivr.desk.work',
  LEAD_EXPORT: 'lead.export',
  LEAD_PHONE_VIEW: 'lead.phone.view',
  LEAD_PHONE_REVEAL: 'lead.phone.reveal',
  // Field visits: go on visits / see them / manage dealers, plans and approvals
  VISIT_FIELD: 'visit.field',
  VISIT_VIEW: 'visit.view',
  VISIT_MANAGE: 'visit.manage',
  // Account management: customers, warranties, tickets, claims and their approvals
  CUSTOMER_VIEW: 'customer.view',
  CUSTOMER_MANAGE: 'customer.manage',
  CUSTOMER_CONTACT_VIEW: 'customer.contact.view',
  SERVICE_WORK: 'service.work',
  SERVICE_MANAGE: 'service.manage',
  CLAIM_APPROVE: 'claim.approve',
  CLAIM_APPROVE_GOODWILL: 'claim.approve.goodwill',
  REPORT_VIEW: 'report.view',
  REPORT_EXPORT: 'report.export',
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
