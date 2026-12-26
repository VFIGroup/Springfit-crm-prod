/**
 * WhatsApp → Audience & Segments: the vocabulary (consent, suppression, tags, segment fields and
 * operators) and the limits. The frontend reads all of it from GET /whatsapp/audience/config, so the
 * segment builder only ever offers fields that exist in the CRM's data.
 */
import { LEAD_BRANDS, LEAD_SOURCE_INFO, LEAD_STATUS_INFO, LEAD_TYPE_INFO } from '#constants/leads.js';

/** WhatsApp marketing consent. Everyone starts as Unknown: nobody is opted in automatically. */
export const CONSENT_STATUSES = Object.freeze({
  OPTED_IN: 'opted_in',
  OPTED_OUT: 'opted_out',
  UNKNOWN: 'unknown',
});
export const CONSENT_STATUS_KEYS = Object.freeze(Object.values(CONSENT_STATUSES));
export const CONSENT_STATUS_INFO = Object.freeze([
  { key: CONSENT_STATUSES.OPTED_IN, label: 'Opted in', tone: 'mint' },
  { key: CONSENT_STATUSES.OPTED_OUT, label: 'Opted out', tone: 'rose' },
  { key: CONSENT_STATUSES.UNKNOWN, label: 'Unknown', tone: 'neutral' },
]);

/** Where a consent decision came from (shown in the history, required with every change). */
export const CONSENT_SOURCES = Object.freeze([
  { key: 'whatsapp_message', label: 'WhatsApp message from the customer' },
  { key: 'website_form', label: 'Website or landing page form' },
  { key: 'store', label: 'In store (signed form)' },
  { key: 'phone_call', label: 'Phone call (recorded)' },
  { key: 'customer_request', label: 'Customer asked us' },
  { key: 'import_file', label: 'Do-not-contact file' },
  { key: 'staff', label: 'Staff decision' },
]);
export const CONSENT_SOURCE_KEYS = Object.freeze(CONSENT_SOURCES.map((source) => source.key));
/** Set by the CRM itself, never chosen by a person (opt-out.service.js). */
export const SYSTEM_CONSENT_SOURCES = Object.freeze([
  { key: 'whatsapp_stop', label: 'Customer sent STOP on WhatsApp' },
  { key: 'whatsapp_preference', label: 'Customer turned off marketing messages in WhatsApp' },
]);
export const ALL_CONSENT_SOURCE_KEYS = Object.freeze([
  ...CONSENT_SOURCE_KEYS,
  ...SYSTEM_CONSENT_SOURCES.map((source) => source.key),
]);

/** Why a number is on the do-not-contact list. */
export const SUPPRESSION_REASONS = Object.freeze([
  { key: 'customer_request', label: 'Customer asked not to be contacted' },
  { key: 'complaint', label: 'Complaint' },
  { key: 'wrong_number', label: 'Wrong number' },
  { key: 'legal', label: 'Legal or compliance' },
  { key: 'competitor', label: 'Competitor or internal number' },
  { key: 'other', label: 'Other' },
]);
export const SUPPRESSION_REASON_KEYS = Object.freeze(SUPPRESSION_REASONS.map((reason) => reason.key));

/** Where the CRM knows a contact from. A contact can have several. */
export const CONTACT_ORIGINS = Object.freeze([
  { key: 'lead', label: 'Lead' },
  { key: 'customer', label: 'Customer' },
  { key: 'whatsapp', label: 'WhatsApp chat' },
  { key: 'import', label: 'Imported' },
  { key: 'suppression', label: 'Do-not-contact entry' },
]);
export const CONTACT_ORIGIN_KEYS = Object.freeze(CONTACT_ORIGINS.map((origin) => origin.key));

/** WhatsApp engagement, from the brand's chat with the person. */
export const WA_ENGAGEMENT = Object.freeze([
  { key: 'none', label: 'No WhatsApp chat' },
  { key: 'inbound', label: 'Has messaged us' },
  { key: 'outbound_only', label: 'Only we have messaged' },
]);

/** Tag colours: the soft palette tones, so tags follow every theme. */
export const TAG_COLORS = Object.freeze(['lavender', 'sky', 'peach', 'mint', 'rose', 'neutral', 'sun']);

export const SEGMENT_TYPES = Object.freeze({ STATIC: 'static', DYNAMIC: 'dynamic' });
export const SEGMENT_STATUSES = Object.freeze({ ACTIVE: 'active', ARCHIVED: 'archived' });

