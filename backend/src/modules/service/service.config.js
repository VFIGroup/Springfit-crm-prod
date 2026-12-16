/** Everything the Account management pages need to label things (GET /service/config). */
import { LEAD_BRANDS } from '#constants/leads.js';
import { Dealer } from '#modules/visit/dealer.model.js';
import { escapeRegex } from '#utils/string.js';
import {
  CLAIM_DECISION_INFO,
  CLAIM_ISSUES,
  CLAIM_OUTCOMES,
  CLAIM_STATUS_INFO,
  CUSTOMER_IMPORT_MAX_ROWS,
  CUSTOMER_SOURCES,
  IMPORT_CHUNK_ROWS,
  INSPECTION_MODES,
  MAX_ATTACHMENTS,
  MAX_SERVICE_FILE_BYTES,
  MAX_WARRANTY_MONTHS,
  ORDER_FLAGS,
  ORDER_ITEM_STATES,
  PRODUCT_CATEGORIES,
  TICKET_CALL_OUTCOMES,
  TICKET_CATEGORIES,
  TICKET_CHANNELS,
  TICKET_PRIORITIES,
  TICKET_RESOLUTIONS,
  PAYMENT_MODES,
  PICKUP_PARTNERS,
  TICKET_SOLUTIONS,
  TICKET_SOURCES,
  TICKET_STATUS_GROUPS,
  TICKET_STATUS_INFO,
  VOID_REASONS,
  WARRANTY_CHANNELS,
  WARRANTY_EXPIRING_DAYS,
  WARRANTY_STATES,
} from '#constants/service.js';

export function getServiceConfig() {
  return {
    brands: LEAD_BRANDS,
    customerSources: CUSTOMER_SOURCES,
    productCategories: PRODUCT_CATEGORIES,
    warrantyStates: WARRANTY_STATES,
    warrantyChannels: WARRANTY_CHANNELS,
    ticketCategories: TICKET_CATEGORIES,
    ticketChannels: TICKET_CHANNELS,
    ticketPriorities: TICKET_PRIORITIES,
    ticketStatuses: TICKET_STATUS_INFO,
    ticketStatusGroups: TICKET_STATUS_GROUPS,
    ticketSources: TICKET_SOURCES,
    ticketSolutions: TICKET_SOLUTIONS,
    pickupPartners: PICKUP_PARTNERS,
    paymentModes: PAYMENT_MODES,
    ticketResolutions: TICKET_RESOLUTIONS,
    ticketCallOutcomes: TICKET_CALL_OUTCOMES,
    claimStatuses: CLAIM_STATUS_INFO,
    claimIssues: CLAIM_ISSUES,
    claimDecisions: CLAIM_DECISION_INFO,
    claimOutcomes: CLAIM_OUTCOMES,
    inspectionModes: INSPECTION_MODES,
    voidReasons: VOID_REASONS,
    orderItemStates: ORDER_ITEM_STATES,
    orderFlags: ORDER_FLAGS,
    limits: {
      maxFileBytes: MAX_SERVICE_FILE_BYTES,
      maxAttachments: MAX_ATTACHMENTS,
      maxWarrantyMonths: MAX_WARRANTY_MONTHS,
      expiringDays: WARRANTY_EXPIRING_DAYS,
      importMaxRows: CUSTOMER_IMPORT_MAX_ROWS,
      importChunkRows: IMPORT_CHUNK_ROWS,
    },
  };
}

/** Up to 20 dealer shops matching a name, code or city: { id, name, code, city }. No contacts. */
export async function findShops(q) {
  const text = String(q ?? '').trim();
  const filter = { status: { $ne: 'inactive' } };
  if (text) {
    const pattern = new RegExp(escapeRegex(text), 'i');
    filter.$or = [{ name: pattern }, { code: pattern }, { city: pattern }];
  }
  const dealers = await Dealer.find(filter).select('name code city').sort({ name: 1 }).limit(20).lean();
  return dealers.map((dealer) => ({
    id: String(dealer._id),
    name: dealer.name,
    code: dealer.code,
    city: dealer.city,
  }));
}
