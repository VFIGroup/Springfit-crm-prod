/**
 * Visit management vocabulary: dealers, beat plans and field visits. The frontend reads the
 * labels from GET /visits/config, so they only live here.
 */

/** Springfit dealers are partners; exclusive partners sell only our brands. */
export const DEALER_TYPES = Object.freeze({ PARTNER: 'partner', EXCLUSIVE: 'exclusive' });
export const DEALER_TYPE_INFO = Object.freeze([
  { key: DEALER_TYPES.PARTNER, label: 'Partner', tone: 'sky' },
  { key: DEALER_TYPES.EXCLUSIVE, label: 'Exclusive partner', tone: 'lavender' },
]);

export const DEALER_STATUSES = Object.freeze({
  PROSPECT: 'prospect',
  ACTIVE: 'active',
  INACTIVE: 'inactive',
});
export const DEALER_STATUS_INFO = Object.freeze([
  { key: DEALER_STATUSES.ACTIVE, label: 'Active', tone: 'mint' },
  { key: DEALER_STATUSES.PROSPECT, label: 'New shop', tone: 'sky' },
  { key: DEALER_STATUSES.INACTIVE, label: 'Inactive', tone: 'neutral' },
]);

/** Dealer list orders; a leading "-" reverses one ("-lastVisit" = most recently visited first). */
export const DEALER_SORT_FIELDS = Object.freeze({
  name: { name: 1 },
  code: { code: 1 },
  city: { city: 1, name: 1 },
  lastVisit: { lastVisitAt: 1, name: 1 },
});
export const DEALER_SORTS = Object.freeze(Object.keys(DEALER_SORT_FIELDS).flatMap((key) => [key, `-${key}`]));

/** How a dealer's saved location was set. */
export const LOCATION_SOURCES = Object.freeze({
  MANUAL: 'manual', // typed or picked on the map in the office
  FIELD: 'field', // the executive stood at the shop and added it
  CHECK_IN: 'check_in', // taken from the first check-in at a shop that had no location
  IMPORT: 'import',
  // A rough spot worked out from the address (its PIN code area or locality), usually 1-3 km off.
  // It puts the shop on the map; the first check-in replaces it with the exact spot.
  ADDRESS: 'address',
});

export const VISIT_FREQUENCIES = Object.freeze(['weekly', 'fortnightly', 'monthly']);

export const VISIT_STATUSES = Object.freeze({
  PLANNED: 'planned',
  IN_PROGRESS: 'in_progress',
  COMPLETED: 'completed',
  MISSED: 'missed',
  CANCELLED: 'cancelled',
});
export const VISIT_STATUS_INFO = Object.freeze([
  { key: VISIT_STATUSES.PLANNED, label: 'Planned', tone: 'sky' },
  { key: VISIT_STATUSES.IN_PROGRESS, label: 'At the shop', tone: 'sun' },
  { key: VISIT_STATUSES.COMPLETED, label: 'Done', tone: 'mint' },
  { key: VISIT_STATUSES.MISSED, label: 'Missed', tone: 'rose' },
  { key: VISIT_STATUSES.CANCELLED, label: 'Cancelled', tone: 'neutral' },
]);

// plan: made by an approved beat plan; manual: added by hand; travel_plan: from an uploaded Excel
// travel plan; ticket: an inspection visit the service team sent from a ticket.
export const VISIT_SOURCES = Object.freeze({
  PLAN: 'plan',
  MANUAL: 'manual',
  TRAVEL_PLAN: 'travel_plan',
  TICKET: 'ticket',
});

/** A visit to a shop (dealer or new store), or to a customer's home to check a ticket's issue. */
export const VISIT_KINDS = Object.freeze({ SHOP: 'shop', TICKET: 'ticket' });