export const AUDIENCE_LIMITS = Object.freeze({
  // Segment conditions: nesting, size and values (keeps every query cheap and indexable).
  maxDepth: 3,
  maxRules: 25,
  maxListValues: 100,
  maxTextValue: 100,
  maxDays: 3650,
  // A count or preview that takes longer than this is stopped (QUERY_TOO_SLOW).
  queryTimeMs: 8000,
  // Bulk actions on picked contacts, and on "everyone matching" a filter.
  bulkIds: 500,
  bulkFilter: 200_000,
  // Imports: rows per request, per file.
  importChunk: 500,
  importRows: 50_000,
  // Extra columns of a file kept (encrypted) to personalise campaigns, and for how long.
  importColumns: 10,
  importColumnName: 60,
  importColumnValue: 300,
  importColumnDays: 30,
  pageSize: 100,
  segmentsPerBrand: 500,
  tagsPerBrand: 200,
  tagsPerContact: 50,
  staticSegmentsPerContact: 200,
  name: 80,
  description: 500,
  evidence: 500,
  // Opting someone back in after they opted out needs at least this much evidence text.
  resubscribeEvidence: 15,
  suppressionPaste: 1000,
  snapshotSegments: 20,
  snapshotLeads: 500,
  snapshotImports: 10,
  snapshotRecipients: 500_000,
});

const options = (list) =>
  list.map((item) => ({ value: item.key, label: item.label, ...(item.tone ? { tone: item.tone } : {}) }));

/** Operators by field type. "in the last X days" and friends work on dates. */
export const OPERATORS = Object.freeze({
  equals: { label: 'is', value: 'single' },
  not_equals: { label: 'is not', value: 'single' },
  contains: { label: 'contains', value: 'single' },
  not_contains: { label: 'does not contain', value: 'single' },
  in: { label: 'is any of', value: 'list' },
  not_in: { label: 'is none of', value: 'list' },
  gt: { label: 'greater than', value: 'single' },
  lt: { label: 'less than', value: 'single' },
  between: { label: 'between', value: 'range' },
  before: { label: 'before', value: 'single' },
  after: { label: 'after', value: 'single' },
  in_last_days: { label: 'in the last … days', value: 'single' },
  not_in_last_days: { label: 'more than … days ago', value: 'single' },
  is_empty: { label: 'is empty', value: 'none' },
  is_not_empty: { label: 'is not empty', value: 'none' },
});

const TEXT_OPS = [
  'equals',
  'not_equals',
  'contains',
  'not_contains',
  'in',
  'not_in',
  'is_empty',
  'is_not_empty',
];
const CHOICE_OPS = ['equals', 'not_equals', 'in', 'not_in', 'is_empty', 'is_not_empty'];
const NUMBER_OPS = ['equals', 'not_equals', 'gt', 'lt', 'between'];
const DATE_OPS = [
  'before',
  'after',
  'between',
  'in_last_days',
  'not_in_last_days',
  'is_empty',
  'is_not_empty',
];
const DAYS_OPS = ['gt', 'lt', 'between'];
const ARRAY_REF_OPS = ['in', 'not_in', 'is_empty', 'is_not_empty'];
const ARRAY_TEXT_OPS = ['contains', 'not_contains', 'is_empty', 'is_not_empty'];

/**
 * Every field a segment can filter on, and where it lives on AudienceContact. Only fields the CRM
 * really holds (see docs/whatsapp-audience.md, "Data behind each filter"). `type`:
 *   text    case-insensitive, stored lower-cased in `path`
 *   choice  a fixed list (`options`), or people/teams/tags looked up by id (`ref`)
 *   number, date, days (days since a date, compared against `path`), boolean
 */
