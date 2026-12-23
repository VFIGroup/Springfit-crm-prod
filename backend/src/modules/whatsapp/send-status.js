/**
 * Can the CRM send from each WhatsApp number? See docs/whatsapp.md → "Sending status".
 *
 * Replaces the old send check (a message with no recipient, posted every 30 minutes). That check
 * was unreliable: Meta's "the parameter to is required" (code 100) only says the request was
 * incomplete, not that a real message would be taken, and its answer lived in memory, so every
 * restart started from "can send".
 *
 * Now:
 *   - Each number has a stored status, tied to its sending profile's fingerprint:
 *       unverified  nothing proves sending works with this profile yet (also after any change)
 *       verified    Meta accepted a real message with this profile
 *       refused     Meta refused a message for authorization (e.g. 10 / 2593181; cause not claimed)
 *       blocked     Meta says the number or its account can't send (health BLOCKED, account
 *                   errors, or a customer-service reply refused for payment)
 *   - Only real sends verify a number. Health status (a read-only GET) can only block it:
 *     numbers have shown AVAILABLE while every send was refused.
 *   - Errors about one recipient or one template never change the number's status.
 *   - No valid payment method (141006, 131042) restricts only business-initiated messages
 *     (templates): Meta still delivers customer-service replies inside the 24-hour window, within
 *     the number's free monthly allowance. A health check whose only blocking errors are payment
 *     ones, or a refused template, sets that restriction instead of blocking the number. A
 *     customer-service reply Meta refuses for payment (allowance used up) blocks the number. Any
 *     other blocking error blocks the number, whatever else is listed with it. While restricted,
 *     AI replies are not allowed (the allowance is shared with every app on the number).
 *   - AI auto-replies need a verified number AND a Developer's explicit activation for its current
 *     profile. A refusal, a block or a profile change clears the activation; a successful staff
 *     send never sets it.
 *   - Each brand has an emergency switch (stored, no restart) that stops every send at once.
 *   - Meta's Conversation Routing (several apps on one number, one owner per chat): a send refused
 *     because another app owns the chat (131070) is about that chat, not the number. It and any
 *     standby or handover webhook are kept as routing signs, which clear the AI activation.
 */
import { config } from '#config/env.js';
import { logger } from '#config/logger.js';
import { LEAD_BRANDS, LEAD_BRAND_KEYS } from '#constants/leads.js';
import { AUDIT_ACTIONS } from '#modules/audit/audit-log.model.js';
import { recordAudit } from '#modules/audit/audit.service.js';
import { graphGet, MetaGraphError } from '#modules/integration/meta/meta.graph.js';
import { ApiError } from '#utils/api-error.js';
import {
  globalIssues,
  isDeniedNumber,
  numberFingerprint,
  profileFor,
  SENDING_MODES,
  sendingCredentials,
  sendingProfiles,
  standbyLeadsAllowed,
} from './sending-profile.js';
import {
  NUMBER_SEND_STATUSES,
  PAYMENT_ERROR_CODES,
  UNHANDLED_REASONS,
  WhatsAppBrandSending,
  WhatsAppNumberStatus,
  WhatsAppUnhandledEvent,
} from './send-status.model.js';
import { WhatsAppMessage } from './whatsapp.model.js';

export { NUMBER_SEND_STATUSES };
const STATUS = NUMBER_SEND_STATUSES;
const HEALTH_EVERY_MS = 30 * 60 * 1000;
const DAY = 24 * 60 * 60 * 1000;

const brandLabel = (key) => LEAD_BRANDS.find((brand) => brand.key === key)?.label ?? key;
const brandOfNumber = (phoneNumberId) => config.whatsapp.numberBrands.get(String(phoneNumberId)) ?? null;
/** "1110002220003456" -> "••••3456" (the Developer page shows numbers masked). */
export const maskId = (id) => (id ? `••••${String(id).slice(-4)}` : null);

// ---- What a Meta error means ----

const AUTHORIZATION_CODES = new Set([3, 10, 190, 131005]);
const ACCOUNT_CODES = new Set([368, 131031, 133010]);
const PAYMENT_CODES = new Set(PAYMENT_ERROR_CODES);
// Messages the business starts (allowed at any time, charged): the ones a payment restriction
// stops. Everything else (text, media, interactive, reactions) is a reply inside the window.
const BUSINESS_INITIATED_OPERATIONS = new Set(['template']);
export const isBusinessInitiated = (operation) => BUSINESS_INITIATED_OPERATIONS.has(operation);
const RECIPIENT_CODES = new Set([131021, 131026, 131030, 131047, 131049, 131050, 130472, 130497]);
const RATE_LIMIT_CODES = new Set([4, 17, 32, 613, 130429, 131048, 131056]);
const REQUEST_CODES = new Set([100, 131008, 131009, 131051, 131052, 131053]);
// Conversation Routing: another app owns the chat (or nobody does yet), and only the escalation
// partner may take it. Documented on Meta's "Thread control" page.
const THREAD_CONTROL_CODES = new Set([131070, 2494191]);

/**
 * Sorts a failed Meta call:
 *   authorization  Meta won't let this app send for this account (refuses the number)
 *   account        the number or account can't send (locked, policy) (blocks it)
 *   payment        no valid payment method (141006, 131042): restricts templates; a refused
 *                  customer-service reply blocks the number
 *   recipient      about this customer only (24-hour window, undeliverable…)
 *   template       about this template only
 *   thread_control another app owns this chat under Conversation Routing (about the chat; it
 *                  clears the AI activation but doesn't change the number's status)
 *   rate_limit, request, network, meta_error, unknown: say nothing about the number
 */
export function classifyFailure(error) {
  if (!(error instanceof MetaGraphError)) return 'unknown';
  if (error.isNetworkError) return 'network';
  const code = Number(error.code);
  if (THREAD_CONTROL_CODES.has(code)) return 'thread_control';
  if (AUTHORIZATION_CODES.has(code) || (code >= 200 && code <= 299)) return 'authorization';
  if (PAYMENT_CODES.has(code)) return 'payment';
  if (ACCOUNT_CODES.has(code)) return 'account';
  if (RECIPIENT_CODES.has(code)) return 'recipient';
  if (code >= 132000 && code < 133000) return 'template';
  if (RATE_LIMIT_CODES.has(code) || (code >= 80001 && code <= 80014)) return 'rate_limit';
  if (REQUEST_CODES.has(code)) return 'request';
  if (error.status >= 500 || [1, 2, 131000, 131016].includes(code)) return 'meta_error';
  return 'unknown';
}

