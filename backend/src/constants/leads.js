/**
 * Lead vocabulary: sources, brands and statuses. The frontend reads all of this from
 * GET /leads/config, so labels and colours are defined once, here.
 */

/** Where a lead came from. Each integration (Meta, Google Ads, IVR, website, WhatsApp) has one source. */
export const LEAD_SOURCES = Object.freeze({
  META: 'meta',
  GOOGLE: 'google',
  WEBSITE: 'website',
  WHATSAPP: 'whatsapp',
  IVR: 'ivr',
  MANUAL: 'manual',
});

/**
 * Which workspace owns a lead. Every IVR lead belongs to the IVR desk until the desk hands it
 * over to sales (handedOverAt is set); then it is an ordinary Leads-tab lead. Worked out from
 * the lead itself, so it holds for every IVR lead, old or new, however it came in.
 */
export const LEAD_DESKS = Object.freeze({ IVR: 'ivr' });

/** Mongo conditions: on the IVR desk / not on it (fresh objects: Mongoose may modify filters). */
export const onIvrDesk = () => ({ source: LEAD_SOURCES.IVR, handedOverAt: null });
export const notOnIvrDesk = () => ({ $nor: [onIvrDesk()] });
export const isOnIvrDesk = (lead) => lead?.source === LEAD_SOURCES.IVR && !lead.handedOverAt;

export const LEAD_SOURCE_INFO = Object.freeze([
  { key: LEAD_SOURCES.META, label: 'Meta', description: 'Facebook and Instagram lead ads', tone: 'lavender' },
  { key: LEAD_SOURCES.GOOGLE, label: 'Google', description: 'Google Ads lead forms', tone: 'peach' },
  { key: LEAD_SOURCES.WEBSITE, label: 'Website', description: 'Brand website enquiry forms', tone: 'mint' },
  {
    key: LEAD_SOURCES.WHATSAPP,
    label: 'WhatsApp',
    description: 'Chats on the brand WhatsApp numbers, including Click-to-WhatsApp ads',
    tone: 'mint',
  },
  // IVR calls are worked on the IVR desk. The only ones the Leads tab shows are calls the desk handed
  // over to sales: they're ordinary leads there, labelled "Phone call" and not a filter choice.
  {
    key: LEAD_SOURCES.IVR,
    label: 'Phone call',
    description: 'Calls handed over to sales by the IVR desk',
    tone: 'sky',
    leadsFilter: false,
  },
  { key: LEAD_SOURCES.MANUAL, label: 'Manual', description: 'Added by a team member', tone: 'neutral' },
]);

/**
 * Phone call results for IVR leads (stored as the lead's campaign.formName, the department as
 * campaign.name). Used by the IVR desk filters.
 */
export const IVR_CALL_RESULTS = Object.freeze([
  { key: 'missed', label: 'Missed call', formName: 'Missed call' },
  { key: 'answered', label: 'Answered', formName: 'Phone call' },
  { key: 'voicemail', label: 'Voicemail', formName: 'Voicemail' },
]);

/** Brands sold. A lead belongs to exactly one brand; duplicates are detected per phone + brand. */
export const LEAD_BRANDS = Object.freeze([
  { key: 'springfit', label: 'Springfit' },
  { key: 'serta', label: 'Serta' },
  { key: 'simmons', label: 'Simmons Beautyrest' },
  { key: 'amore', label: 'Amore' },
  { key: 'durfi', label: 'Durfi' },
]);

export const LEAD_BRAND_KEYS = Object.freeze(LEAD_BRANDS.map((brand) => brand.key));

/**
 * Lead type: Retail (homes, the default) or Hotel (hotels, resorts, guest houses buying in bulk).
 * Decided when the lead arrives, from the campaign, ad set or form name (see leadTypeFor). A team
 * can take one type: a brand's Hotel team gets that brand's hotel leads (distribution.service.js).
 */
export const LEAD_TYPES = Object.freeze({ RETAIL: 'retail', HOTEL: 'hotel' });
export const LEAD_TYPE_KEYS = Object.freeze(Object.values(LEAD_TYPES));
export const LEAD_TYPE_INFO = Object.freeze([
  { key: LEAD_TYPES.RETAIL, label: 'Retail' },
  { key: LEAD_TYPES.HOTEL, label: 'Hotel' },
]);

/**
 * Names that mark a hotel enquiry, e.g. Meta "LEAD GEN| Hotel Leads" / "SPF_Hotel_Markets_…" or
 * the website's "Bulk Hospitality" page. "Hotel-like comfort" is a mattress, not a hotel.
 * Also used as a MongoDB regex by the backfill script (scripts/hotel-leads.js).
 */
export const HOTEL_NAME_PATTERN = /hotel(?![\s-]*like)|hospitality/i;

/** The type of an incoming enquiry, from its campaign details. */
export function leadTypeFor({ campaign } = {}) {
  const names = [campaign?.name, campaign?.adSetName, campaign?.formName];
  return names.some((name) => name && HOTEL_NAME_PATTERN.test(name)) ? LEAD_TYPES.HOTEL : LEAD_TYPES.RETAIL;
}

/**
 * The lead flow (agreed with the business, 2026-12-09):
 *
 *   Fresh lead -> call attempts (1 to 6, status updated after each call)
 *     -> Follow up (call back later) / Contacted / Future (buying later) / Re-enquired
 *     -> Sale (closed, won) or Junk (closed, reason required)
 *
 * `isOpen` decides which leads count for duplicate detection (a repeat enquiry merges into an
 * open lead, a closed one starts a new lead). `needsDate`: a callback date is required.
 * `needsReason`: a reason from JUNK_REASONS is required. `needsSale`: what was sold (product,
 * quantity, price) is required, so sales can be tracked (lead-sale.service.js).
 */
