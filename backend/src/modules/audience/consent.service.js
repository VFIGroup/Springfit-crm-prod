/**
 * WhatsApp marketing consent and the do-not-contact (suppression) list.
 *
 * Rules:
 *   - Everyone starts as Unknown. Leads, purchases, WhatsApp chats and contact imports never opt
 *     anyone in, and nobody can opt someone in by hand.
 *   - Opting in (recordOptIn) only comes from the person's own action, with structured evidence
 *     (channel, exact wording and version, reference id, time): a "Yes" on a WhatsApp consent
 *     request, a ticked website or Meta lead form box, or an evidence-checked import that someone
 *     other than the uploader approved.
 *   - An opt-out (STOP, WhatsApp's own "stop marketing", staff recording a request, an opt-out
 *     import) wins at once and stays: only the person's own "Yes" on a request sent after it undoes
 *     it. Forms and imports never do.
 *   - The do-not-contact list is separate from consent: a suppressed number is never eligible, even
 *     when opted in. Lifting suppression doesn't opt anyone in.
 *   - Every change, and every signal that changed nothing, is a record in AudienceConsentEvent
 *     (never changed or removed); changes are also in the audit log.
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
import { AUDIENCE_LIMITS as LIMITS, CONSENT_STATUSES, OPT_IN_SOURCE_KEYS } from './audience.constants.js';
import { AudienceConsentEvent, AudienceContact } from './audience.model.js';
import { exclusionReason, oid, searchFilter } from './audience.query.js';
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
 * Records that picked contacts asked to stop WhatsApp marketing (staff can only opt people OUT:
 * opting in is the person's own action, see recordOptIn). Returns { changed, unchanged }.
 */
export async function setConsent(actor, body, requestInfo) {
  const { status, source, purpose = null, evidence = null } = body;
  if (status !== CONSENT_STATUSES.OPTED_OUT) {
    throw ApiError.badRequest(
      'Consent can’t be recorded by hand. Ask for it on WhatsApp, or import evidence for approval.',
      { code: 'MANUAL_OPT_IN_REMOVED' },
    );
  }
  const contacts = await scopedContacts(actor, body.contactIds, 'brand consent suppression');
  const changing = contacts.filter((contact) => contact.consent?.status !== CONSENT_STATUSES.OPTED_OUT);
  const now = new Date();
  if (changing.length) {
    await AudienceContact.updateMany(
      {
        _id: { $in: changing.map((contact) => contact._id) },
        'consent.status': { $ne: CONSENT_STATUSES.OPTED_OUT },
      },
      {
        $set: {
          'consent.status': status,
          'consent.source': source,
          'consent.purpose': purpose,
          'consent.evidence': evidence,
          'consent.channel': null,
          'consent.wording': null,
          'consent.wordingVersion': null,
          'consent.reference': null,
          'consent.capturedAt': now,
          'consent.at': now,
          'consent.by': actor.id,
          'consent.optedOutAt': now,
        },
      },
      { timestamps: false },
    );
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
        capturedAt: now,
        by: actor.id,
        at: now,
      })),
    );
    await recordAudit({
      actor,
      action: AUDIT_ACTIONS.AUDIENCE_CONSENT_UPDATE,
      target: changing.length === 1 ? { type: 'audience_contact', id: changing[0]._id } : undefined,
      changes: { to: status, source, contacts: changing.length },
      requestInfo,
    });
  }
  return { changed: changing.length, unchanged: contacts.length - changing.length };
}

const RESUBSCRIBE_SOURCES = new Set(['whatsapp_button']);

/**
 * The person agreed to WhatsApp marketing from a brand, with structured evidence. The only way
 * anyone becomes opted in. Rules:
 *   - an opt-out is final for every source except the person's own "Yes" on a WhatsApp consent
 *     request sent AFTER the opt-out (`resubscribeBefore` = when that request was sent;
 *     whatsapp_button only). Forms, imports and older requests never undo it; the attempt is kept
 *     in the history;
 *   - written in one step that refuses opted-out contacts, so a STOP arriving at the same moment
 *     always wins;
 *   - the do-not-contact list is separate: consent is recorded, the person still isn't messaged.
 *
 * @returns {{ outcome: 'opted_in' | 'reconfirmed' | 'kept_opted_out', contactId }}
 */