/**
 * The status a failure of this operation moves the number to, or null when it says nothing about
 * the number. A payment refusal of a template only restricts templates (see paymentRestricts).
 */
const statusAfter = (kind, operation) => {
  if (kind === 'authorization') return STATUS.REFUSED;
  if (kind === 'account') return STATUS.BLOCKED;
  if (kind === 'payment' && !isBusinessInitiated(operation)) return STATUS.BLOCKED;
  return null;
};
const paymentRestricts = (kind, operation) => kind === 'payment' && isBusinessInitiated(operation);

const restrictionFrom = (source, codes, previous, now = new Date()) => ({
  scope: 'business_initiated',
  source: previous?.source ?? source,
  codes: [...new Set([...(previous?.codes ?? []), ...codes])].slice(0, 10),
  since: previous?.since ?? now,
  seenAt: now,
});

/** A failure webhook (`statuses[].errors[0].code`) for a message Meta had accepted. */
export const classifyCode = (code) =>
  classifyFailure(new MetaGraphError('', { status: 400, code: Number(code) || null }));

function failureRecord(error, { operation, kind, messagingAccountId = null, at = new Date() }) {
  const diagnostics = error instanceof MetaGraphError ? error.diagnostics() : {};
  return {
    at,
    operation,
    kind,
    http: diagnostics.http ?? null,
    code: diagnostics.code ?? null,
    subcode: diagnostics.subcode ?? null,
    type: diagnostics.type ?? null,
    title: diagnostics.title ?? null,
    message: diagnostics.message ?? (error instanceof MetaGraphError ? null : 'Not a Meta error'),
    fbtraceId: diagnostics.fbtraceId ?? null,
    requestId: diagnostics.requestId ?? null,
    isTransient: diagnostics.isTransient ?? null,
    messagingAccountId,
  };
}

/**
 * One log line per failed send: Meta's codes and trace ids, our ids and the operation. Never the
 * token, the proof, the URL, the customer's number or what was written.
 */
export function logSendFailure(context, operation, error) {
  const kind = classifyFailure(error);
  logger.warn(
    {
      whatsappSend: {
        brand: context?.brand ?? null,
        operation,
        mode: context?.profile?.mode ?? null,
        phoneNumberId: context?.phoneNumberId ?? null,
        messagingAccountId: context?.messagingAccountId ?? null,
        kind,
        at: new Date().toISOString(),
        ...(error instanceof MetaGraphError ? error.diagnostics() : { message: 'Not a Meta error' }),
      },
    },
    'WhatsApp send failed',
  );
  return kind;
}

// ---- Stored status ----

/**
 * The number's status document, created or brought in line with its current profile first: a
 * different fingerprint means the old verification (and AI activation) no longer counts.
 */
async function syncedStatus(phoneNumberId) {
  const id = String(phoneNumberId);
  const brand = brandOfNumber(id);
  const profile = brand ? profileFor(brand) : null;
  if (!profile) return null;
  const fingerprint = numberFingerprint(profile, id);
  const now = new Date();
  await WhatsAppNumberStatus.updateOne(
    { phoneNumberId: id },
    {
      $setOnInsert: {
        phoneNumberId: id,
        brand,
        fingerprint,
        status: STATUS.UNVERIFIED,
        statusAt: now,
        statusReason: 'new',
      },
    },
    { upsert: true },
  );
  const changed = await WhatsAppNumberStatus.findOneAndUpdate(
    { phoneNumberId: id, fingerprint: { $ne: fingerprint } },
    {
      $set: {
        brand,
        fingerprint,
        status: STATUS.UNVERIFIED,
        statusAt: now,
        statusReason: 'profile_changed',
        ai: null,
      },
    },
    { returnDocument: 'after' },
  ).lean();
  if (changed) {
    logger.info(
      { brand, phoneNumberId: id, mode: profile.mode },
      'WhatsApp sending profile changed: number is unverified again',
    );
  }
  return changed ?? (await WhatsAppNumberStatus.findOne({ phoneNumberId: id }).lean());
}

/**
 * The number's status as it applies now (read only). A missing document, or one kept for
 * another profile, counts as unverified with no AI activation.
 */
export async function numberStatus(phoneNumberId) {
  const id = String(phoneNumberId);
  const brand = brandOfNumber(id);
  const profile = brand ? profileFor(brand) : null;
  const doc = await WhatsAppNumberStatus.findOne({ phoneNumberId: id }).lean();
  const fingerprint = profile ? numberFingerprint(profile, id) : null;
  if (!doc || !fingerprint || doc.fingerprint !== fingerprint) {
    return {
      phoneNumberId: id,
      brand,
      status: STATUS.UNVERIFIED,
      statusReason: doc ? 'profile_changed' : 'new',
      statusAt: null,
      lastAcceptedAt: null,
      lastFailure: doc?.lastFailure ?? null,
      health: doc?.health ?? null,
      // About the account, not the profile: kept until health, a template or a reset clears it.
      restriction: doc?.restriction ?? null,
      routing: doc?.routing ?? null,
      ai: null,
      fingerprint,
    };
  }
  const aiActive = Boolean(doc.ai?.activatedAt && doc.ai.fingerprint === fingerprint);
  return { ...doc, ai: aiActive ? doc.ai : null, fingerprint };
}

/** Meta accepted a message: the number is verified with its current profile. AI is not touched. */
export async function recordSendAccepted(context, operation) {
  if (!context?.phoneNumberId) return;
  const now = new Date();
  await syncedStatus(context.phoneNumberId);
  await WhatsAppNumberStatus.updateOne(
    { phoneNumberId: String(context.phoneNumberId) },
    {
      $set: {
        status: STATUS.VERIFIED,
        statusAt: now,
        statusReason: 'send_accepted',
        lastAcceptedAt: now,
        lastAcceptedOperation: operation,
        // Meta took a business-initiated message: nothing restricts them any more.
        ...(isBusinessInitiated(operation) && { restriction: null }),
      },
    },
  );
}

const ROUTING_SOURCES = new Set([
  'standby',
  'control_passed',
  'control_taken',
  'handover',
  'send_131070',
  'delivery_131070',
]);

