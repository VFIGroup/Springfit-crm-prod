/**
 * WhatsApp marketing consent and the do-not-contact (suppression) list.
 *
 * Rules:
 *   - Everyone starts as Unknown. Leads, customers, WhatsApp chats and imports never opt anyone in.
 *   - Opting in needs a source, a purpose and evidence (what the person agreed to, and how).
 *   - Someone who opted out can only be opted in again on purpose: the request must say
 *     confirmResubscribe, with at least AUDIENCE_LIMITS.resubscribeEvidence characters of evidence.
 *     An opt-out can't be quietly turned back into Unknown either.
 *   - The do-not-contact list is separate from consent: a suppressed number is never eligible, even
 *     when opted in. Lifting suppression doesn't opt anyone in.
 *   - Every change is a record in AudienceConsentEvent (never changed or removed) and in the audit log.
 *   - A customer's own STOP on WhatsApp (optOutByPhone) opts them out at once, for that brand. Nothing
 *     they send opts them back in, and a change staff were saving at that moment never undoes it.
 */
import { LEAD_BRAND_KEYS } from '#constants/leads.js';
import { AUDIT_ACTIONS } from '#modules/audit/audit-log.model.js';
import { recordAudit } from '#modules/audit/audit.service.js';
import { User } from '#modules/user/user.model.js';
import { logger } from '#config/logger.js';
import { ApiError } from '#utils/api-error.js';
import { phoneFields } from '#utils/contact.js';
import { normalizePhone } from '#utils/phone.js';
import { paginationMeta, skipFor } from '#utils/pagination.js';
import { andFilters, audienceScopeFilter } from './audience.access.js';
import { AUDIENCE_LIMITS as LIMITS, CONSENT_STATUSES } from './audience.constants.js';
import { AudienceConsentEvent, AudienceContact } from './audience.model.js';
import { oid, searchFilter } from './audience.query.js';
import { toContactDTOs } from './audience.serializer.js';
import { isMobileNumber, syncPhones } from './audience.sync.js';
import { isOptOutText, replyTextOf } from './opt-out.keywords.js';

const idOf = (value) => (value ? String(value._id ?? value) : null);
const DUPLICATE_KEY = 11000;

async function scopedContacts(actor, contactIds, select) {
  const contacts = await AudienceContact.find(
    andFilters({ _id: { $in: contactIds.map(oid) } }, audienceScopeFilter(actor)),
  )
    .select(select)
    .lean();
  if (contacts.length === 0) throw ApiError.notFound('Contact not found');
  return contacts;
}

/**
 * Sets WhatsApp consent on picked contacts. Returns { changed, unchanged, stillSuppressed }.
 * Throws 409 RESUBSCRIBE_CONFIRM_NEEDED when an opted-out contact would be opted in without the
 * explicit confirmation.
 */
