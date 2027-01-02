import mongoose from 'mongoose';
import { toJSONOptions } from '#utils/mongoose.js';

export const AUDIT_ACTIONS = Object.freeze({
  USER_CREATE: 'user.create',
  USER_UPDATE: 'user.update',
  USER_PASSWORD_RESET: 'user.password_reset',
  USER_WELCOME_EMAIL: 'user.welcome_email',
  SECURITY_SETTINGS_UPDATE: 'security.settings_update',

  ROLE_CREATE: 'role.create',
  ROLE_UPDATE: 'role.update',
  ROLE_DELETE: 'role.delete',

  REGION_CREATE: 'region.create',
  REGION_UPDATE: 'region.update',
  TEAM_CREATE: 'team.create',
  TEAM_UPDATE: 'team.update',

  AUTH_LOGIN: 'auth.login',
  // A sign-in that didn't work (wrong password or code, unknown email, deactivated account).
  AUTH_LOGIN_FAILED: 'auth.login_failed',
  AUTH_LOGIN_CODE_SENT: 'auth.login_code_sent',
  AUTH_LOGOUT: 'auth.logout',
  // An admin signed someone out of one device or all of them (Activity logs → Sessions).
  AUTH_SESSION_REVOKE: 'auth.session_revoke',
  AUTH_PASSWORD_RESET: 'auth.password_reset',
  // "Forgot password": a reset code was emailed.
  AUTH_PASSWORD_RESET_CODE_SENT: 'auth.password_reset_code_sent',
  AUTH_PASSWORD_CHANGE: 'auth.password_change',
  AUTH_LOGOUT_ALL: 'auth.logout_all',

  // Activity logs downloaded as a spreadsheet
  AUDIT_EXPORT: 'audit.export',

  // Used by the Lead module
  LEAD_EXPORT: 'lead.export',
  LEAD_PHONE_REVEAL: 'lead.phone_reveal',
  // Called a customer from the CRM (MyOperator click to call)
  LEAD_CALL: 'lead.call',
  // Bolna AI calls: asked the AI to call a lead; switches and limits
  AI_CALL_PLACE: 'ai_call.place',
  AI_CALL_SETTINGS: 'ai_call.settings',
  LEAD_BULK_ASSIGN: 'lead.bulk_assign',
  DISTRIBUTION_UPDATE: 'lead.distribution_update',
  // Developer → Fresh start (started or undone)
  LEAD_FRESH_START: 'lead.fresh_start',
  // Two leads for the same person made one
  LEAD_MERGE: 'lead.merge',

  // WhatsApp → AI assistant → Sending: a brand's sending switch, AI activation, status reset
  WHATSAPP_SENDING_UPDATE: 'whatsapp.sending_update',
  // WhatsApp → Templates: drafts, sending to Meta for review, edits, deletes, blank mapping,
  // header files (never a token or Meta's raw answer)
  WHATSAPP_TEMPLATE_DRAFT: 'whatsapp.template_draft',
  WHATSAPP_TEMPLATE_SUBMIT: 'whatsapp.template_submit',
  WHATSAPP_TEMPLATE_EDIT: 'whatsapp.template_edit',
  WHATSAPP_TEMPLATE_DELETE: 'whatsapp.template_delete',
  WHATSAPP_TEMPLATE_MAPPING: 'whatsapp.template_mapping',
  WHATSAPP_TEMPLATE_MEDIA: 'whatsapp.template_media',

  // WhatsApp → Audience & Segments (modules/audience)
  AUDIENCE_SEGMENT_CREATE: 'audience.segment_create',
  AUDIENCE_SEGMENT_UPDATE: 'audience.segment_update',
  AUDIENCE_SEGMENT_ARCHIVE: 'audience.segment_archive',
  AUDIENCE_MEMBERS_UPDATE: 'audience.members_update',
  AUDIENCE_TAG_UPDATE: 'audience.tag_update',
  AUDIENCE_CONTACT_TAGS: 'audience.contact_tags',
  AUDIENCE_IMPORT: 'audience.import',
  AUDIENCE_EXPORT: 'audience.export',
  AUDIENCE_CONSENT_UPDATE: 'audience.consent_update',
  AUDIENCE_SUPPRESSION_UPDATE: 'audience.suppression_update',
  AUDIENCE_CONTACT_REVEAL: 'audience.contact_reveal',
  AUDIENCE_SNAPSHOT_CREATE: 'audience.snapshot_create',
  // WhatsApp consent collection (wording, settings, requests sent, consent imports and approvals)
  AUDIENCE_CONSENT_WORDING: 'audience.consent_wording',
  AUDIENCE_CONSENT_SETTINGS: 'audience.consent_settings',
  AUDIENCE_CONSENT_PROMPT: 'audience.consent_prompt',
  AUDIENCE_CONSENT_IMPORT: 'audience.consent_import',
  // WhatsApp → Campaigns: drafts, approvals, launches, pause/resume/cancel, exports, settings
  WHATSAPP_CAMPAIGN_CREATE: 'whatsapp.campaign_create',
  WHATSAPP_CAMPAIGN_UPDATE: 'whatsapp.campaign_update',
  WHATSAPP_CAMPAIGN_APPROVAL: 'whatsapp.campaign_approval',
  WHATSAPP_CAMPAIGN_LAUNCH: 'whatsapp.campaign_launch',
  WHATSAPP_CAMPAIGN_CONTROL: 'whatsapp.campaign_control',
  WHATSAPP_CAMPAIGN_EXPORT: 'whatsapp.campaign_export',
  WHATSAPP_CAMPAIGN_SETTINGS: 'whatsapp.campaign_settings',
  // WhatsApp → Automations: changes, approvals, switching on/off, settings, previews and dry runs
  WHATSAPP_AUTOMATION_CREATE: 'whatsapp.automation_create',
  WHATSAPP_AUTOMATION_UPDATE: 'whatsapp.automation_update',
  WHATSAPP_AUTOMATION_APPROVAL: 'whatsapp.automation_approval',
  WHATSAPP_AUTOMATION_ACTIVATE: 'whatsapp.automation_activate',
  WHATSAPP_AUTOMATION_CONTROL: 'whatsapp.automation_control',
  WHATSAPP_AUTOMATION_SETTINGS: 'whatsapp.automation_settings',
  WHATSAPP_AUTOMATION_RUN: 'whatsapp.automation_run',
  // WhatsApp → Settings → Import chat history: uploads, imports, rollbacks, decisions, chats opened
  WHATSAPP_HISTORY_IMPORT: 'whatsapp.history_import',
  WHATSAPP_HISTORY_VIEW: 'whatsapp.history_view',

  // Account management
  CUSTOMER_CONTACT_REVEAL: 'customer.contact_reveal',
  CUSTOMER_UPDATE: 'customer.update',
  CUSTOMER_IMPORT: 'customer.import',
  WARRANTY_VOID: 'warranty.void',
  WARRANTY_CANCEL: 'warranty.cancel',
  SERVICE_SETTINGS_UPDATE: 'service.settings_update',

  // Staff messages (never the text of a message)
  CHAT_GROUP_CREATE: 'chat.group_create',
  CHAT_MESSAGE_REMOVED: 'chat.message_removed',

  // Integrations
  META_PAGE_CONNECT: 'integration.meta_page_connect',
  META_PAGE_DISCONNECT: 'integration.meta_page_disconnect',
  META_PAGE_IMPORT: 'integration.meta_page_import',
});

/**
 * Append-only record of security-relevant actions: who did what, to what, and when.
 * There are deliberately no update or delete endpoints for this collection.
 */
const auditLogSchema = new mongoose.Schema(
  {
    actor: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    action: { type: String, enum: Object.values(AUDIT_ACTIONS), required: true },
    targetType: { type: String },
    targetId: { type: mongoose.Schema.Types.ObjectId },
    // e.g. { role: { from: 'sales-exec', to: 'team-lead' } }. Never contains secrets.
    changes: { type: mongoose.Schema.Types.Mixed },
    ip: { type: String },
    userAgent: { type: String },
  },
  { timestamps: { createdAt: true, updatedAt: false }, toJSON: toJSONOptions() },
);

auditLogSchema.index({ createdAt: -1 });
auditLogSchema.index({ actor: 1, createdAt: -1 });
auditLogSchema.index({ targetId: 1, createdAt: -1 });
auditLogSchema.index({ action: 1, createdAt: -1 });
auditLogSchema.index({ ip: 1, createdAt: -1 });

export const AuditLog = mongoose.model('AuditLog', auditLogSchema);