/**
 * A sign that Conversation Routing gives this number's chats to another app (see the model).
 * Kept with when it was first and last seen, and clears the AI activation: a Developer has to
 * allow AI replies again knowing another app may own the chats. Never changes the status.
 */
export async function recordRoutingSignal(phoneNumberId, source) {
  const id = String(phoneNumberId ?? '');
  if (!brandOfNumber(id) || !ROUTING_SOURCES.has(source)) return false;
  await syncedStatus(id);
  const now = new Date();
  const doc = await WhatsAppNumberStatus.findOneAndUpdate(
    { phoneNumberId: id },
    [
      {
        $set: {
          routing: {
            seenAt: now,
            firstSeenAt: { $ifNull: ['$routing.firstSeenAt', now] },
            source,
            count: { $add: [{ $ifNull: ['$routing.count', 0] }, 1] },
          },
          ai: null,
        },
      },
    ],
    { projection: { ai: 1, brand: 1 }, updatePipeline: true },
  ).lean();
  if (doc?.ai?.activatedAt) {
    logger.warn(
      { brand: doc.brand, phoneNumberId: id, source },
      'WhatsApp conversation routing seen on this number: AI replies stopped until a Developer allows them again',
    );
  }
  return true;
}

const UNHANDLED_KEEP_MS = 90 * DAY;
const UNHANDLED_REASON_KEYS = new Set(Object.values(UNHANDLED_REASONS));

/**
 * Counts a webhook event the CRM did not add (see WhatsAppUnhandledEvent): only the number id,
 * the reason and Meta's name for it. Never throws: a counter must not make Meta resend a webhook.
 */
export async function recordUnhandled(phoneNumberId, reason, detail = '', count = 1) {
  if (!UNHANDLED_REASON_KEYS.has(reason) || !(count > 0)) return;
  const id = /^\d{1,32}$/.test(String(phoneNumberId ?? '')) ? String(phoneNumberId) : '';
  const word = String(detail ?? '').toLowerCase();
  const now = new Date();
  try {
    await WhatsAppUnhandledEvent.updateOne(
      {
        day: now.toISOString().slice(0, 10),
        phoneNumberId: id,
        reason,
        detail: /^[a-z_]{1,40}$/.test(word) ? word : 'other',
      },
      {
        $inc: { count },
        $min: { firstAt: now },
        $max: { lastAt: now },
        $set: { expiresAt: new Date(now.getTime() + UNHANDLED_KEEP_MS) },
      },
      { upsert: true },
    );
  } catch (error) {
    logger.warn({ reason, err: error }, 'WhatsApp: could not count an event the CRM did not add');
  }
}

/** Events the CRM did not add over the last `days`, per brand, reason and detail (counts only). */
export async function unhandledReport({ days = 30 } = {}) {
  const since = new Date(Date.now() - days * DAY).toISOString().slice(0, 10);
  const rows = await WhatsAppUnhandledEvent.aggregate([
    { $match: { day: { $gte: since } } },
    {
      $group: {
        _id: { phoneNumberId: '$phoneNumberId', reason: '$reason', detail: '$detail' },
        count: { $sum: '$count' },
        lastAt: { $max: '$lastAt' },
      },
    },
  ]);
  const merged = new Map();
  for (const row of rows) {
    const brand = brandOfNumber(row._id.phoneNumberId) ?? null;
    const key = `${brand}|${row._id.reason}|${row._id.detail}`;
    const entry = merged.get(key) ?? {
      brand,
      label: brand ? brandLabel(brand) : 'Unknown number',
      reason: row._id.reason,
      detail: row._id.detail,
      count: 0,
      lastAt: null,
    };
    entry.count += row.count;
    if (!entry.lastAt || row.lastAt > entry.lastAt) entry.lastAt = row.lastAt;
    merged.set(key, entry);
  }
  return [...merged.values()].sort((a, b) => b.lastAt - a.lastAt);
}

/**
 * Meta refused a message, or the call failed. Always kept as the last failure; the number's
 * status changes only for authorization (refused) and account (blocked) failures, which also
 * clear the AI activation. A thread-control refusal (131070) is recorded as a routing sign.
 * Returns the failure's kind.
 */
export async function recordSendFailure(context, operation, error) {
  const kind = classifyFailure(error);
  if (!context?.phoneNumberId) return kind;
  const current = await syncedStatus(context.phoneNumberId);
  const next = statusAfter(kind, operation);
  const restrict = paymentRestricts(kind, operation);
  await WhatsAppNumberStatus.updateOne(
    { phoneNumberId: String(context.phoneNumberId) },
    {
      $set: {
        lastFailure: failureRecord(error, {
          operation,
          kind,
          messagingAccountId: context.messagingAccountId ?? null,
        }),
        ...(next && {
          status: next,
          statusAt: new Date(),
          statusReason:
            next === STATUS.REFUSED
              ? 'send_refused'
              : kind === 'payment'
                ? 'send_payment_refused'
                : 'account_blocked',
          ai: null,
        }),
        ...(restrict && {
          restriction: restrictionFrom('send', [Number(error.code)], current?.restriction),
          ai: null,
        }),
      },
    },
  );
  if (kind === 'thread_control') await recordRoutingSignal(context.phoneNumberId, 'send_131070');
  return kind;
}

/**
 * A "failed" delivery webhook for a message Meta had accepted: same rules as a refused send of
 * the same operation (`operation`: what the failed message was, e.g. 'template' or 'text').
 */
export async function recordDeliveryFailure(phoneNumberId, { code, title }, { operation = 'text' } = {}) {
  const kind = classifyCode(code);
  if (kind === 'thread_control') {
    await recordRoutingSignal(phoneNumberId, 'delivery_131070');
    return kind;
  }
  const next = statusAfter(kind, operation);
  const restrict = paymentRestricts(kind, operation);
  if ((!next && !restrict) || !brandOfNumber(phoneNumberId)) return kind;
  const current = await syncedStatus(phoneNumberId);
  const lastFailure = {
    at: new Date(),
    operation: 'delivery',
    kind,
    code: Number(code) || null,
    title: typeof title === 'string' ? title.slice(0, 300) : null,
  };
  await WhatsAppNumberStatus.updateOne(
    { phoneNumberId: String(phoneNumberId) },
    {
      $set: next
        ? {
            status: next,
            statusAt: new Date(),
            statusReason:
              next === STATUS.REFUSED
                ? 'delivery_refused'
                : kind === 'payment'
                  ? 'delivery_payment_refused'
                  : 'delivery_blocked',
            ai: null,
            lastFailure,
          }
        : {
            restriction: restrictionFrom('delivery', [Number(code)], current?.restriction),
            ai: null,
            lastFailure,
          },
    },
  );
  return kind;
}