export const SEGMENT_FIELDS = Object.freeze([
  { key: 'city', label: 'City', group: 'Location', type: 'text', path: 'cityKey', ops: TEXT_OPS },
  { key: 'state', label: 'State', group: 'Location', type: 'text', path: 'stateKey', ops: TEXT_OPS },
  { key: 'pincode', label: 'Pincode', group: 'Location', type: 'text', path: 'pincode', ops: TEXT_OPS },
  {
    key: 'leadSource',
    label: 'Lead source',
    group: 'Lead',
    type: 'choice',
    path: 'leadSource',
    ops: CHOICE_OPS,
    options: options(LEAD_SOURCE_INFO),
  },
  {
    key: 'campaign',
    label: 'Campaign source',
    group: 'Lead',
    type: 'text',
    path: 'campaignKey',
    ops: TEXT_OPS,
    hint: 'The Meta or Google campaign name the lead came from',
  },
  {
    key: 'leadStatus',
    label: 'Lead status',
    group: 'Lead',
    type: 'choice',
    path: 'leadStatus',
    ops: CHOICE_OPS,
    options: options(LEAD_STATUS_INFO),
  },
  {
    key: 'leadType',
    label: 'Lead type',
    group: 'Lead',
    type: 'choice',
    path: 'leadType',
    ops: CHOICE_OPS,
    options: options(LEAD_TYPE_INFO),
  },
  {
    key: 'assignedTo',
    label: 'Assigned executive',
    group: 'Lead',
    type: 'choice',
    ref: 'user',
    path: 'assignedTo',
    ops: CHOICE_OPS,
  },
  {
    key: 'team',
    label: 'Assigned team',
    group: 'Lead',
    type: 'choice',
    ref: 'team',
    path: 'team',
    ops: CHOICE_OPS,
  },
  {
    key: 'interest',
    label: 'Product interest',
    group: 'Lead',
    type: 'text',
    path: 'interestKey',
    ops: TEXT_OPS,
  },
  {
    key: 'leadCreatedAt',
    label: 'Lead created',
    group: 'Lead',
    type: 'date',
    path: 'leadCreatedAt',
    ops: DATE_OPS,
  },
  {
    key: 'lastInteractionAt',
    label: 'Last interaction',
    group: 'Engagement',
    type: 'date',
    path: 'lastInteractionAt',
    ops: DATE_OPS,
    hint: 'Latest of: enquiry, call, lead update, WhatsApp message, purchase',
  },
  {
    key: 'daysSinceInteraction',
    label: 'Days since last interaction',
    group: 'Engagement',
    type: 'days',
    path: 'lastInteractionAt',
    ops: DAYS_OPS,
  },
  {
    key: 'waEngagement',
    label: 'WhatsApp engagement',
    group: 'Engagement',
    type: 'choice',
    path: 'waEngagement',
    ops: ['equals', 'not_equals', 'in', 'not_in'],
    options: options(WA_ENGAGEMENT),
  },
  {
    key: 'waLastInboundAt',
    label: 'Last WhatsApp message from them',
    group: 'Engagement',
    type: 'date',
    path: 'waLastInboundAt',
    ops: DATE_OPS,
  },
  {
    key: 'hasPurchased',
    label: 'Has bought',
    group: 'Purchases',
    type: 'boolean',
    path: 'orderCount',
    ops: ['equals'],
    hint: 'Online store orders (not cancelled) and sales recorded on leads',
  },
  {
    key: 'purchasedProduct',
    label: 'Product bought',
    group: 'Purchases',
    type: 'arrayText',
    path: 'purchasedProducts',
    ops: ARRAY_TEXT_OPS,
  },
  {
    key: 'lastPurchaseAt',
    label: 'Last purchase',
    group: 'Purchases',
    type: 'date',
    path: 'lastPurchaseAt',
    ops: DATE_OPS,
  },
  {
    key: 'orderCount',
    label: 'Order count',
    group: 'Purchases',
    type: 'number',
    path: 'orderCount',
    ops: NUMBER_OPS,
  },
  {
    key: 'totalSpent',
    label: 'Total purchase value (₹)',
    group: 'Purchases',
    type: 'number',
    path: 'totalSpent',
    ops: NUMBER_OPS,
  },
  {
    key: 'tags',
    label: 'Tags',
    group: 'Audience',
    type: 'choice',
    ref: 'tag',
    path: 'tags',
    array: true,
    ops: ARRAY_REF_OPS,
  },
  {
    key: 'consentStatus',
    label: 'WhatsApp consent',
    group: 'Audience',
    type: 'choice',
    path: 'consent.status',
    ops: ['equals', 'not_equals', 'in', 'not_in'],
    options: options(CONSENT_STATUS_INFO),
  },
  {
    key: 'origin',
    label: 'Known from',
    group: 'Audience',
    type: 'choice',
    path: 'origins',
    array: true,
    ops: ['in', 'not_in'],
    options: options(CONTACT_ORIGINS),
  },
]);

export const SEGMENT_FIELD_MAP = Object.freeze(
  Object.fromEntries(SEGMENT_FIELDS.map((field) => [field.key, field])),
);

/** Contacts list sort keys -> stored fields. */
export const CONTACT_SORTS = Object.freeze({
  lastInteraction: 'lastInteractionAt',
  added: 'firstSeenAt',
  name: 'nameSort',
  totalSpent: 'totalSpent',
  orderCount: 'orderCount',
});

export const AUDIENCE_BRANDS = LEAD_BRANDS;
