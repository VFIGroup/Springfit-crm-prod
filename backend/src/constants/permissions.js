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
  // Leads from before the fresh start (Developer → Fresh start), which everyone else no longer sees.
  LEAD_OLD_VIEW: 'lead.old.view',

  // IVR desk: phone-call leads, worked apart from the Leads tab
  IVR_DESK_MANAGE: 'ivr.desk.manage',
  // Bolna AI calls: switches per brand, limits, results, asking the AI to call a lead
  AI_CALL_MANAGE: 'ai_call.manage',

  // WhatsApp: running it (automated messages, broadcasts, templates). Chats follow lead access.
  WHATSAPP_MANAGE: 'whatsapp.manage',
  // WhatsApp templates: write, submit to Meta, edit and delete them, and map their blanks.
  WHATSAPP_TEMPLATES: 'whatsapp.templates',
  // WhatsApp → Settings → Import chat history (built-in roles only, see BUILT_IN_PERMISSIONS)
  WHATSAPP_HISTORY_IMPORT: 'whatsapp.history.import',

  // WhatsApp → Audience & Segments (contacts, segments, tags, imports, consent and suppression).
  // Contacts follow the role's scope like leads (modules/audience/audience.access.js).
  AUDIENCE_VIEW: 'audience.view',
  AUDIENCE_SEGMENT_CREATE: 'audience.segment.create',
  AUDIENCE_SEGMENT_EDIT: 'audience.segment.edit',
  AUDIENCE_SEGMENT_ARCHIVE: 'audience.segment.archive',
  AUDIENCE_IMPORT: 'audience.import',
  AUDIENCE_EXPORT: 'audience.export',
  AUDIENCE_TAG_MANAGE: 'audience.tag.manage',
  AUDIENCE_SUPPRESSION_MANAGE: 'audience.suppression.manage',
  AUDIENCE_CONTACT_REVEAL: 'audience.contact.reveal',
  // WhatsApp consent collection: wording and settings; consent imports; approving opt-in imports
  // (never by whoever uploaded the file).
  AUDIENCE_CONSENT_MANAGE: 'audience.consent.manage',
  AUDIENCE_CONSENT_IMPORT: 'audience.consent.import',
  AUDIENCE_CONSENT_APPROVE: 'audience.consent.approve',
  // WhatsApp → Campaigns (broadcasts). Each step is its own permission, so no one person has to
  // be able to build, approve and send a broadcast (see docs/whatsapp-campaigns.md).
  CAMPAIGN_VIEW: 'campaign.view',
  CAMPAIGN_CREATE: 'campaign.create',
  CAMPAIGN_APPROVE: 'campaign.approve',
  CAMPAIGN_LAUNCH: 'campaign.launch',
  CAMPAIGN_CANCEL: 'campaign.cancel',
  // WhatsApp → Automations (messages sent on a trigger: order updates, lead follow-ups…). Building,
  // approving, switching on and running them are separate (docs/whatsapp-automations.md).
  AUTOMATION_VIEW: 'automation.view',
  AUTOMATION_CREATE: 'automation.create',
  AUTOMATION_APPROVE: 'automation.approve',
  AUTOMATION_ACTIVATE: 'automation.activate',
  AUTOMATION_MANAGE: 'automation.manage',

  // Field visits to dealers (limited by scope)
  VISIT_FIELD: 'visit.field',
  VISIT_VIEW: 'visit.view',
  VISIT_MANAGE: 'visit.manage',

  // Account management: customers, warranties, tickets and claims (limited by scope)
  CUSTOMER_VIEW: 'customer.view',
  CUSTOMER_MANAGE: 'customer.manage',
  CUSTOMER_CONTACT_VIEW: 'customer.contact.view',
  SERVICE_WORK: 'service.work',
  SERVICE_MANAGE: 'service.manage',
  CLAIM_APPROVE: 'claim.approve',
  CLAIM_APPROVE_GOODWILL: 'claim.approve.goodwill',

  // Reports and dashboards (limited by scope)
  REPORT_VIEW: 'report.view',
  REPORT_EXPORT: 'report.export',

  // Lead configuration
  LEAD_CONFIG_MANAGE: 'lead_config.manage',

  // People and access
  USER_VIEW: 'user.view',
  USER_MANAGE: 'user.manage',
  ROLE_MANAGE: 'role.manage',
  ORG_MANAGE: 'org.manage',
  AUDIT_VIEW: 'audit.view',

  // Developer tools (the Developer role): building and tuning the CRM, no customer data needed
  AI_MANAGE: 'ai.manage',
  // The fresh start: from that moment, people without lead.old.view only see newer leads.
  LEAD_FRESH_START: 'lead.fresh_start',
  FEEDBACK_MANAGE: 'feedback.manage',
  WELCOME_SEND: 'welcome.send',

  // System
  INTEGRATION_MANAGE: 'integration.manage',
  SETTINGS_MANAGE: 'settings.manage',
});