// ---- The brand switch ----

export async function brandSendingEnabled(brand) {
  const doc = await WhatsAppBrandSending.findOne({ brand }).select('enabled').lean();
  return doc?.enabled !== false;
}

// ---- The independent lock: no way back to legacy by accident ----

/**
 * Records that a brand sends as a valid independent profile (see WhatsAppBrandSending
 * .independentLock). Kept when the configuration later changes or is removed, so a brand that
 * has had its own Messaging account never sends in legacy mode (no messaging_account_id, which
 * Meta could bill to the partner's account) until a Developer releases it on purpose.
 */
export async function recordIndependentLock(profile) {
  if (profile?.mode !== SENDING_MODES.INDEPENDENT || !profile.valid || !profile.messagingAccountId) return;
  const now = new Date();
  const before = await WhatsAppBrandSending.findOneAndUpdate(
    { brand: profile.brand },
    [
      {
        $set: {
          brand: profile.brand,
          enabled: { $ifNull: ['$enabled', true] },
          independentLock: {
            messagingAccountId: profile.messagingAccountId,
            lockedAt: { $ifNull: ['$independentLock.lockedAt', now] },
            seenAt: now,
          },
        },
      },
    ],
    { upsert: true, updatePipeline: true, projection: { independentLock: 1 } },
  ).lean();
  if (!before?.independentLock) {
    logger.warn(
      { brand: profile.brand, messagingAccountId: profile.messagingAccountId },
      'WhatsApp: brand is now locked to independent sending; legacy sending stays blocked until a Developer releases it',
    );
  }
}

/** At start: every valid independent profile is (still) locked. */
export async function recordIndependentLocks() {
  for (const profile of sendingProfiles()) await recordIndependentLock(profile);
}

// ---- May this be sent? ----

const SEND_OFF = (brand) =>
  `Sending from the CRM is switched off for ${brandLabel(brand)}'s WhatsApp. Reply from ConvertWay for now.`;
const SEND_LOCKED = (brand) =>
  `${brandLabel(brand)}'s WhatsApp moved to its own Messaging account, but its settings now say legacy, so the CRM won't send (it could be billed to the wrong account). Reply from ConvertWay for now. A Developer can see why under WhatsApp → AI assistant → Sending.`;
const SEND_CONFIG = (brand) =>
  `${brandLabel(brand)}'s WhatsApp sending isn't set up correctly, so the CRM won't send. A Developer can see why under WhatsApp → AI assistant → Sending.`;

/** Describes a stored failure for staff: "Meta error 10/2593181". */
const errorLabel = (failure) =>
  failure?.code
    ? `Meta error ${failure.code}${failure.subcode ? `/${failure.subcode}` : ''}`
    : 'a Meta error';

/**
 * Why the CRM may not send `operation` from this number right now, or null when it may.
 * Checked in this order: number, profile mode, profile problems, the independent lock (a legacy
 * profile for a brand that has been independent), the number being in the profile, the brand
 * switch, and (except for read receipts) the number's stored status.
 */
export async function sendingBlock(phoneNumberId, operation = 'text') {
  const id = String(phoneNumberId ?? '');
  const brand = brandOfNumber(id);
  if (!brand)
    return {
      reason: 'no_number',
      code: 'WHATSAPP_NO_NUMBER',
      message: 'This WhatsApp number is not connected.',
    };
  const profile = profileFor(brand);
  if (isDeniedNumber(id))
    return { brand, reason: 'number_denied', code: 'WHATSAPP_SENDING_CONFIG', message: SEND_CONFIG(brand) };
  if (!profile || profile.mode === SENDING_MODES.DISABLED) {
    return { brand, reason: 'mode_disabled', code: 'WHATSAPP_SENDING_DISABLED', message: SEND_OFF(brand) };
  }
  if (!profile.valid)
    return { brand, reason: 'config_invalid', code: 'WHATSAPP_SENDING_CONFIG', message: SEND_CONFIG(brand) };
  const brandDoc = await WhatsAppBrandSending.findOne({ brand }).select('enabled independentLock').lean();
  if (profile.mode !== SENDING_MODES.INDEPENDENT && brandDoc?.independentLock) {
    return {
      brand,
      reason: 'independent_lock',
      code: 'WHATSAPP_SENDING_CONFIG',
      message: SEND_LOCKED(brand),
    };
  }
  if (!profile.sendingNumbers.includes(id)) {
    return {
      brand,
      reason: 'number_not_in_profile',
      code: 'WHATSAPP_SENDING_CONFIG',
      message: `This chat is on a ${brandLabel(brand)} number the CRM doesn't send from. Reply from ConvertWay for now.`,
    };
  }
  if (brandDoc?.enabled === false) {
    return { brand, reason: 'switched_off', code: 'WHATSAPP_SENDING_DISABLED', message: SEND_OFF(brand) };
  }
  if (operation === 'read') return null;
  const status = await numberStatus(id);
  if (status.status === STATUS.REFUSED) {
    return {
      brand,
      reason: 'refused',
      code: 'WHATSAPP_SEND_REFUSED',
      message: `WhatsApp refused the CRM's last message from this number (${errorLabel(status.lastFailure)}, a permission refusal whose cause isn't confirmed). Reply from ConvertWay for now.`,
    };
  }
  if (status.status === STATUS.BLOCKED) {
    return {
      brand,
      reason: 'blocked',
      code: 'WHATSAPP_SEND_BLOCKED',
      message: `WhatsApp says this number can't send right now (${status.statusReason === 'health_blocked' ? 'its health check is BLOCKED' : errorLabel(status.lastFailure)}). Reply from ConvertWay for now.`,
    };
  }
  if (status.restriction && isBusinessInitiated(operation)) {
    return {
      brand,
      reason: 'business_initiated_restricted',
      code: 'WHATSAPP_BUSINESS_INITIATED_RESTRICTED',
      message: restrictedMessage(status.restriction),
    };
  }
  return null;
}

