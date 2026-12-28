/**
 * Account management vocabulary: customers, products, warranties, tickets and warranty claims.
 * The frontend reads all of this from GET /service/config, so labels and tones live here only.
 */
import { LEAD_BRANDS } from './leads.js';

const keys = (list) => Object.freeze(list.map((item) => item.key));

/** Brands we sell and service (same list as leads). */
export const SERVICE_BRAND_KEYS = keys(LEAD_BRANDS);

/** A store buyer who gave no name. Never used to greet anyone. */
export const UNNAMED_CUSTOMER = 'Online customer';

// ---- Customers ------------------------------------------------------------------------------

export const CUSTOMER_SOURCES = Object.freeze([
  { key: 'import', label: 'Imported' },
  { key: 'manual', label: 'Added by hand' },
  { key: 'ticket', label: 'From a ticket' },
  { key: 'warranty', label: 'Warranty registration' },
  { key: 'lead', label: 'From a sale lead' },
  { key: 'shopify', label: 'Online store order' },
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
  { key: 'shopify', label: 'Online store' },
]);
export const WARRANTY_CHANNEL_KEYS = keys(WARRANTY_CHANNELS);

// ---- Online store orders (Shopify) ---------------------------------------------------------

/**
 * What happened to each item of an order:
 *   pending      its product isn't known yet (map the SKU under Products -> Shopify items)
 *   unpaid       product known; the warranty starts once the order is paid or shipped
 *   no_customer  ready, but the order has no usable phone number to make the customer from
 *   warranty     registered (one warranty per unit)
 *   no_warranty  the product carries no warranty (marked on its SKU)
 *   cancelled    the order (or this item) was cancelled or refunded
 */
export const ORDER_ITEM_STATES = Object.freeze([
  { key: 'pending', label: 'Product not linked', tone: 'sun' },
  { key: 'no_term', label: 'Waiting for warranty', tone: 'sun' }, // product has no term yet
  { key: 'unpaid', label: 'Waiting for payment', tone: 'sky' },
  { key: 'no_customer', label: 'Needs the buyer', tone: 'sun' },
  { key: 'warranty', label: 'Warranty registered', tone: 'mint' },
  { key: 'no_warranty', label: 'No warranty', tone: 'neutral' },
  { key: 'cancelled', label: 'Cancelled', tone: 'neutral' },
]);
export const ORDER_ITEM_STATE_KEYS = keys(ORDER_ITEM_STATES);

/** Flags on an order that need a person: no usable phone, or a cancelled warranty still in use. */
export const ORDER_FLAGS = Object.freeze([
  { key: 'no_phone', label: 'No phone number' },
  { key: 'check_warranty', label: 'Cancelled, but a warranty is in use' },
]);
export const ORDER_FLAG_KEYS = keys(ORDER_FLAGS);

// ---- Tickets --------------------------------------------------------------------------------

/**
 * Nature of complaint (the ticket's category), with the default time to resolve in calendar hours
 * (Service settings). The list comes from the team's old ticket system.
 */
export const TICKET_CATEGORIES = Object.freeze([
  { key: 'product', label: 'Product Issue', slaHours: 72 },
  { key: 'production_quality', label: 'Production / Quality Check Issue', slaHours: 72 },
  { key: 'logistic', label: 'Logistic Issue', slaHours: 48 },
  { key: 'custom', label: 'Custom', slaHours: 96 },
  { key: 'misc', label: 'Miscellaneous', slaHours: 24 },
  { key: 'not_required', label: 'Not Required', slaHours: 24 },
]);
export const TICKET_CATEGORY_KEYS = keys(TICKET_CATEGORIES);

/** Who raised the ticket ("Ticket from"). */
export const TICKET_SOURCES = Object.freeze([
  { key: 'customer', label: 'Customer' },
  { key: 'dealer', label: 'Dealer / Retailer / MBO' },
  { key: 'distributor', label: 'Distributor' },
]);
export const TICKET_SOURCE_KEYS = keys(TICKET_SOURCES);

/** How the complaint is settled ("Solution provider"). */
export const TICKET_SOLUTIONS = Object.freeze([
  { key: 'repair', label: 'Repair' },
  { key: 'replacement', label: 'Replacement' },
  { key: 'pro_replacement', label: 'Pro-Replacement' },
  { key: 'sales_return', label: 'Sales Return' },
  { key: 'credit_note', label: 'Credit note' },
  { key: 'refund', label: 'Refund' },
  { key: 'complimentary', label: 'Complimentary' },
  { key: 'short_material', label: 'Short Material' },
  { key: 'not_required', label: 'Not Required' },
]);
export const TICKET_SOLUTION_KEYS = keys(TICKET_SOLUTIONS);

/** Courier or vehicle for a reverse pick-up. */
export const PICKUP_PARTNERS = Object.freeze([
  { key: 'bluedart', label: 'Bluedart' },
  { key: 'delhivery', label: 'Delhivery' },
  { key: 'xpressbees', label: 'Xpressbees' },
  { key: 'rivigo', label: 'Rivigo' },
  { key: 'safexpress', label: 'Safexpress' },
  { key: 'pikall', label: 'Pikall' },
  { key: 'dp_world', label: 'DP World' },
  { key: 'gati', label: 'Gati' },
  { key: 'om_logistic', label: 'OM Logistic' },
  { key: 'scorpion', label: 'Scorpion' },
  { key: 'abt', label: 'ABT Pvt. Ltd.' },
  { key: 'private_vehicle', label: 'Private Vehicle' },
]);
export const PICKUP_PARTNER_KEYS = keys(PICKUP_PARTNERS);

