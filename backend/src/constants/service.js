/**
 * Account management vocabulary: customers, products, warranties, tickets and warranty claims.
 * The frontend reads all of this from GET /service/config, so labels and tones live here only.
 */
import { LEAD_BRANDS } from './leads.js';

const keys = (list) => Object.freeze(list.map((item) => item.key));

/** Brands we sell and service (same list as leads). */
export const SERVICE_BRAND_KEYS = keys(LEAD_BRANDS);

// ---- Customers ------------------------------------------------------------------------------

export const CUSTOMER_SOURCES = Object.freeze([
  { key: 'import', label: 'Imported' },
  { key: 'manual', label: 'Added by hand' },
  { key: 'ticket', label: 'From a ticket' },
  { key: 'warranty', label: 'Warranty registration' },
  { key: 'lead', label: 'From a sale lead' },
]);
export const CUSTOMER_SOURCE_KEYS = keys(CUSTOMER_SOURCES);

// ---- Products and warranties ----------------------------------------------------------------

export const PRODUCT_CATEGORIES = Object.freeze([
  { key: 'mattress', label: 'Mattress' },
  { key: 'pillow', label: 'Pillow' },
  { key: 'bed', label: 'Bed' },
  { key: 'sofa', label: 'Sofa' },
  { key: 'protector', label: 'Protector' },
  { key: 'topper', label: 'Topper' },
  { key: 'other', label: 'Other' },
]);
export const PRODUCT_CATEGORY_KEYS = keys(PRODUCT_CATEGORIES);

/** Longest warranty a product can carry, in months (30 years). */
export const MAX_WARRANTY_MONTHS = 360;

/**
 * Stored warranty states. "Expired" and "Expiring" are not stored: they are worked out from the
 * end day when a warranty is read, so nothing has to update them overnight.
 *   replaced   a claim replaced the product; a new warranty carries on
 *   void       cancelled because of misuse; the serial stays blocked
 *   cancelled  entered by mistake; the serial is free again
 */
export const WARRANTY_STATUSES = Object.freeze({
  ACTIVE: 'active',
  REPLACED: 'replaced',
  VOID: 'void',
  CANCELLED: 'cancelled',
});

/** Everything a warranty can show as, stored or worked out. */
export const WARRANTY_STATES = Object.freeze([
  { key: 'active', label: 'Active', tone: 'mint' },
  { key: 'expiring', label: 'Expiring soon', tone: 'sun' },
  { key: 'expired', label: 'Expired', tone: 'neutral' },
  { key: 'replaced', label: 'Replaced', tone: 'sky' },
  { key: 'void', label: 'Void', tone: 'rose' },
  { key: 'cancelled', label: 'Cancelled', tone: 'neutral' },
]);

/** A warranty ending within this many days shows as "Expiring soon". */
export const WARRANTY_EXPIRING_DAYS = 30;

export const WARRANTY_CHANNELS = Object.freeze([
  { key: 'import', label: 'Imported' },
  { key: 'manual', label: 'Added by staff' },
  { key: 'dealer', label: 'Dealer' },
  { key: 'website', label: 'Website' },
  { key: 'replacement', label: 'Replacement' },
]);
export const WARRANTY_CHANNEL_KEYS = keys(WARRANTY_CHANNELS);

// ---- Tickets --------------------------------------------------------------------------------

/** Ticket categories with the default time to resolve, in calendar hours (Service settings). */
export const TICKET_CATEGORIES = Object.freeze([
  { key: 'defect', label: 'Product problem', slaHours: 72 },
  { key: 'delivery', label: 'Delivery', slaHours: 48 },
  { key: 'billing', label: 'Billing or payment', slaHours: 24 },
  { key: 'installation', label: 'Installation', slaHours: 72 },
  { key: 'warranty', label: 'Warranty', slaHours: 96 },
  { key: 'general', label: 'General question', slaHours: 24 },
]);
export const TICKET_CATEGORY_KEYS = keys(TICKET_CATEGORIES);