const restrictedMessage = (restriction) =>
  `WhatsApp refuses templates from this number: its WhatsApp account has no valid payment method (Meta ${(restriction?.codes ?? []).join(', ') || 'payment'}). Replies to customers who wrote in the last 24 hours still go.`;

/**
 * What a send from this number uses: its brand's profile and credentials, and the Messaging
 * account id when the profile names one for this operation. Throws (409) when it may not be sent.
 * Never falls back to another brand's credentials or to another mode.
 */
export async function sendingContext(phoneNumberId, operation = 'text') {
  const block = await sendingBlock(phoneNumberId, operation);
  if (block) throw ApiError.conflict(block.message, { code: block.code, details: { reason: block.reason } });
  const id = String(phoneNumberId);
  const brand = brandOfNumber(id);
  const profile = profileFor(brand);
  const credentials = sendingCredentials(brand);
  if (!credentials) {
    throw ApiError.conflict(SEND_CONFIG(brand), {
      code: 'WHATSAPP_SENDING_CONFIG',
      details: { reason: 'no_credentials' },
    });
  }
  // Sending as independent locks the brand to it (before anything reaches Meta).
  await recordIndependentLock(profile);
  const messagingAccountId =
    profile.mode === SENDING_MODES.INDEPENDENT && profile.accountIdOperations.includes(operation)
      ? profile.messagingAccountId
      : null;
  if (
    profile.mode === SENDING_MODES.INDEPENDENT &&
    ['text', 'media', 'template', 'interactive'].includes(operation) &&
    !messagingAccountId
  ) {
    // Can't happen with a valid profile; never send an independent message without its account.
    throw ApiError.conflict(SEND_CONFIG(brand), {
      code: 'WHATSAPP_SENDING_CONFIG',
      details: { reason: 'no_account' },
    });
  }
  return {
    brand,
    phoneNumberId: id,
    profile,
    operation,
    token: credentials.token,
    appSecret: credentials.appSecret,
    messagingAccountId,
  };
}

/** May the AI assistant send an auto-reply from this number? { allowed, reason } */
export async function aiSendGate(phoneNumberId) {
  const block = await sendingBlock(phoneNumberId, 'text');
  if (block) return { allowed: false, reason: block.reason };
  const status = await numberStatus(phoneNumberId);
  if (status.status !== STATUS.VERIFIED) return { allowed: false, reason: `number_${status.status}` };
  if (status.restriction) return { allowed: false, reason: 'business_initiated_restricted' };
  if (!status.ai) return { allowed: false, reason: 'ai_not_activated' };
  return { allowed: true, reason: null };
}

// ---- Developer controls ----

function assertKnownNumber(phoneNumberId) {
  const brand = brandOfNumber(phoneNumberId);
  if (!brand)
    throw ApiError.notFound('This WhatsApp number is not connected', { code: 'WHATSAPP_NO_NUMBER' });
  return brand;
}

/** The emergency switch: stops (or allows again) every send from the CRM for a brand. */
export async function setBrandSending(actor, brand, { enabled, note }, requestInfo) {
  if (!LEAD_BRAND_KEYS.includes(brand)) throw ApiError.notFound('Unknown brand');
  const before = await brandSendingEnabled(brand);
  await WhatsAppBrandSending.updateOne(
    { brand },
    {
      $set: {
        enabled,
        changedAt: new Date(),
        changedBy: actor.id,
        changedByName: actor.name ?? null,
        note: note ? String(note).slice(0, 300) : null,
      },
      $setOnInsert: { brand },
    },
    { upsert: true },
  );
  if (!enabled) {
    // Switching off also takes back the AI's permission: switching on again won't restart it.
    await WhatsAppNumberStatus.updateMany({ brand }, { $set: { ai: null } });
  }
  await recordAudit({
    actor,
    action: AUDIT_ACTIONS.WHATSAPP_SENDING_UPDATE,
    // Audit targets are database ids; the brand goes in the changes.
    target: { type: 'whatsapp_brand' },
    changes: {
      brand: { from: null, to: brand },
      sending: { from: before ? 'on' : 'off', to: enabled ? 'on' : 'off' },
    },
    requestInfo,
  });
  logger.warn({ brand, enabled, by: String(actor.id) }, 'WhatsApp sending switch changed');
  return sendingOverview();
}

/**
 * Releases a brand's independent lock, so a legacy profile may send again (named no account:
 * Meta may bill the partner's). Only when the brand isn't independent now, and only with the
 * Developer's confirmation that this is intended. Audited.
 */
export async function releaseIndependentLock(actor, brand, { confirmPartnerBilling }, requestInfo) {
  if (!LEAD_BRAND_KEYS.includes(brand)) throw ApiError.notFound('Unknown brand');
  if (profileFor(brand)?.mode === SENDING_MODES.INDEPENDENT) {
    throw ApiError.conflict(`${brandLabel(brand)} is independent now: there is nothing to release.`, {
      code: 'WHATSAPP_STILL_INDEPENDENT',
    });
  }
  if (confirmPartnerBilling !== true) {
    throw ApiError.badRequest(
      'Confirm that legacy sending (which may be billed to the partner’s Messaging account) is intended',
      { code: 'CONFIRMATION_REQUIRED' },
    );
  }
  const doc = await WhatsAppBrandSending.findOneAndUpdate(
    { brand, independentLock: { $ne: null } },
    {
      $set: {
        independentLock: null,
        lockReleasedAt: new Date(),
        lockReleasedBy: actor.id,
        lockReleasedByName: actor.name ?? null,
      },
    },
    { projection: { independentLock: 1 } },
  ).lean();
  if (!doc) throw ApiError.notFound('This brand has no independent lock', { code: 'WHATSAPP_NO_LOCK' });
  await recordAudit({
    actor,
    action: AUDIT_ACTIONS.WHATSAPP_SENDING_UPDATE,
    target: { type: 'whatsapp_brand' },
    changes: {
      brand: { from: null, to: brand },
      independentLock: { from: doc.independentLock.messagingAccountId ?? 'on', to: 'released' },
    },
    requestInfo,
  });
  logger.warn(
    { brand, by: String(actor.id) },
    'WhatsApp independent lock released: legacy sending allowed again',
  );
  return sendingOverview();
}