export async function recordOptIn({
  brand,
  e164 = null,
  phoneHash = null,
  source,
  channel = source,
  wording = null,
  wordingText = null,
  reference,
  capturedAt = new Date(),
  evidence = null,
  waMessageId = null,
  ref = null,
  by = null,
  resubscribeBefore = null,
  audit = true,
}) {
  if (!OPT_IN_SOURCE_KEYS.includes(source)) throw new Error(`Not an opt-in source: ${source}`);
  if (!reference) throw new Error('An opt-in needs a reference');
  const fields = e164 ? phoneFields(e164) : null;
  const hash = fields?.phoneHash ?? phoneHash;
  if (waMessageId && (await AudienceConsentEvent.exists({ waMessageId }))) {
    const known = await AudienceContact.findOne({ brand, phoneHash: hash }).select('_id').lean();
    return { outcome: 'duplicate', contactId: idOf(known) };
  }
  const now = new Date();
  const text = wordingText ?? wording?.text ?? null;
  const set = {
    'consent.status': CONSENT_STATUSES.OPTED_IN,
    'consent.source': source,
    'consent.purpose': 'WhatsApp marketing',
    'consent.evidence': evidence?.slice(0, LIMITS.evidence) ?? null,
    'consent.channel': channel,
    'consent.wording': wording?._id ?? null,
    'consent.wordingVersion': wording?.version ?? null,
    'consent.reference': String(reference).slice(0, 300),
    'consent.capturedAt': capturedAt,
    'consent.at': now,
    'consent.by': by,
  };
  // Re-subscribing: only the person's own "Yes" on a request sent after their opt-out.
  const resubscribe = RESUBSCRIBE_SOURCES.has(source) && resubscribeBefore instanceof Date;
  const notOptedOut = { 'consent.status': { $ne: CONSENT_STATUSES.OPTED_OUT } };
  const filter = resubscribe
    ? { $or: [notOptedOut, { 'consent.optedOutAt': { $lt: resubscribeBefore } }] }
    : notOptedOut;

  let before = await AudienceContact.findOneAndUpdate(
    { brand, phoneHash: hash, ...filter },
    { $set: set },
    { returnDocument: 'before', timestamps: false },
  ).lean();
  let created = false;
  if (!before && fields) {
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
            ...set,
          },
        },
        { upsert: true },
      );
      created = result.upsertedCount === 1;
    } catch (error) {
      if (error.code !== DUPLICATE_KEY) throw error;
      before = await AudienceContact.findOneAndUpdate(
        { brand, phoneHash: hash, ...filter },
        { $set: set },
        { returnDocument: 'before', timestamps: false },
      ).lean();
    }
  }
  const contact = await AudienceContact.findOne({ brand, phoneHash: hash })
    .select('_id consent.status')
    .lean();
  if (!contact) return { outcome: 'no_contact', contactId: null };

  const applied = Boolean(before) || created;
  const from = created ? CONSENT_STATUSES.UNKNOWN : (before?.consent?.status ?? CONSENT_STATUSES.OPTED_OUT);
  const outcome = !applied
    ? 'kept_opted_out'
    : from === CONSENT_STATUSES.OPTED_IN
      ? 'reconfirmed'
      : 'opted_in';
  try {
    await AudienceConsentEvent.create({
      contact: contact._id,
      brand,
      kind: 'consent',
      from: applied ? from : CONSENT_STATUSES.OPTED_OUT,
      to: applied ? CONSENT_STATUSES.OPTED_IN : CONSENT_STATUSES.OPTED_OUT,
      source,
      purpose: 'WhatsApp marketing',
      evidence: set['consent.evidence'],
      channel,
      wording: wording?._id ?? null,
      wordingVersion: wording?.version ?? null,
      wordingText: text,
      reference: set['consent.reference'],
      capturedAt,
      waMessageId,
      ref,
      by,
      outcome: applied
        ? null
        : 'opt-in refused: the person opted out (only their own new “Yes” on WhatsApp undoes it)',
      at: now,
    });
  } catch (error) {
    if (error.code === DUPLICATE_KEY) return { outcome: 'duplicate', contactId: idOf(contact) };
    throw error;
  }
  if (audit) {
    await recordAudit({
      actor: null,
      action: AUDIT_ACTIONS.AUDIENCE_CONSENT_UPDATE,
      target: { type: 'audience_contact', id: contact._id },
      changes: {
        to: applied ? CONSENT_STATUSES.OPTED_IN : CONSENT_STATUSES.OPTED_OUT,
        source,
        brand,
        contacts: 1,
        outcome,
      },
    });
  }
  if (created) {
    await syncPhones([hash]).catch((error) =>
      logger.warn({ err: error }, 'Opted-in contact not linked to the CRM yet (the next sync does it)'),
    );
  }
  return { outcome, contactId: idOf(contact) };
}