export const TICKET_CHANNELS = Object.freeze([
  { key: 'phone', label: 'Phone call' },
  { key: 'ivr', label: 'IVR' },
  { key: 'email', label: 'Email' },
  { key: 'whatsapp', label: 'WhatsApp' },
  { key: 'walk_in', label: 'Walk-in' },
  { key: 'dealer', label: 'Dealer' },
  { key: 'website', label: 'Website' },
]);
export const TICKET_CHANNEL_KEYS = keys(TICKET_CHANNELS);

export const TICKET_PRIORITIES = Object.freeze([
  { key: 'low', label: 'Low', tone: 'neutral' },
  { key: 'normal', label: 'Normal', tone: 'sky' },
  { key: 'high', label: 'High', tone: 'peach' },
  { key: 'urgent', label: 'Urgent', tone: 'rose' },
]);
export const TICKET_PRIORITY_KEYS = keys(TICKET_PRIORITIES);

/** Escalation is a flag on the ticket, not a status, so the real state stays visible. */
export const TICKET_STATUSES = Object.freeze({
  NEW: 'new',
  IN_PROGRESS: 'in_progress',
  WAITING: 'waiting',
  CLOSED: 'closed',
});
export const TICKET_STATUS_INFO = Object.freeze([
  { key: TICKET_STATUSES.NEW, label: 'New', tone: 'sky' },
  { key: TICKET_STATUSES.IN_PROGRESS, label: 'In progress', tone: 'lavender' },
  { key: TICKET_STATUSES.WAITING, label: 'Waiting', tone: 'sun' },
  { key: TICKET_STATUSES.CLOSED, label: 'Closed', tone: 'neutral' },
]);

/** Who a waiting ticket waits on. While it waits, its time to resolve is paused. */
export const TICKET_WAITING_ON = Object.freeze([
  { key: 'customer', label: 'Customer' },
  { key: 'dealer', label: 'Dealer' },
  { key: 'warehouse', label: 'Warehouse or factory' },
  { key: 'claim', label: 'Warranty claim' },
  { key: 'other', label: 'Something else' },
]);
export const TICKET_WAITING_ON_KEYS = keys(TICKET_WAITING_ON);

export const TICKET_RESOLUTIONS = Object.freeze([
  { key: 'resolved', label: 'Resolved' },
  { key: 'info_given', label: 'Information given' },
  { key: 'claim_closed', label: 'Settled by warranty claim' },
  { key: 'not_our_product', label: 'Not our product' },
  { key: 'duplicate', label: 'Duplicate ticket' },
  { key: 'no_response', label: 'Customer not reachable' },
  { key: 'other', label: 'Other' },
]);
export const TICKET_RESOLUTION_KEYS = keys(TICKET_RESOLUTIONS);

// ---- Warranty claims ------------------------------------------------------------------------

export const CLAIM_STATUSES = Object.freeze({
  RAISED: 'raised',
  INSPECTION: 'inspection',
  ASSESSED: 'assessed',
  AWAITING_APPROVAL: 'awaiting_approval',
  APPROVED: 'approved',
  OFFER_SENT: 'offer_sent',
  FULFILMENT: 'fulfilment',
  CLOSED: 'closed',
});
export const CLAIM_STATUS_INFO = Object.freeze([
  { key: CLAIM_STATUSES.RAISED, label: 'Raised', tone: 'sky' },
  { key: CLAIM_STATUSES.INSPECTION, label: 'Inspection', tone: 'lavender' },
  { key: CLAIM_STATUSES.ASSESSED, label: 'To decide', tone: 'peach' },
  { key: CLAIM_STATUSES.AWAITING_APPROVAL, label: 'Waiting approval', tone: 'sun' },
  { key: CLAIM_STATUSES.APPROVED, label: 'Approved', tone: 'mint' },
  { key: CLAIM_STATUSES.OFFER_SENT, label: 'Offer sent', tone: 'sun' },
  { key: CLAIM_STATUSES.FULFILMENT, label: 'Fulfilment', tone: 'lavender' },
  { key: CLAIM_STATUSES.CLOSED, label: 'Closed', tone: 'neutral' },
]);