/**
 * Lets the AI assistant auto-reply from a number: only while it's verified with its current
 * profile, sending is on, and the Developer confirms no other system (e.g. ConvertWay's bot) is
 * answering the same chats.
 */
export async function activateAi(actor, phoneNumberId, { confirmNoOtherBot }, requestInfo) {
  const brand = assertKnownNumber(phoneNumberId);
  if (confirmNoOtherBot !== true) {
    throw ApiError.badRequest("Confirm that no other system's bot answers this brand's chats first.", {
      code: 'WHATSAPP_CONFIRM_REQUIRED',
    });
  }
  const block = await sendingBlock(phoneNumberId, 'text');
  if (block) throw ApiError.conflict(block.message, { code: block.code, details: { reason: block.reason } });
  const status = await syncedStatus(phoneNumberId);
  if (status?.status !== STATUS.VERIFIED) {
    throw ApiError.conflict(
      'This number is not verified yet: a real message must be accepted by WhatsApp first (a staff reply).',
      { code: 'WHATSAPP_NOT_VERIFIED' },
    );
  }
  if (status.restriction) {
    throw ApiError.conflict(
      "AI replies stay off while this number's WhatsApp account has no valid payment method: every reply uses the free monthly allowance shared with the other apps on the number, and Meta stops delivering once it is used up.",
      { code: 'WHATSAPP_PAYMENT_RESTRICTED' },
    );
  }
  await WhatsAppNumberStatus.updateOne(
    { phoneNumberId: String(phoneNumberId), fingerprint: status.fingerprint, status: STATUS.VERIFIED },
    {
      $set: {
        ai: {
          activatedAt: new Date(),
          activatedBy: actor.id,
          activatedByName: actor.name ?? null,
          fingerprint: status.fingerprint,
        },
      },
    },
  );
  await recordAudit({
    actor,
    action: AUDIT_ACTIONS.WHATSAPP_SENDING_UPDATE,
    target: { type: 'whatsapp_number' },
    changes: {
      aiReplies: { from: 'not allowed', to: 'allowed' },
      brand: { from: null, to: brand },
      phoneNumberId: { from: null, to: String(phoneNumberId) },
    },
    requestInfo,
  });
  return sendingOverview();
}

export async function deactivateAi(actor, phoneNumberId, requestInfo) {
  const brand = assertKnownNumber(phoneNumberId);
  await WhatsAppNumberStatus.updateOne({ phoneNumberId: String(phoneNumberId) }, { $set: { ai: null } });
  await recordAudit({
    actor,
    action: AUDIT_ACTIONS.WHATSAPP_SENDING_UPDATE,
    target: { type: 'whatsapp_number' },
    changes: {
      aiReplies: { from: 'allowed', to: 'not allowed' },
      brand: { from: null, to: brand },
      phoneNumberId: { from: null, to: String(phoneNumberId) },
    },
    requestInfo,
  });
  return sendingOverview();
}

/**
 * A refused or blocked number back to unverified, so staff can try sending again (for example
 * after Meta or the account changed). It never verifies the number, and never allows the AI.
 */
export async function resetNumberStatus(actor, phoneNumberId, requestInfo) {
  const brand = assertKnownNumber(phoneNumberId);
  const status = await syncedStatus(phoneNumberId);
  await WhatsAppNumberStatus.updateOne(
    { phoneNumberId: String(phoneNumberId) },
    // The restriction goes too; the next health check sets it again if Meta still says so.
    {
      $set: {
        status: STATUS.UNVERIFIED,
        statusAt: new Date(),
        statusReason: 'reset',
        ai: null,
        restriction: null,
      },
    },
  );
  await recordAudit({
    actor,
    action: AUDIT_ACTIONS.WHATSAPP_SENDING_UPDATE,
    target: { type: 'whatsapp_number' },
    changes: {
      status: { from: status?.status ?? null, to: STATUS.UNVERIFIED },
      ...(status?.restriction && { restriction: { from: 'business_initiated', to: null } }),
      brand: { from: null, to: brand },
      phoneNumberId: { from: null, to: String(phoneNumberId) },
    },
    requestInfo,
  });
  return sendingOverview();
}

// ---- Health (read-only) ----

const HEALTH_RANK = { AVAILABLE: 0, LIMITED: 1, BLOCKED: 2 };
const worst = (values) =>
  values.filter((value) => value in HEALTH_RANK).sort((a, b) => HEALTH_RANK[b] - HEALTH_RANK[a])[0] ?? null;

/** Meta's `health_status` for one node -> { overall, entities }. */
function readHealth(body) {
  const health = body?.health_status ?? {};
  const entities = (Array.isArray(health.entities) ? health.entities : []).slice(0, 10).map((entity) => ({
    type: String(entity.entity_type ?? '').slice(0, 30),
    id: String(entity.id ?? '').slice(0, 32),
    canSend: String(entity.can_send_message ?? '').slice(0, 20),
    errorCodes: (Array.isArray(entity.errors) ? entity.errors : [])
      .map((problem) => Number(problem?.error_code))
      .filter(Number.isFinite)
      .slice(0, 10),
  }));
  return {
    overall: worst([String(health.can_send_message ?? ''), ...entities.map((entity) => entity.canSend)]),
    entities,
  };
}

/**
 * What a health answer blocks:
 *   null                 nothing is BLOCKED
 *   'business_initiated' every BLOCKED part lists errors, and all of them are payment errors
 *                        (Meta: "This will block business initiated conversations")
 *   'all'                anything else BLOCKED: another error, a BLOCKED part with no error, or
 *                        an overall BLOCKED no part explains. Never softened because a payment
 *                        error is listed next to it.
 */
export function healthBlockScope(health) {
  const blocked = (health?.entities ?? []).filter((entity) => entity.canSend === 'BLOCKED');
  if (health?.overall !== 'BLOCKED' && blocked.length === 0) return null;
  if (blocked.length === 0) return 'all';
  const paymentOnly = blocked.every(
    (entity) => entity.errorCodes?.length > 0 && entity.errorCodes.every((code) => PAYMENT_CODES.has(code)),
  );
  return paymentOnly ? 'business_initiated' : 'all';
}

/**
 * Asks Meta for the health of a number (and, in independent mode, of its Messaging account):
 * GET only, nothing is sent. A full block (healthBlockScope 'all') blocks the number and clears
 * the AI's permission; a payment-only block restricts business-initiated messages. AVAILABLE or
 * LIMITED never verify a number; they only lift what health itself set.
 */