export async function setConsent(actor, body, requestInfo) {
  const { status, source, purpose = null, evidence = null, confirmResubscribe = false } = body;
  const contacts = await scopedContacts(actor, body.contactIds, 'brand consent suppression');
  let changing = contacts.filter((contact) => (contact.consent?.status ?? 'unknown') !== status);
  const optedOut = changing.filter((contact) => contact.consent?.status === CONSENT_STATUSES.OPTED_OUT);

  if (status === CONSENT_STATUSES.OPTED_IN) {
    if (!purpose || !evidence) {
      throw ApiError.badRequest('Say what they agreed to (purpose) and how you know (evidence)', {
        code: 'CONSENT_EVIDENCE_REQUIRED',
      });
    }
    if (optedOut.length && (!confirmResubscribe || evidence.length < LIMITS.resubscribeEvidence)) {
      throw ApiError.conflict(
        `${optedOut.length} of these contacts opted out. Opting them back in needs their new, clear ` +
          `agreement: confirm it and describe the evidence (at least ${LIMITS.resubscribeEvidence} characters).`,
        { code: 'RESUBSCRIBE_CONFIRM_NEEDED', details: { optedOut: optedOut.length } },
      );
    }
  }
  if (status === CONSENT_STATUSES.UNKNOWN && optedOut.length) {
    throw ApiError.badRequest('An opt-out stays until the person opts in again', { code: 'OPT_OUT_LOCKED' });
  }

  const now = new Date();
  if (changing.length) {
    const set = {
      'consent.status': status,
      'consent.source': source,
      'consent.purpose': purpose,
      'consent.evidence': evidence,
      'consent.at': now,
      'consent.by': actor.id,
    };
    if (status === CONSENT_STATUSES.OPTED_OUT) set['consent.optedOutAt'] = now;
    // Only contacts still as they were read: someone who opted out (a STOP) in between keeps that,
    // and someone already opted out changes only if no newer opt-out came in.
    await AudienceContact.bulkWrite(
      changing.map((contact) => ({
        updateOne: {
          filter: {
            _id: contact._id,
            ...(status !== CONSENT_STATUSES.OPTED_OUT &&
              (contact.consent?.status === CONSENT_STATUSES.OPTED_OUT
                ? { 'consent.at': contact.consent.at ?? null }
                : { 'consent.status': { $ne: CONSENT_STATUSES.OPTED_OUT } })),
          },
          update: { $set: set },
          timestamps: false,
        },
      })),
      { ordered: false },
    );
    const done = new Set(
      (
        await AudienceContact.find({
          _id: { $in: changing.map((contact) => contact._id) },
          'consent.status': status,
          'consent.at': now,
        })
          .select('_id')
          .lean()
      ).map((contact) => String(contact._id)),
    );
    changing = changing.filter((contact) => done.has(String(contact._id)));
  }
  if (changing.length) {
    await AudienceConsentEvent.insertMany(
      changing.map((contact) => ({
        contact: contact._id,
        brand: contact.brand,
        kind: 'consent',
        from: contact.consent?.status ?? 'unknown',
        to: status,
        source,
        purpose,
        evidence,
        by: actor.id,
        at: now,
      })),
    );
    await recordAudit({
      actor,
      action: AUDIT_ACTIONS.AUDIENCE_CONSENT_UPDATE,
      target: changing.length === 1 ? { type: 'audience_contact', id: changing[0]._id } : undefined,
      changes: {
        to: status,
        source,
        contacts: changing.length,
        resubscribed: status === CONSENT_STATUSES.OPTED_IN ? optedOut.length : 0,
      },
      requestInfo,
    });
  }
  return {
    changed: changing.length,
    unchanged: contacts.length - changing.length,
    stillSuppressed: changing.filter((contact) => contact.suppression?.active).length,
  };
}

/** The numbers in a pasted list or file, normalised: { valid: [{ e164, row }], invalid: [...] }. */
function readPhones(phones, defaultCountry) {
  const valid = [];
  const invalid = [];
  const seen = new Set();
  phones.forEach((raw, index) => {
    const e164 = normalizePhone(raw, defaultCountry);
    if (!e164) invalid.push({ row: index + 1, value: String(raw).slice(0, 40) });
    else if (!seen.has(e164)) {
      seen.add(e164);
      valid.push({ e164, row: index + 1 });
    }
  });
  return { valid, invalid };
}

/**
 * Puts contacts on the do-not-contact list: picked contacts, or pasted numbers for one brand or
 * every brand. Numbers the CRM doesn't know yet are kept (encrypted) so the block holds when they
 * do come in. Returns { suppressed, already, invalid }.
 */