/** What the field executive found at the customer's place. */
export const INSPECTION_OUTCOMES = Object.freeze([
  { key: 'confirmed', label: 'Issue confirmed', tone: 'rose' },
  { key: 'not_found', label: 'No issue found', tone: 'mint' },
  { key: 'not_available', label: 'Customer not available', tone: 'sun' },
  { key: 'other', label: 'Other', tone: 'neutral' },
]);
export const INSPECTION_OUTCOME_KEYS = Object.freeze(INSPECTION_OUTCOMES.map((outcome) => outcome.key));

/** An uploaded travel plan stays "active" until a manager withdraws it (cancelling its planned visits). */
export const TRAVEL_PLAN_STATUSES = Object.freeze({ ACTIVE: 'active', WITHDRAWN: 'withdrawn' });
/** Visits can be scheduled up to this many days ahead (by hand or from a travel plan). */
export const SCHEDULE_AHEAD_DAYS = 90;

/** Limits for one travel-plan upload. */
export const TRAVEL_PLAN_LIMITS = Object.freeze({
  files: 20,
  sheetsPerFile: 30,
  rowsPerSheet: 500,
  cellsPerRow: 60,
  plans: 50,
  visitsPerPlan: 400,
  visits: 3000,
});

export const VISIT_PURPOSES = Object.freeze([
  { key: 'routine', label: 'Routine visit' },
  { key: 'new_shop', label: 'New shop' },
  { key: 'order', label: 'Collect an order' },
  { key: 'display', label: 'Display and stock check' },
  { key: 'payment', label: 'Payment follow-up' },
  { key: 'complaint', label: 'Complaint or service' },
]);
export const VISIT_PURPOSE_KEYS = Object.freeze(VISIT_PURPOSES.map((purpose) => purpose.key));

/** Beat plans repeat weekly. Index 0 is Monday. */
export const WEEKDAYS = Object.freeze(['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun']);
export const WEEKDAY_INFO = Object.freeze([
  { key: 'mon', label: 'Monday', short: 'Mon' },
  { key: 'tue', label: 'Tuesday', short: 'Tue' },
  { key: 'wed', label: 'Wednesday', short: 'Wed' },
  { key: 'thu', label: 'Thursday', short: 'Thu' },
  { key: 'fri', label: 'Friday', short: 'Fri' },
  { key: 'sat', label: 'Saturday', short: 'Sat' },
  { key: 'sun', label: 'Sunday', short: 'Sun' },
]);

export const BEAT_PLAN_STATUSES = Object.freeze({
  DRAFT: 'draft',
  PENDING: 'pending',
  ACTIVE: 'active',
  REJECTED: 'rejected',
  SUPERSEDED: 'superseded',
});
export const BEAT_PLAN_STATUS_INFO = Object.freeze([
  { key: BEAT_PLAN_STATUSES.DRAFT, label: 'Draft', tone: 'neutral' },
  { key: BEAT_PLAN_STATUSES.PENDING, label: 'Waiting for approval', tone: 'sun' },
  { key: BEAT_PLAN_STATUSES.ACTIVE, label: 'Active', tone: 'mint' },
  { key: BEAT_PLAN_STATUSES.REJECTED, label: 'Sent back', tone: 'rose' },
  { key: BEAT_PLAN_STATUSES.SUPERSEDED, label: 'Replaced', tone: 'neutral' },
]);

/** Planned visits are created this many days ahead (today included), so calendars show the week. */
export const PLAN_DAYS_AHEAD = 7;

/** Most shops one day of a beat plan can hold. */
export const MAX_STOPS_PER_DAY = 40;

export const VISIT_SETTINGS_DEFAULTS = Object.freeze({
  // A check-in further than this from the shop's saved location is flagged for the manager.
  checkInRadiusM: 200,
  // A visit shorter than this is flagged as "short".
  shortVisitMinutes: 5,
});

/** GPS readings less accurate than this are not used for distance or to save a shop's location. */
export const MAX_USABLE_ACCURACY_M = 150;

/** Location points are kept this long, then deleted automatically. */
export const LOCATION_KEEP_DAYS = 90;

/** Biggest check-in photo accepted (the app shrinks photos to about 150 KB before sending). */
export const MAX_PHOTO_BYTES = 4 * 1024 * 1024;