export const PAYMENT_MODES = Object.freeze([
  { key: 'cash', label: 'Cash' },
  { key: 'upi', label: 'UPI' },
  { key: 'card', label: 'Card' },
  { key: 'bank_transfer', label: 'Bank transfer' },
  { key: 'cheque', label: 'Cheque' },
]);
export const PAYMENT_MODE_KEYS = keys(PAYMENT_MODES);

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

/**
 * Ticket stages (from the team's old ticket system). Escalation is a flag, not a stage.
 *   group      how the stage menu groups them
 *   pausesSla  the time to resolve stops while the ticket is here (waiting on someone else)
 *   pickup     needs a pick-up partner
 *   manual     can be picked from the stage menu (New, Closed and Reopened are set by actions)
 */
export const TICKET_STATUSES = Object.freeze({
  NEW: 'new',
  IN_PROGRESS: 'in_progress',
  PACKED_IMAGES_PENDING: 'packed_images_pending',
  ASSIGNED: 'assigned',
  VISITED: 'visited',
  FOLLOW_UP: 'follow_up',
  PICKUP_INITIATED: 'pickup_initiated',
  PENDING_CUSTOMER: 'pending_customer',
  REVERSE_PICKUP: 'reverse_pickup',
  CREDIT_NOTE: 'credit_note',
  CLOSED: 'closed',
  REOPENED: 'reopened',
});
const S = TICKET_STATUSES;
export const TICKET_STATUS_INFO = Object.freeze([
  { key: S.NEW, label: 'New', tone: 'sky', group: 'working', hint: 'Just logged' },
  {
    key: S.IN_PROGRESS,
    label: 'In Progress',
    tone: 'lavender',
    group: 'working',
    manual: true,
    hint: 'Being worked on',
  },
  {
    key: S.ASSIGNED,
    label: 'Assigned',
    tone: 'lavender',
    group: 'working',
    manual: true,
    hint: 'A field executive is going to visit',
  },
  {
    key: S.VISITED,
    label: 'Visited',
    tone: 'lavender',
    group: 'working',
    manual: true,
    hint: 'The product has been checked at the customer’s',
  },
  {
    key: S.FOLLOW_UP,
    label: 'Follow Up',
    tone: 'lavender',
    group: 'working',
    manual: true,
    hint: 'Needs another call or update',
  },
  {
    key: S.PACKED_IMAGES_PENDING,
    label: 'Packed Images Pending',
    tone: 'sun',
    group: 'waiting',
    manual: true,
    pausesSla: true,
    hint: 'Waiting for photos of the packed product',
  },
  {
    key: S.PENDING_CUSTOMER,
    label: 'Pending from customer',
    tone: 'sun',
    group: 'waiting',
    manual: true,
    pausesSla: true,
    hint: 'Waiting for the customer to reply or act',
  },
  {
    key: S.PICKUP_INITIATED,
    label: 'Pick-Up Initiated',
    tone: 'peach',
    group: 'logistics',
    manual: true,
    pickup: true,
    hint: 'A courier pick-up has been booked',
  },
  {
    key: S.REVERSE_PICKUP,
    label: 'Reverse Pick-Up',
    tone: 'peach',
    group: 'logistics',
    manual: true,
    pickup: true,
    hint: 'The product is on its way back',
  },
  {
    key: S.CREDIT_NOTE,
    label: 'Credit Note',
    tone: 'peach',
    group: 'logistics',
    manual: true,
    hint: 'Settled with a credit note',
  },
  { key: S.CLOSED, label: 'Closed', tone: 'mint', group: 'finish', hint: 'Done' },
  { key: S.REOPENED, label: 'Reopened', tone: 'rose', group: 'working', hint: 'Closed, then opened again' },
]);
export const TICKET_STATUS_GROUPS = Object.freeze([
  { key: 'working', label: 'Working' },
  { key: 'waiting', label: 'Waiting on others (time paused)' },
  { key: 'logistics', label: 'Pick-up and settlement' },
  { key: 'finish', label: 'Finish' },
]);
export const TICKET_MANUAL_STATUSES = Object.freeze(
  TICKET_STATUS_INFO.filter((s) => s.manual).map((s) => s.key),
);
export const TICKET_PAUSING_STATUSES = Object.freeze(
  TICKET_STATUS_INFO.filter((s) => s.pausesSla).map((s) => s.key),
);
export const TICKET_PICKUP_STATUSES = Object.freeze(
  TICKET_STATUS_INFO.filter((s) => s.pickup).map((s) => s.key),
);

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

/** Tabs on the Tickets page. */
export const TICKET_VIEWS = Object.freeze(['mine', 'queue', 'pending', 'overdue', 'open', 'closed', 'all']);

/** How a logged call went. A call (either way) is the first response to the customer. */
export const TICKET_CALL_OUTCOMES = Object.freeze([
  { key: 'reached', label: 'Spoke to the customer' },
  { key: 'no_answer', label: 'No answer' },
  { key: 'busy', label: 'Busy or switched off' },
  { key: 'callback', label: 'Asked to call back' },
]);
export const TICKET_CALL_OUTCOME_KEYS = keys(TICKET_CALL_OUTCOMES);

/** Channels where the customer is talking to us as the ticket is logged (counts as first response). */
export const TICKET_LIVE_CHANNELS = Object.freeze(['phone', 'ivr', 'walk_in']);

/** Who a new ticket goes to. A person's id is also accepted (managers). */
export const TICKET_ASSIGN_MODES = Object.freeze(['me', 'queue', 'auto']);

/** Customer emails about tickets (and later claims). */
export const CUSTOMER_EMAIL_KINDS = Object.freeze(['ticket_logged', 'ticket_closed']);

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
  // Factories a ticket's product can come from (Service settings).
  factories: Object.freeze(['VFI - Haridwar']),
});