export async function suppress(actor, body, requestInfo) {
  const { reason, note = null } = body;
  let targets;
  let invalid = [];
  if (body.contactIds) {
    targets = await scopedContacts(actor, body.contactIds, 'brand suppression phoneHash');
  } else {
    const brands = body.brand === 'all' ? LEAD_BRAND_KEYS : [body.brand];
    const read = readPhones(body.phones, body.defaultCountry);
    invalid = read.invalid;
    const now = new Date();
    if (read.valid.length) {
      const writes = [];
      for (const brand of brands) {
        for (const { e164 } of read.valid) {
          const fields = phoneFields(e164);
          writes.push({
            updateOne: {
              filter: { brand, phoneHash: fields.phoneHash },
              update: {
                $setOnInsert: {
                  phoneMasked: fields.phoneMasked,
                  phoneEnc: fields.phoneEnc,
                  whatsappCapable: isMobileNumber(e164),
                  firstSeenAt: now,
                  nameSort: '~',
                },
                $addToSet: { origins: 'suppression' },
              },
              upsert: true,
            },
          });
        }
      }
      await AudienceContact.bulkWrite(writes, { ordered: false });
      // Attach what the CRM knows about these numbers (lead, customer, chat).
      await syncPhones(read.valid.map(({ e164 }) => phoneFields(e164).phoneHash));
    }
    const hashes = read.valid.map(({ e164 }) => phoneFields(e164).phoneHash);
    targets = hashes.length
      ? await AudienceContact.find({ brand: { $in: brands }, phoneHash: { $in: hashes } })
          .select('brand suppression phoneHash')
          .lean()
      : [];
  }

  const fresh = targets.filter((contact) => !contact.suppression?.active);
  const now = new Date();
  if (fresh.length) {
    await AudienceContact.updateMany(
      { _id: { $in: fresh.map((contact) => contact._id) } },
      { $set: { suppression: { active: true, reason, note, at: now, by: actor.id } } },
      { timestamps: false },
    );
    await AudienceConsentEvent.insertMany(
      fresh.map((contact) => ({
        contact: contact._id,
        brand: contact.brand,
        kind: 'suppression',
        from: 'none',
        to: 'added',
        reason,
        note,
        by: actor.id,
        at: now,
      })),
    );
    await recordAudit({
      actor,
      action: AUDIT_ACTIONS.AUDIENCE_SUPPRESSION_UPDATE,
      target: fresh.length === 1 ? { type: 'audience_contact', id: fresh[0]._id } : undefined,
      changes: {
        action: 'added',
        reason,
        contacts: fresh.length,
        by: body.contactIds ? 'selection' : 'numbers',
      },
      requestInfo,
    });
  }
  return { suppressed: fresh.length, already: targets.length - fresh.length, invalid };
}

/** Takes contacts off the do-not-contact list (a note is required). Consent is unchanged. */
export async function liftSuppression(actor, { contactIds, note }, requestInfo) {
  const contacts = await scopedContacts(actor, contactIds, 'brand suppression');
  const lifting = contacts.filter((contact) => contact.suppression?.active);
  const now = new Date();
  if (lifting.length) {
    await AudienceContact.updateMany(
      { _id: { $in: lifting.map((contact) => contact._id) } },
      { $set: { suppression: { active: false, reason: null, note, at: now, by: actor.id } } },
      { timestamps: false },
    );
    await AudienceConsentEvent.insertMany(
      lifting.map((contact) => ({
        contact: contact._id,
        brand: contact.brand,
        kind: 'suppression',
        from: 'added',
        to: 'lifted',
        reason: contact.suppression?.reason ?? null,
        note,
        by: actor.id,
        at: now,
      })),
    );
    await recordAudit({
      actor,
      action: AUDIT_ACTIONS.AUDIENCE_SUPPRESSION_UPDATE,
      target: lifting.length === 1 ? { type: 'audience_contact', id: lifting[0]._id } : undefined,
      changes: { action: 'lifted', contacts: lifting.length, note: note.slice(0, 120) },
      requestInfo,
    });
  }
  return { lifted: lifting.length };
}