export const LEAD_STATUSES = Object.freeze({
  NEW: 'new',
  FOLLOW_UP: 'follow_up',
  CONTACTED: 'contacted',
  // Retired on 2026-12-22 (replaced by Contacted): no longer offered, kept so old records still read.
  INTERESTED: 'interested',
  FUTURE: 'future',
  RE_ENQUIRED: 're_enquired',
  SALE: 'sale',
  JUNK: 'junk',
});

export const LEAD_STATUS_INFO = Object.freeze([
  {
    key: LEAD_STATUSES.NEW,
    label: 'Fresh',
    description: 'New enquiry, not worked yet',
    tone: 'sky',
    isOpen: true,
  },
  {
    key: LEAD_STATUSES.FOLLOW_UP,
    label: 'Follow up',
    description: 'Call back later',
    tone: 'lavender',
    isOpen: true,
    needsDate: true,
  },
  {
    key: LEAD_STATUSES.CONTACTED,
    label: 'Contacted',
    description: 'Spoke to the customer',
    tone: 'peach',
    isOpen: true,
  },
  {
    key: LEAD_STATUSES.FUTURE,
    label: 'Future',
    description: 'Buying later',
    tone: 'sun',
    isOpen: true,
    needsDate: true,
  },
  {
    key: LEAD_STATUSES.RE_ENQUIRED,
    label: 'Re-enquired',
    description: 'Enquired again',
    tone: 'neutral',
    isOpen: true,
  },
  {
    key: LEAD_STATUSES.SALE,
    label: 'Sale',
    description: 'Order won, closed',
    tone: 'mint',
    isOpen: false,
    needsSale: true,
  },
  {
    key: LEAD_STATUSES.JUNK,
    label: 'Junk',
    description: 'Closed, reason required',
    tone: 'rose',
    isOpen: false,
    needsReason: true,
  },
  // Retired: not offered in Change status, filters or charts; its label still shows on old records.
  {
    key: LEAD_STATUSES.INTERESTED,
    label: 'Interested',
    description: 'Wants to buy (no longer used)',
    tone: 'peach',
    isOpen: true,
    retired: true,
  },
]);

/** The statuses people can choose now (not retired ones). */
export const ACTIVE_LEAD_STATUSES = Object.freeze(
  LEAD_STATUS_INFO.filter((info) => !info.retired).map((info) => info.key),
);

export const isOpenStatus = (status) => LEAD_STATUS_INFO.find((info) => info.key === status)?.isOpen ?? true;
export const statusInfo = (status) => LEAD_STATUS_INFO.find((info) => info.key === status);

/** What a sale can hold: up to `items` products, each up to `quantity` pieces and `price` rupees. */
/** How long the seller can correct a recorded sale (managers can any time). */
export const SALE_CORRECTION_HOURS = 24;

export const SALE_LIMITS = Object.freeze({ items: 10, quantity: 50, price: 10_000_000, name: 120, size: 60 });

/** Why a lead was closed as Junk. "other" needs a short note. */
export const JUNK_REASONS = Object.freeze([
  { key: 'did_not_enquire', label: 'Did not enquire' },
  { key: 'budget_issue', label: 'Budget issue' },
  { key: 'long_time_mattress', label: 'Long-time mattress' },
  { key: 'not_reachable', label: 'Not reachable (6 calls)' },
  { key: 'other', label: 'Other' },
]);

/** What happened on a call. Only "connected" means the person picked up. */
export const CALL_OUTCOMES = Object.freeze([
  { key: 'connected', label: 'Connected' },
  { key: 'not_answered', label: 'Not answered' },
  { key: 'busy', label: 'Busy' },
  { key: 'switched_off', label: 'Switched off / not reachable' },
  { key: 'wrong_number', label: 'Wrong number' },
]);

/** Call attempts before a lead that never picks up should be closed as Junk ("Not reachable"). */
export const MAX_CALL_ATTEMPTS = 6;

/**
 * Named list filters, shown as tabs on the Leads page. Logic lives in lead.service.js.
 * Every view except HISTORY shows active leads only; HISTORY shows leads imported from before
 * the CRM went live (see `isHistory` in lead.model.js).
 */
export const LEAD_VIEWS = Object.freeze({
  ALL: 'all',
  MINE: 'mine',
  UNASSIGNED: 'unassigned',
  NEW: 'new',
  REENQUIRED: 'reenquired',
  FOLLOW_UPS: 'followups',
  FUTURE: 'future',
  HISTORY: 'history',
});

/** A repeat enquiry keeps a lead in the "Re-enquired" view for this long. */
export const REENQUIRED_WINDOW_DAYS = 7;

/** New, unassigned leads show a "waiting" warning after these many minutes. */
export const WAITING_THRESHOLDS_MINUTES = Object.freeze({ warn: 15, alert: 60 });

/** Counts above this are shown as "10,000+" (exact counts on huge collections are slow). */
export const COUNT_CAP = 10_000;

export const LEAD_LIMITS = Object.freeze({
  name: 100,
  interest: 200,
  city: 60,
  pincode: 10,
  note: 2000,
  junkNote: 300,
  formAnswers: 30,
  formQuestion: 200,
  formAnswer: 500,
  campaignField: 200,
  // Google Ads API lead ids are 224 characters.
  sourceRef: 512,
  bulkIds: 100,
});

/** Time ranges on the Lead dashboard (modules/lead/lead-dashboard.service.js). */
export const DASHBOARD_RANGES = Object.freeze(['today', '7d', '30d', '90d']);