/**
 * WhatsApp says the person allows marketing messages again (user_preferences "resume"). That is
 * not consent to the brand: noted in the history, nothing else changes.
 */
export async function recordPreferenceResumed({ brand, e164, key, at = new Date() }) {
  const contact = await AudienceContact.findOne({ brand, phoneHash: phoneFields(e164).phoneHash })
    .select('_id consent.status')
    .lean();
  if (!contact) return null;
  const status = contact.consent?.status ?? CONSENT_STATUSES.UNKNOWN;
  try {
    await AudienceConsentEvent.create({
      contact: contact._id,
      brand,
      kind: 'consent',
      from: status,
      to: status,
      source: 'whatsapp_preference',
      evidence: 'WhatsApp: the person resumed marketing messages from this business',
      outcome: 'not consent: WhatsApp will deliver again, but the person hasn’t agreed to marketing',
      waMessageId: key,
      capturedAt: at,
      at: new Date(),
    });
  } catch (error) {
    if (error.code !== DUPLICATE_KEY) throw error;
  }
  return idOf(contact);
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
    channel: event.channel ?? null,
    wordingVersion: event.wordingVersion ?? null,
    wordingText: event.wordingText ?? null,
    reference: event.reference ?? null,
    capturedAt: event.capturedAt ?? null,
    outcome: event.outcome ?? null,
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
  reference = null,
  ref = null,
  by = null,
  at = new Date(),
  capturedAt = at,
  audit = true,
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
    'consent.channel': null,
    'consent.wording': null,
    'consent.wordingVersion': null,
    'consent.reference': reference ?? waMessageId ?? null,
    'consent.capturedAt': capturedAt,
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
  // Already opted out: a newer STOP still moves the opt-out time on, so a consent request sent
  // before it can't be answered "Yes" afterwards (see recordOptIn's resubscribeBefore).
  if (!changed) {
    await AudienceContact.updateOne(
      { _id: contact._id, 'consent.status': CONSENT_STATUSES.OPTED_OUT, 'consent.optedOutAt': { $lt: at } },
      { $set: { 'consent.optedOutAt': at } },
      { timestamps: false },
    );
  }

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
      reference: consent['consent.reference'],
      capturedAt,
      waMessageId,
      ref,
      by,
      at,
    });
  } catch (error) {
    if (error.code === DUPLICATE_KEY) return { changed, duplicate: true, contactId: idOf(contact) };
    throw error;
  }
  if (audit)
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

/**
 * Why this brand may not send marketing to this number, or null when it may: on the do-not-contact
 * list, opted out, not a number that can have WhatsApp, or no valid opt-in (Unknown, or an opt-in
 * without accepted evidence). For staff template sends from a chat; exactly the rule campaigns use
 * (audience.query.js isEligible), with no exceptions.
 * Utility and authentication templates and normal replies are not marketing and are never blocked.
 */
export async function marketingBlock({ brand, phoneHash }) {
  const contact = await AudienceContact.findOne({ brand, phoneHash })
    .select('consent.status consent.source suppression.active whatsappCapable')
    .lean();
  const reason = contact ? exclusionReason(contact) : 'no_consent';
  if (!reason) return null;
  const messages = {
    suppressed: 'This person is on the do-not-contact list, so marketing templates can’t be sent to them.',
    opted_out:
      'This person opted out of marketing messages, so marketing templates can’t be sent to them. Replies and utility templates still work.',
    not_whatsapp:
      'This number can’t receive WhatsApp marketing (it isn’t a mobile number), so marketing templates can’t be sent.',
    no_consent:
      'This person hasn’t agreed to marketing messages from this brand on WhatsApp, so marketing templates can’t be sent. Replies and utility templates still work; you can ask for consent while the chat is open.',
  };
  return { reason, message: messages[reason] };
}