/** The do-not-contact list and opted-out contacts. kind: suppressed | opted_out | all. */
export async function listSuppression(actor, query) {
  const kinds = {
    suppressed: { 'suppression.active': true },
    opted_out: { 'consent.status': CONSENT_STATUSES.OPTED_OUT },
    all: { $or: [{ 'suppression.active': true }, { 'consent.status': CONSENT_STATUSES.OPTED_OUT }] },
  };
  const filter = andFilters(
    kinds[query.kind ?? 'all'],
    query.brand ? { brand: query.brand } : {},
    query.q ? searchFilter(query.q) : {},
    audienceScopeFilter(actor),
  );
  const [contacts, total] = await Promise.all([
    AudienceContact.find(filter)
      .sort({ 'suppression.at': -1, 'consent.at': -1, _id: -1 })
      .skip(skipFor(query))
      .limit(query.limit)
      .lean(),
    AudienceContact.countDocuments(filter),
  ]);
  const people = await User.find({
    _id: {
      $in: contacts.flatMap((contact) => [contact.suppression?.by, contact.consent?.by]).filter(Boolean),
    },
  })
    .select('name')
    .lean();
  const names = new Map(people.map((person) => [String(person._id), person.name]));
  const dtos = await toContactDTOs(contacts);
  return {
    entries: dtos.map((dto, index) => {
      const contact = contacts[index];
      return {
        ...dto,
        suppression: contact.suppression?.active
          ? {
              active: true,
              reason: contact.suppression.reason,
              note: contact.suppression.note,
              at: contact.suppression.at,
              by: names.get(String(contact.suppression.by)) ?? null,
            }
          : { active: false },
        consentBy: contact.consent?.by ? (names.get(String(contact.consent.by)) ?? null) : null,
      };
    }),
    pagination: paginationMeta(query, total),
  };
}

/** A contact's consent and suppression history, newest first. */
export async function consentHistory(contactId) {
  const events = await AudienceConsentEvent.find({ contact: contactId }).sort({ at: -1 }).limit(100).lean();
  const people = await User.find({ _id: { $in: events.map((event) => event.by).filter(Boolean) } })
    .select('name')
    .lean();
  const names = new Map(people.map((person) => [String(person._id), person.name]));
  return events.map((event) => ({
    id: idOf(event),
    kind: event.kind,
    from: event.from,
    to: event.to,
    source: event.source,
    purpose: event.purpose,
    evidence: event.evidence,
    reason: event.reason,
    note: event.note,
    by: event.by ? (names.get(String(event.by)) ?? 'Someone') : 'System',
    at: event.at,
  }));
}

/**
 * A customer's own opt-out for one brand, by phone number: a STOP message (whatsapp_stop) or
 * WhatsApp telling us they turned marketing messages off (whatsapp_preference). Creates the contact
 * if the audience doesn't have it yet. The opt-out itself is written first, in one step, so a
 * campaign checking a moment later already sees it; the history and the audit entry follow.
 *
 * Handled once per WhatsApp message (`waMessageId`): the same webhook again changes nothing, even
 * after the person has since agreed again. Returns { changed, duplicate, contactId }.
 */