export const CLAIM_ISSUES = Object.freeze([
  { key: 'sagging', label: 'Sagging or body impression' },
  { key: 'spring', label: 'Spring problem' },
  { key: 'foam', label: 'Foam damage' },
  { key: 'fabric', label: 'Fabric tear or pilling' },
  { key: 'stitching', label: 'Stitching or zip' },
  { key: 'size', label: 'Wrong size' },
  { key: 'smell', label: 'Smell' },
  { key: 'other', label: 'Other' },
]);
export const CLAIM_ISSUE_KEYS = keys(CLAIM_ISSUES);

export const INSPECTION_MODES = Object.freeze([
  { key: 'photos', label: 'Photos from the customer' },
  { key: 'field', label: 'Field visit' },
  { key: 'walk_in', label: 'At a store' },
  { key: 'skipped', label: 'Not inspected' },
]);
export const INSPECTION_MODE_KEYS = keys(INSPECTION_MODES);

/** Reasons a warranty no longer covers the product (misuse found at inspection). */
export const VOID_REASONS = Object.freeze([
  { key: 'water', label: 'Water or liquid damage' },
  { key: 'burn', label: 'Burn' },
  { key: 'stains', label: 'Stains or soiling' },
  { key: 'pests', label: 'Pests' },
  { key: 'base', label: 'Wrong bed base' },
  { key: 'physical', label: 'Cut, torn or crushed' },
  { key: 'label', label: 'Label removed or changed' },
  { key: 'other', label: 'Other misuse' },
]);
export const VOID_REASON_KEYS = keys(VOID_REASONS);

/** What the company offers. Every decision needs approval; goodwill needs a second level. */
export const CLAIM_DECISIONS = Object.freeze({
  REPLACE: 'replace',
  REPAIR: 'repair',
  PRO_RATA: 'pro_rata',
  REJECT: 'reject',
});
export const CLAIM_DECISION_INFO = Object.freeze([
  { key: CLAIM_DECISIONS.REPLACE, label: 'Free replacement' },
  { key: CLAIM_DECISIONS.REPAIR, label: 'Repair' },
  { key: CLAIM_DECISIONS.PRO_RATA, label: 'Pro-rata replacement (customer pays a share)' },
  { key: CLAIM_DECISIONS.REJECT, label: 'Reject' },
]);

export const CLAIM_OUTCOMES = Object.freeze([
  { key: 'replaced', label: 'Replaced', tone: 'mint' },
  { key: 'repaired', label: 'Repaired', tone: 'mint' },
  { key: 'pro_rata', label: 'Pro-rata replacement', tone: 'mint' },
  { key: 'offer_declined', label: 'Customer declined the offer', tone: 'neutral' },
  { key: 'rejected', label: 'Rejected', tone: 'rose' },
  { key: 'withdrawn', label: 'Withdrawn', tone: 'neutral' },
]);
export const CLAIM_OUTCOME_KEYS = keys(CLAIM_OUTCOMES);

// ---- Files and limits -----------------------------------------------------------------------

/** Biggest photo or PDF accepted (just under the web server's 1 MB request limit). */
export const MAX_SERVICE_FILE_BYTES = 950 * 1024;

/** What a service file is for: a product photo, an invoice or a signed document. */
export const SERVICE_FILE_KINDS = Object.freeze(['photo', 'invoice', 'document']);

/** Most files on one ticket or claim. */
export const MAX_ATTACHMENTS = 12;

/** Biggest customer import (rows). The app sends it in chunks of IMPORT_CHUNK_ROWS. */
export const CUSTOMER_IMPORT_MAX_ROWS = 20_000;
export const IMPORT_CHUNK_ROWS = 250;

/** Defaults for Service settings (one document, editable by service managers). */
export const SERVICE_SETTINGS_DEFAULTS = Object.freeze({
  slaHours: Object.freeze(Object.fromEntries(TICKET_CATEGORIES.map((c) => [c.key, c.slaHours]))),
  // A first call or note within this many hours counts as a first response on time.
  firstResponseHours: 4,
  // A closed ticket can be reopened for this many days; after that a new one is linked to it.
  reopenWindowDays: 7,
  // A claim should close within this many days.
  claimTargetDays: 15,
  // Approvers are reminded about a waiting request every this many hours (office hours only).
  approvalReminderHours: 24,
  // Customer emails stay off until a manager switches them on.
  customerEmails: false,
});
