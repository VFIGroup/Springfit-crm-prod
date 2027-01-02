/**
 * The ONLY way a lead leaves the server. Fields are whitelisted, so anything added to the model
 * later stays private until it is added here on purpose.
 *
 * Contact details: viewers with `lead.phone.view` get the decrypted phone and email; everyone else
 * gets the masked copies stored on the lead. Decryption only happens for viewers who are allowed
 * to see the full value.
 */
import { LEAD_DESKS, isOnIvrDesk } from '#constants/leads.js';
import { PERMISSIONS } from '#constants/permissions.js';
import { hasPermission } from '#utils/access-control.js';
import { decryptField } from '#utils/field-encryption.js';
import { formatPhone } from '#utils/phone.js';

const idOf = (value) => (value ? String(value._id ?? value) : null);

/** `{ id, name }` for a populated reference, `{ id }` if not populated, null if empty. */
function ref(value) {
  if (!value) return null;
  const result = { id: idOf(value) };
  if (value.name) result.name = value.name;
  return result;
}

export function canSeeFullContact(viewer) {
  return hasPermission(viewer, PERMISSIONS.LEAD_PHONE_VIEW);
}

/**
 * @param {object} lead     A lead document or lean object (assignedTo/team/region may be populated)
 * @param {object} viewer   req.user
 * @param {{ detail?: boolean }} [options]  detail adds form answers and full campaign info
 */
export function toLeadDTO(lead, viewer, { detail = false } = {}) {
  const full = canSeeFullContact(viewer);
  const dto = {
    id: idOf(lead),
    name: lead.name,
    phone: full ? formatPhone(decryptField(lead.phoneEnc)) : lead.phoneMasked,
    email: lead.emailEnc ? (full ? decryptField(lead.emailEnc) : lead.emailMasked) : null,
    contactMasked: !full,
    brand: lead.brand,
    leadType: lead.leadType ?? 'retail',
    interest: lead.interest || '',
    city: lead.city || '',
    pincode: lead.pincode || '',
    source: lead.source,
    campaign: lead.campaign
      ? detail
        ? { ...(lead.campaign.toObject?.() ?? lead.campaign) }
        : { name: lead.campaign.name ?? null, formName: lead.campaign.formName ?? null }
      : null,
    receivedAt: lead.receivedAt,
    status: lead.status,
    isOpen: lead.isOpen,
    nextFollowUpAt: lead.nextFollowUpAt ?? null,
    callAttempts: lead.callAttempts ?? 0,
    lastCallAt: lead.lastCallAt ?? null,
    lastCallOutcome: lead.lastCallOutcome ?? null,
    assignedTo: ref(lead.assignedTo),
    team: ref(lead.team),
    region: ref(lead.region),
    assignedAt: lead.assignedAt ?? null,
    enquiryCount: lead.enquiryCount ?? 1,
    lastEnquiryAt: lead.lastEnquiryAt ?? lead.receivedAt,
    isHistory: lead.isHistory === true,
    desk: isOnIvrDesk(lead) ? LEAD_DESKS.IVR : null,
    handedOverAt: lead.handedOverAt ?? null,
    handedOverBy: ref(lead.handedOverBy),
    ivrHandover: lead.ivrHandover ?? null,
    ivrCallCount: lead.ivrCallCount ?? 0,
    lastIvrCall: lead.lastIvrCall?.at
      ? {
          status: lead.lastIvrCall.status,
          at: lead.lastIvrCall.at,
          // The AI answered it, and whether the customer asked for a call back. docs/ai-calls.md
          ...(lead.lastIvrCall.byAi && { byAi: true, callback: Boolean(lead.lastIvrCall.callback) }),
        }
      : null,
    // Another open lead of this brand has the same email (lead-owner.js): probably the same person.
    duplicateOf: idOf(lead.duplicateOf),
    // What was sold (lead-sale.service.js) and the Customer the buyer became.
    sale: lead.sale
      ? {
          items: (lead.sale.items ?? []).map(({ product, name, size, quantity, unitPrice }) => ({
            productId: idOf(product),
            name,
            size: size || '',
            quantity,
            unitPrice,
          })),
          total: lead.sale.total,
          at: lead.sale.at,
        }
      : null,
    customerId: idOf(lead.customer),
    createdAt: lead.createdAt,
  };

  if (detail) {
    dto.formAnswers = (lead.formAnswers ?? []).map(({ question, answer }) => ({ question, answer }));
    dto.previousLead = idOf(lead.previousLead);
    // The person's other numbers (from merged leads), shown like the main one.
    dto.otherPhones = (lead.altPhones ?? []).map((phone) =>
      full ? formatPhone(decryptField(phone.enc)) : phone.masked,
    );
    dto.createdBy = ref(lead.createdBy);
    dto.assignedBy = ref(lead.assignedBy);
    dto.lastActivityAt = lead.lastActivityAt ?? null;
    dto.statusChangedAt = lead.statusChangedAt ?? null;
    dto.junkReason = lead.junkReason ?? null;
    dto.junkNote = lead.junkNote ?? null;
    dto.closedAt = lead.closedAt ?? null;
    dto.closedBy = ref(lead.closedBy);
  }
  return dto;
}

/** Timeline entry. `data` never holds contact details (see lead-activity.model.js). */
export function toActivityDTO(activity) {
  return {
    id: idOf(activity),
    type: activity.type,
    actor: ref(activity.actor),
    data: activity.data ?? {},
    createdAt: activity.createdAt,
  };
}