export async function optOutByPhone({
  brand,
  e164 = null,
  phoneHash = null,
  source = 'whatsapp_stop',
  evidence = null,
  waMessageId = null,
  ref = null,
  by = null,
  at = new Date(),
}) {
  if (waMessageId && (await AudienceConsentEvent.exists({ waMessageId }))) {
    return { changed: false, duplicate: true, contactId: null };
  }
  const fields = e164 ? phoneFields(e164) : null;
  const hash = fields?.phoneHash ?? phoneHash;
  const consent = {
    'consent.status': CONSENT_STATUSES.OPTED_OUT,
    'consent.source': source,
    'consent.purpose': null,
    'consent.evidence': evidence?.slice(0, LIMITS.evidence) ?? null,
    'consent.at': at,
    'consent.by': by,
    'consent.optedOutAt': at,
  };
  let before = await AudienceContact.findOneAndUpdate(
    { brand, phoneHash: hash, 'consent.status': { $ne: CONSENT_STATUSES.OPTED_OUT } },
    { $set: consent },
    { returnDocument: 'before', timestamps: false },
  ).lean();
  let changed = Boolean(before);
  if (!before && fields) {
    const now = new Date();
    try {
      const result = await AudienceContact.updateOne(
        { brand, phoneHash: hash },
        {
          $setOnInsert: {
            phoneMasked: fields.phoneMasked,
            phoneEnc: fields.phoneEnc,
            whatsappCapable: isMobileNumber(e164),
            firstSeenAt: now,
            nameSort: '~',
            ...consent,
          },
        },
        { upsert: true },
      );
      changed = result.upsertedCount === 1;
    } catch (error) {
      if (error.code !== DUPLICATE_KEY) throw error;
      // Added by the sync at the same moment: opt that one out.
      before = await AudienceContact.findOneAndUpdate(
        { brand, phoneHash: hash, 'consent.status': { $ne: CONSENT_STATUSES.OPTED_OUT } },
        { $set: consent },
        { returnDocument: 'before', timestamps: false },
      ).lean();
      changed = Boolean(before);
    }
  }
  const contact = await AudienceContact.findOne({ brand, phoneHash: hash }).select('_id').lean();
  if (!contact) return { changed: false, duplicate: false, contactId: null };

  try {
    await AudienceConsentEvent.create({
      contact: contact._id,
      brand,
      kind: 'consent',
      // Already opted out: kept as evidence that they asked again.
      from: changed ? (before?.consent?.status ?? 'unknown') : CONSENT_STATUSES.OPTED_OUT,
      to: CONSENT_STATUSES.OPTED_OUT,
      source,
      evidence: consent['consent.evidence'],
      waMessageId,
      ref,
      by,
      at,
    });
  } catch (error) {
    if (error.code === DUPLICATE_KEY) return { changed, duplicate: true, contactId: idOf(contact) };
    throw error;
  }
  await recordAudit({
    actor: null,
    action: AUDIT_ACTIONS.AUDIENCE_CONSENT_UPDATE,
    target: { type: 'audience_contact', id: contact._id },
    changes: { to: CONSENT_STATUSES.OPTED_OUT, source, brand, contacts: 1, alreadyOptedOut: !changed },
  });
  // What the CRM knows about them (lead, customer, chat). Never needed for the opt-out to hold.
  if (changed && !before) {
    await syncPhones([hash]).catch((error) =>
      logger.warn({ err: error }, 'Opted-out contact not linked to the CRM yet (the next sync does it)'),
    );
  }
  return { changed, duplicate: false, contactId: idOf(contact) };
}

/** A webhook message that asks to stop -> opted out for the brand. Null when it isn't one. */
export async function optOutFromMessage({ brand, e164, message, at = new Date() }) {
  const text = replyTextOf(message);
  if (!isOptOutText(text)) return null;
  return optOutByPhone({
    brand,
    e164,
    source: 'whatsapp_stop',
    evidence: `WhatsApp message: “${text.trim().slice(0, 100)}”`,
    waMessageId: String(message.id).slice(0, 256),
    at,
  });
}

/** Why this brand may not send marketing to this number, or null. For chats and template sends. */
export async function marketingBlock({ brand, phoneHash }) {
  const contact = await AudienceContact.findOne({ brand, phoneHash })
    .select('consent.status suppression.active')
    .lean();
  if (contact?.suppression?.active) {
    return {
      reason: 'suppressed',
      message: 'This person is on the do-not-contact list, so marketing templates can’t be sent to them.',
    };
  }
  if (contact?.consent?.status === CONSENT_STATUSES.OPTED_OUT) {
    return {
      reason: 'opted_out',
      message:
        'This person opted out of marketing messages, so marketing templates can’t be sent to them. Replies and utility templates still work.',
    };
  }
  return null;
}