export async function checkNumberHealth(phoneNumberId) {
  const id = String(phoneNumberId);
  const brand = brandOfNumber(id);
  const profile = brand ? profileFor(brand) : null;
  const credentials = brand ? sendingCredentials(brand) : null;
  if (!profile || !credentials) return numberStatus(id);
  const status = await syncedStatus(id);
  const nodes = [id, ...(profile.messagingAccountId ? [profile.messagingAccountId] : [])];
  let health;
  try {
    const answers = [];
    for (const node of nodes) {
      answers.push(readHealth(await graphGet(node, { ...credentials, params: { fields: 'health_status' } })));
    }
    health = {
      checkedAt: new Date(),
      overall: worst(answers.map((answer) => answer.overall)),
      entities: answers.flatMap((answer) => answer.entities).slice(0, 20),
      problem: null,
    };
    health.blockScope = healthBlockScope(health);
  } catch (error) {
    const diagnostics = error instanceof MetaGraphError ? error.diagnostics() : {};
    logger.warn(
      { whatsappHealth: { brand, phoneNumberId: id, ...diagnostics } },
      'WhatsApp health check failed',
    );
    health = {
      checkedAt: new Date(),
      overall: null,
      entities: [],
      blockScope: null,
      problem:
        `${diagnostics.code ? `Meta error ${diagnostics.code}${diagnostics.subcode ? `/${diagnostics.subcode}` : ''}: ` : ''}${diagnostics.message ?? 'no answer'}`.slice(
          0,
          300,
        ),
    };
  }
  const set = { health };
  // A failed check (no answer) changes nothing: what was known stays.
  const answered = Boolean(health.overall);
  if (health.blockScope === 'all') {
    Object.assign(set, {
      status: STATUS.BLOCKED,
      statusAt: new Date(),
      statusReason: 'health_blocked',
      ai: null,
    });
  } else if (answered && status?.status === STATUS.BLOCKED && status.statusReason === 'health_blocked') {
    // The block came from health and health no longer says so: unverified, not verified.
    Object.assign(set, { status: STATUS.UNVERIFIED, statusAt: new Date(), statusReason: 'health_cleared' });
  }
  if (health.blockScope === 'business_initiated') {
    const codes = health.entities
      .filter((entity) => entity.canSend === 'BLOCKED')
      .flatMap((entity) => entity.errorCodes);
    set.restriction = restrictionFrom('health', codes, status?.restriction);
    // Newly restricted: the AI's permission goes (it was given for a number that could pay).
    if (!status?.restriction) set.ai = null;
  } else if (answered && health.blockScope !== 'all' && status?.restriction?.source === 'health') {
    set.restriction = null;
  }
  await WhatsAppNumberStatus.updateOne({ phoneNumberId: id }, { $set: set });
  return numberStatus(id);
}

/** Every number a brand may send from (its profile's sending numbers). */
const allSendingNumbers = () => sendingProfiles().flatMap((profile) => profile.sendingNumbers);

export async function checkAllHealth() {
  if (!config.whatsapp.enabled) return sendingOverview();
  for (const phoneNumberId of allSendingNumbers()) {
    await checkNumberHealth(phoneNumberId).catch((error) =>
      logger.warn({ err: error, phoneNumberId }, 'WhatsApp health check failed'),
    );
  }
  return sendingOverview();
}

/** At start: every number's status brought in line with its profile, and the profiles logged. */
export async function syncNumberStatuses() {
  for (const profile of sendingProfiles()) {
    logger.info(
      {
        brand: profile.brand,
        mode: profile.mode,
        phoneNumberId: profile.phoneNumberId,
        messagingAccountId: profile.messagingAccountId,
        templateAccountId: profile.templateAccountId,
        templateSource: profile.templateSource,
        credentialSource: profile.credentialSource,
        valid: profile.valid,
        problems: profile.problems.map((problem) => problem.code),
      },
      'WhatsApp sending profile',
    );
    if (profile.problems.length) {
      logger.warn(
        { brand: profile.brand, problems: profile.problems },
        'WhatsApp sending profile has problems: the brand does not send',
      );
    }
  }
  const { problems } = globalIssues();
  if (problems.length) logger.warn({ problems }, 'WhatsApp sending configuration has problems');
  await recordIndependentLocks();
  for (const doc of await WhatsAppBrandSending.find({ independentLock: { $ne: null } }).lean()) {
    if (profileFor(doc.brand)?.mode !== SENDING_MODES.INDEPENDENT) {
      logger.warn(
        { brand: doc.brand },
        'WhatsApp: brand has been independent but its settings no longer say so: it does not send (use disabled, or a Developer releases the lock)',
      );
    }
  }
  for (const phoneNumberId of allSendingNumbers()) await syncedStatus(phoneNumberId);
}

let timer = null;
export function startSendStatus() {
  if (config.isTest || !config.whatsapp.enabled) return;
  syncNumberStatuses()
    .then(() => checkAllHealth())
    .catch((error) => logger.warn({ err: error }, 'WhatsApp sending status start failed'));
  timer = setInterval(() => {
    checkAllHealth().catch((error) => logger.warn({ err: error }, 'WhatsApp health checks failed'));
  }, HEALTH_EVERY_MS);
  timer.unref?.();
}
export function stopSendStatus() {
  clearInterval(timer);
  timer = null;
}

// ---- The Developer page ----

/**
 * One word for what a number can send now (the Sending tab):
 *   blocked                        nothing goes (refused or blocked)
 *   business_initiated_restricted  replies inside the 24-hour window only; templates refused
 *   unverified                     nothing proves sending works with this profile yet
 *   service_replies_eligible       Meta accepted a real message with this profile
 */
export function sendStateOf(status) {
  if (status.status === STATUS.BLOCKED || status.status === STATUS.REFUSED) return 'blocked';
  if (status.restriction) return 'business_initiated_restricted';
  if (status.status === STATUS.VERIFIED) return 'service_replies_eligible';
  return 'unverified';
}

const failureView = (failure) =>
  failure
    ? {
        at: failure.at ?? null,
        operation: failure.operation ?? null,
        kind: failure.kind ?? null,
        http: failure.http ?? null,
        code: failure.code ?? null,
        subcode: failure.subcode ?? null,
        type: failure.type ?? null,
        title: failure.title ?? null,
        message: failure.message ?? null,
        fbtraceId: failure.fbtraceId ?? null,
        requestId: failure.requestId ?? null,
        messagingAccountId: failure.messagingAccountId ?? null,
      }
    : null;