export const ALL_PERMISSIONS = Object.freeze(Object.values(PERMISSIONS));

/**
 * Developer tools: only the built-in Developer role has these (not even Super Admin), so these
 * pages stay with the people who build the CRM.
 */
export const DEVELOPER_PERMISSIONS = Object.freeze([
  PERMISSIONS.AI_MANAGE,
  // Developer → Integrations: email, online stores, Facebook pages.
  PERMISSIONS.INTEGRATION_MANAGE,
  PERMISSIONS.LEAD_FRESH_START,
  PERMISSIONS.FEEDBACK_MANAGE,
  PERMISSIONS.WELCOME_SEND,
]);

/**
 * Only for the built-in roles (Super Admin and Developer): not in the role editor, and no other
 * role can be given them, not even by a Super Admin.
 */
export const BUILT_IN_PERMISSIONS = Object.freeze([
  // Reads and brings in whole chat histories, customers without a lead included.
  PERMISSIONS.WHATSAPP_HISTORY_IMPORT,
  // Lets software phone customers, and spends money on every call.
  PERMISSIONS.AI_CALL_MANAGE,
]);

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
      {
        key: PERMISSIONS.LEAD_OLD_VIEW,
        description:
          'See leads from before the fresh start. Without it, a person only sees leads that came in ' +
          '(or were given to them) after it.',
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
    group: 'WhatsApp',
    permissions: [
      {
        key: PERMISSIONS.WHATSAPP_MANAGE,
        description:
          'Run WhatsApp: automated messages, broadcasts and templates. ' +
          '(Reading and replying to chats follows lead access: view and update leads.)',
      },
      {
        key: PERMISSIONS.WHATSAPP_TEMPLATES,
        description:
          'Write WhatsApp templates and send them to Meta for review; edit, duplicate and delete ' +
          'them; choose which CRM field fills each blank. (Sending an approved template from a ' +
          'chat follows lead access.)',
      },
    ],
  },
  {
    group: 'WhatsApp audience',
    permissions: [
      {
        key: PERMISSIONS.AUDIENCE_VIEW,
        description:
          'See WhatsApp → Audience: contacts (phones masked), segments, tags, imports and the suppression list, within their scope',
      },
      { key: PERMISSIONS.AUDIENCE_SEGMENT_CREATE, description: 'Create and duplicate segments' },
      {
        key: PERMISSIONS.AUDIENCE_SEGMENT_EDIT,
        description: 'Edit segments: name, conditions, and who is in a static segment',
      },
      { key: PERMISSIONS.AUDIENCE_SEGMENT_ARCHIVE, description: 'Archive and restore segments' },
      {
        key: PERMISSIONS.AUDIENCE_IMPORT,
        description:
          'Import marketing contacts from CSV or Excel (never marked as opted in, never made into leads)',
      },
      { key: PERMISSIONS.AUDIENCE_EXPORT, description: 'Export audience contacts (every export is logged)' },
      {
        key: PERMISSIONS.AUDIENCE_TAG_MANAGE,
        description: 'Create, rename and archive tags, and tag contacts (one at a time or in bulk)',
      },
      {
        key: PERMISSIONS.AUDIENCE_SUPPRESSION_MANAGE,
        description:
          'Record that people asked to stop WhatsApp marketing, and manage the do-not-contact list (logged)',
      },
      {
        key: PERMISSIONS.AUDIENCE_CONTACT_REVEAL,
        description: 'Reveal one audience contact’s phone number at a time (logged, shares the daily limit)',
      },
      {
        key: PERMISSIONS.AUDIENCE_CONSENT_MANAGE,
        description:
          'Write the WhatsApp consent wording (new versions only) and switch consent requests on or off per brand',
      },
      {
        key: PERMISSIONS.AUDIENCE_CONSENT_IMPORT,
        description:
          'Import opt-out lists and evidence files of opt-ins (opt-ins need someone else’s approval)',
      },
      {
        key: PERMISSIONS.AUDIENCE_CONSENT_APPROVE,
        description: 'Approve or reject opt-in imports uploaded by someone else',
      },
    ],
  },
  {
    group: 'WhatsApp campaigns',
    permissions: [
      {
        key: PERMISSIONS.CAMPAIGN_VIEW,
        description: 'See WhatsApp campaigns of their brands, their results and reports (phones masked)',
      },
      {
        key: PERMISSIONS.CAMPAIGN_CREATE,
        description: 'Build campaign drafts: template, audience from leads they can see, personalisation',
      },
      {
        key: PERMISSIONS.CAMPAIGN_APPROVE,
        description: 'Approve or reject a campaign before it can be sent (not their own, by default)',
      },
      {
        key: PERMISSIONS.CAMPAIGN_LAUNCH,
        description: 'Send an approved campaign now or schedule it, and pause or resume it',
      },
      { key: PERMISSIONS.CAMPAIGN_CANCEL, description: 'Cancel a scheduled, running or paused campaign' },
    ],
  },
  {
    group: 'WhatsApp automations',
    permissions: [
      {
        key: PERMISSIONS.AUTOMATION_VIEW,
        description: 'See WhatsApp automations of their brands, their results and journeys (phones masked)',
      },
      {
        key: PERMISSIONS.AUTOMATION_CREATE,
        description:
          'Build and change automations (trigger, steps, templates), preview them, send for approval',
      },
      {
        key: PERMISSIONS.AUTOMATION_APPROVE,
        description:
          'Approve or reject an automation before it can be switched on (not their own, by default)',
      },
      {
        key: PERMISSIONS.AUTOMATION_ACTIVATE,
        description: 'Switch an approved automation on, as a dry run or (when the server allows) for real',
      },
      {
        key: PERMISSIONS.AUTOMATION_MANAGE,
        description:
          'Pause, resume and archive automations; brand and trigger switches, limits, ConvertWay overlap',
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
    group: 'Account management',
    permissions: [
      {
        key: PERMISSIONS.CUSTOMER_VIEW,
        description: 'See customers, warranties and products (phone, email and address masked)',
      },
      {
        key: PERMISSIONS.CUSTOMER_MANAGE,
        description: 'Add and edit customers, products and warranties; import customers',
      },
      {
        key: PERMISSIONS.CUSTOMER_CONTACT_VIEW,
        description: 'See full customer phone, email and address without revealing one at a time',
      },
      {
        key: PERMISSIONS.SERVICE_WORK,
        description:
          'Log and work tickets (their own and their team queue), raise warranty claims, ' +
          'record inspections and propose decisions',
      },
      {
        key: PERMISSIONS.SERVICE_MANAGE,
        description: 'Assign tickets and claims, see every ticket in their scope, set service rules',
      },
      { key: PERMISSIONS.CLAIM_APPROVE, description: 'Approve or send back claim decisions' },
      {
        key: PERMISSIONS.CLAIM_APPROVE_GOODWILL,
        description: 'Second approval for goodwill decisions (out of warranty or void)',
      },
    ],
  },
  {
    group: 'Reports',
    permissions: [
      { key: PERMISSIONS.REPORT_VIEW, description: 'View dashboards and reports' },
      { key: PERMISSIONS.REPORT_EXPORT, description: 'Download reports as CSV (every download is logged)' },
    ],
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
    group: 'Developer',
    // Only the built-in Developer role holds these.
    permissions: [
      {
        key: PERMISSIONS.AI_MANAGE,
        description:
          'Set up and test the WhatsApp AI assistant: model, brand info, on/off per brand, test & compare, results',
      },
      {
        key: PERMISSIONS.LEAD_FRESH_START,
        description:
          'Start the CRM fresh: hide older leads from everyone without "see leads from before the fresh start"',
      },
      {
        key: PERMISSIONS.FEEDBACK_MANAGE,
        description:
          "Run the Help page: answer staff feedback (and get an email for each), choose the help contact, edit the FAQs and What's new, see what the help bot couldn't answer",
      },
      {
        key: PERMISSIONS.WELCOME_SEND,
        description: 'Developer → Emails: the welcome email and announcements to staff',
      },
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