/**
 * Every brand with WhatsApp: its profile (ids, mode, credential source; never a secret), the
 * switch, and each sending number's status. `aiModes` (brand -> mode) comes from the AI settings.
 */
export async function sendingOverview({ aiModes = {} } = {}) {
  const switches = new Map((await WhatsAppBrandSending.find().lean()).map((doc) => [doc.brand, doc]));
  const brands = [];
  for (const profile of sendingProfiles()) {
    const numbers = [];
    for (const phoneNumberId of new Set([...profile.numbers, ...profile.sendingNumbers])) {
      const status = await numberStatus(phoneNumberId);
      numbers.push({
        phoneNumberId,
        masked: maskId(phoneNumberId),
        outbound: phoneNumberId === profile.phoneNumberId,
        sends: profile.sendingNumbers.includes(phoneNumberId),
        status: status.status,
        statusReason: status.statusReason ?? null,
        statusAt: status.statusAt ?? null,
        lastAcceptedAt: status.lastAcceptedAt ?? null,
        lastFailure: failureView(status.lastFailure),
        sendState: sendStateOf(status),
        restriction: status.restriction
          ? {
              source: status.restriction.source ?? null,
              codes: status.restriction.codes ?? [],
              since: status.restriction.since ?? null,
              seenAt: status.restriction.seenAt ?? null,
            }
          : null,
        health: status.health
          ? {
              checkedAt: status.health.checkedAt ?? null,
              overall: status.health.overall ?? null,
              blockScope: status.health.blockScope ?? null,
              errorCodes: [
                ...new Set((status.health.entities ?? []).flatMap((entity) => entity.errorCodes ?? [])),
              ],
              problem: status.health.problem ?? null,
            }
          : null,
        ai: status.ai
          ? { activatedAt: status.ai.activatedAt, activatedByName: status.ai.activatedByName ?? null }
          : null,
        routing: status.routing?.seenAt
          ? {
              seenAt: status.routing.seenAt,
              firstSeenAt: status.routing.firstSeenAt ?? null,
              source: status.routing.source ?? null,
              count: status.routing.count ?? 0,
            }
          : null,
      });
    }
    const switchDoc = switches.get(profile.brand);
    brands.push({
      brand: profile.brand,
      label: brandLabel(profile.brand),
      mode: profile.mode,
      modeSource: profile.modeSource,
      valid: profile.valid,
      problems: profile.problems,
      warnings: profile.warnings,
      outboundNumber: maskId(profile.phoneNumberId),
      outboundNumberSource: profile.numberSource,
      messagingAccountId: profile.messagingAccountId,
      templateAccountId: profile.templateAccountId,
      templateSource: profile.templateSource,
      credentialSource: profile.credentialSource,
      appId: profile.appId,
      accountIdOperations: profile.accountIdOperations,
      sendingEnabled: switchDoc?.enabled !== false,
      switchChangedAt: switchDoc?.changedAt ?? null,
      switchChangedByName: switchDoc?.changedByName ?? null,
      switchNote: switchDoc?.note ?? null,
      independentLock: switchDoc?.independentLock
        ? {
            messagingAccountId: switchDoc.independentLock.messagingAccountId ?? null,
            lockedAt: switchDoc.independentLock.lockedAt ?? null,
            blocksSending: profile.mode !== SENDING_MODES.INDEPENDENT,
          }
        : null,
      lockReleasedAt: switchDoc?.lockReleasedAt ?? null,
      lockReleasedByName: switchDoc?.lockReleasedByName ?? null,
      aiMode: aiModes[profile.brand] ?? 'off',
      standbyLeads: standbyLeadsAllowed(profile.brand),
      numbers,
    });
  }
  return {
    brands,
    issues: globalIssues(),
    report: await outboundReport(),
    unhandled: await unhandledReport(),
  };
}

/**
 * What happened to outgoing messages (staff and AI) over the last `days`, per brand: attempted,
 * accepted, delivered (read included), read, failed. "Delivery unknown": accepted, but no
 * delivered/read/failed tick yet.
 * Failed attempts are those Meta refused at once (stored since this change) or reported failed
 * later. Nothing is guessed for older messages: a message only counts for what it records.
 */
export async function outboundReport({ days = 30 } = {}) {
  const since = new Date(Date.now() - days * DAY);
  const rows = await WhatsAppMessage.aggregate([
    // Only the CRM's own messages: never what another app sent (standby echoes).
    { $match: { direction: 'out', origin: { $ne: 'other_app' }, at: { $gte: since } } },
    {
      $lookup: {
        from: 'whatsappconversations',
        localField: 'conversation',
        foreignField: '_id',
        as: 'chat',
        pipeline: [{ $project: { brand: 1 } }],
      },
    },
    {
      $group: {
        _id: {
          brand: { $first: '$chat.brand' },
          status: '$status',
          ai: { $cond: [{ $ifNull: ['$ai.model', false] }, true, false] },
          accepted: { $cond: [{ $ifNull: ['$waMessageId', false] }, true, false] },
        },
        count: { $sum: 1 },
      },
    },
  ]);
  const byBrand = new Map();
  for (const row of rows) {
    const brand = row._id.brand ?? 'unknown';
    if (!byBrand.has(brand)) byBrand.set(brand, { staff: emptyCounts(), ai: emptyCounts() });
    const counts = byBrand.get(brand)[row._id.ai ? 'ai' : 'staff'];
    counts.attempted += row.count;
    if (row._id.accepted) counts.accepted += row.count;
    // Read counts as delivered too.
    if (row._id.status === 'delivered' || row._id.status === 'read') counts.delivered += row.count;
    if (row._id.status === 'read') counts.read += row.count;
    if (row._id.status === 'failed') counts.failed += row.count;
    else if (row._id.accepted && !['delivered', 'read'].includes(row._id.status))
      counts.deliveryUnknown += row.count;
  }
  return { days, brands: Object.fromEntries(byBrand) };
}

const emptyCounts = () => ({
  attempted: 0,
  accepted: 0,
  delivered: 0,
  read: 0,
  failed: 0,
  deliveryUnknown: 0,
});
