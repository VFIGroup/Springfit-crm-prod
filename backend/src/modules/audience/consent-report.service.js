/**
 * Consent analytics, history and the consent collection report (Audience → Consent).
 *
 * Status counts follow the viewer's audience scope like every contact screen. The event-level data
 * (who agreed or stopped, how, with which words; consent requests and their answers) is for people
 * who see the whole audience or manage consent: it is the evidence, read across every team.
 */
import { config } from '#config/env.js';
import { LEAD_BRAND_KEYS } from '#constants/leads.js';
import { PERMISSIONS as P } from '#constants/permissions.js';
import { AUDIT_ACTIONS } from '#modules/audit/audit-log.model.js';
import { recordAudit } from '#modules/audit/audit.service.js';
import { csvCell } from '#modules/lead/lead.export.js';
import { User } from '#modules/user/user.model.js';
import { hasPermission } from '#utils/access-control.js';
import { ApiError } from '#utils/api-error.js';
import { paginationMeta, skipFor } from '#utils/pagination.js';
import { andFilters, audienceScopeFilter, seesWholeAudience } from './audience.access.js';
import { ALL_CONSENT_SOURCES, CONSENT_STATUSES, OPT_IN_SOURCE_KEYS } from './audience.constants.js';
import { AudienceConsentEvent, AudienceContact } from './audience.model.js';
import {
  AudienceConsentImport,
  AudienceConsentPrompt,
  CONSENT_IMPORT_STATUSES,
  PROMPT_STATUSES,
} from './consent.model.js';

const DAY_MS = 24 * 60 * 60 * 1000;
const idOf = (value) => (value ? String(value._id ?? value) : null);
const SOURCE_LABEL = new Map(ALL_CONSENT_SOURCES.map((source) => [source.key, source.label]));

/** May this person read consent events (the evidence) across the audience? */
export const seesConsentEvidence = (actor) =>
  seesWholeAudience(actor) ||
  hasPermission(actor, P.AUDIENCE_CONSENT_MANAGE) ||
  hasPermission(actor, P.AUDIENCE_CONSENT_APPROVE);

function requireEvidence(actor) {
  if (!seesConsentEvidence(actor)) {
    throw ApiError.forbidden('Consent history needs a role that sees the whole audience or manages consent', {
      code: 'FORBIDDEN',
    });
  }
}

const validOptIn = {
  $and: [
    { $eq: ['$consent.status', CONSENT_STATUSES.OPTED_IN] },
    { $in: [{ $ifNull: ['$consent.source', ''] }, [...OPT_IN_SOURCE_KEYS]] },
  ],
};
const sumIf = (condition) => ({ $sum: { $cond: [condition, 1, 0] } });

/** Counts per brand, within the viewer's scope. */
async function statusCounts(actor, brand) {
  const rows = await AudienceContact.aggregate([
    { $match: andFilters(brand ? { brand } : {}, audienceScopeFilter(actor)) },
    {
      $group: {
        _id: '$brand',
        total: { $sum: 1 },
        optedIn: sumIf(validOptIn),
        optedOut: sumIf({ $eq: ['$consent.status', CONSENT_STATUSES.OPTED_OUT] }),
        suppressed: sumIf({ $eq: ['$suppression.active', true] }),
        eligible: sumIf({
          $and: [validOptIn, { $eq: ['$whatsappCapable', true] }, { $ne: ['$suppression.active', true] }],
        }),
      },
    },
  ]).option({ maxTimeMS: 8000 });
  const byBrand = new Map(rows.map((row) => [row._id, row]));
  return (brand ? [brand] : LEAD_BRAND_KEYS).map((key) => {
    const row = byBrand.get(key) ?? { total: 0, optedIn: 0, optedOut: 0, suppressed: 0, eligible: 0 };
    return {
      brand: key,
      total: row.total,
      optedIn: row.optedIn,
      optedOut: row.optedOut,
      unknown: row.total - row.optedIn - row.optedOut,
      suppressed: row.suppressed,
      eligible: row.eligible,
    };
  });
}

/**
 * The Consent overview: status per brand; and, for people who may see the evidence, opt-ins and
 * opt-outs by source, a daily series, consent requests and their answers, and pending approvals.
 */
export async function consentAnalytics(actor, { brand, days = 30 }) {
  const status = await statusCounts(actor, brand);
  if (!seesConsentEvidence(actor)) return { days, status, evidence: false };

  const since = new Date(Date.now() - days * DAY_MS);
  const match = { ...(brand ? { brand } : {}), at: { $gte: since } };
  const [changes, daily, prompts, refused, pendingApprovals] = await Promise.all([
    AudienceConsentEvent.aggregate([
      { $match: { ...match, kind: 'consent', $expr: { $ne: ['$from', '$to'] } } },
      { $group: { _id: { to: '$to', source: '$source' }, count: { $sum: 1 } } },
    ]),
    AudienceConsentEvent.aggregate([
      {
        $match: {
          ...match,
          kind: 'consent',
          to: { $in: [CONSENT_STATUSES.OPTED_IN, CONSENT_STATUSES.OPTED_OUT] },
          $expr: { $ne: ['$from', '$to'] },
        },
      },
      {
        $group: {
          _id: {
            day: { $dateToString: { format: '%Y-%m-%d', date: '$at', timezone: 'Asia/Kolkata' } },
            to: '$to',
          },
          count: { $sum: 1 },
        },
      },
    ]),
    AudienceConsentPrompt.aggregate([
      { $match: { ...(brand ? { brand } : {}), sentAt: { $gte: since } } },
      {
        $group: {
          _id: null,
          sent: sumIf({ $ne: ['$status', PROMPT_STATUSES.FAILED] }),
          failed: sumIf({ $eq: ['$status', PROMPT_STATUSES.FAILED] }),
          yes: sumIf({ $eq: ['$status', PROMPT_STATUSES.YES] }),
          no: sumIf({ $eq: ['$status', PROMPT_STATUSES.NO] }),
          waiting: sumIf({
            $and: [
              { $in: ['$status', [PROMPT_STATUSES.SENT, PROMPT_STATUSES.SENDING]] },
              { $gt: ['$validUntil', new Date()] },
            ],
          }),
          auto: sumIf({ $eq: ['$auto', true] }),
        },
      },
    ]),
    AudienceConsentEvent.countDocuments({ ...match, kind: 'consent', outcome: { $ne: null } }),
    AudienceConsentImport.countDocuments({
      ...(brand ? { brand } : {}),
      status: CONSENT_IMPORT_STATUSES.AWAITING_APPROVAL,
    }),
  ]);

  const bySource = (to) =>
    changes
      .filter((row) => row._id.to === to)
      .map((row) => ({
        source: row._id.source,
        label: SOURCE_LABEL.get(row._id.source) ?? row._id.source,
        count: row.count,
      }))
      .sort((a, b) => b.count - a.count);
  const series = [];
  const counts = new Map(daily.map((row) => [`${row._id.day}|${row._id.to}`, row.count]));
  for (let index = days - 1; index >= 0; index -= 1) {
    const day = new Date(Date.now() - index * DAY_MS + 5.5 * 60 * 60 * 1000).toISOString().slice(0, 10);
    series.push({
      day,
      optIns: counts.get(`${day}|${CONSENT_STATUSES.OPTED_IN}`) ?? 0,
      optOuts: counts.get(`${day}|${CONSENT_STATUSES.OPTED_OUT}`) ?? 0,
    });
  }
  const prompt = prompts[0] ?? { sent: 0, failed: 0, yes: 0, no: 0, waiting: 0, auto: 0 };
  delete prompt._id;
  return {
    days,
    status,
    evidence: true,
    optIns: bySource(CONSENT_STATUSES.OPTED_IN),
    optOuts: bySource(CONSENT_STATUSES.OPTED_OUT),
    series,
    prompts: {
      ...prompt,
      noAnswer: Math.max(0, prompt.sent - prompt.yes - prompt.no - prompt.waiting),
      yesRate: prompt.sent ? Math.round((prompt.yes / prompt.sent) * 1000) / 10 : null,
    },
    refused,
    pendingApprovals,
  };
}

// ---- History ----------------------------------------------------------------------------------

function eventFilter({ brand, kind, source, to, from, until, contact }) {
  return {
    ...(brand ? { brand } : {}),
    ...(kind ? { kind } : {}),
    ...(source ? { source } : {}),
    ...(to ? { to } : {}),
    ...(contact ? { contact } : {}),
    ...((from || until) && {
      at: { ...(from ? { $gte: new Date(from) } : {}), ...(until ? { $lt: new Date(until) } : {}) },
    }),
  };
}

async function decorate(events) {
  const [contacts, people] = await Promise.all([
    AudienceContact.find({ _id: { $in: events.map((event) => event.contact) } })
      .select('name phoneMasked brand')
      .lean(),
    User.find({ _id: { $in: events.map((event) => event.by).filter(Boolean) } })
      .select('name')
      .lean(),
  ]);
  const contactById = new Map(contacts.map((contact) => [String(contact._id), contact]));
  const names = new Map(people.map((person) => [String(person._id), person.name]));
  return events.map((event) => {
    const contact = contactById.get(String(event.contact));
    return {
      id: idOf(event),
      contact: { id: idOf(event.contact), name: contact?.name || null, phone: contact?.phoneMasked ?? null },
      brand: event.brand,
      kind: event.kind,
      from: event.from,
      to: event.to,
      source: event.source,
      sourceLabel: SOURCE_LABEL.get(event.source) ?? event.source,
      channel: event.channel ?? null,
      wordingVersion: event.wordingVersion ?? null,
      wordingText: event.wordingText ?? null,
      reference: event.reference ?? null,
      capturedAt: event.capturedAt ?? null,
      evidence: event.evidence ?? null,
      reason: event.reason ?? null,
      note: event.note ?? null,
      outcome: event.outcome ?? null,
      by: event.by ? (names.get(String(event.by)) ?? 'Someone') : 'System',
      at: event.at,
    };
  });
}

/** Every consent, request and do-not-contact record, newest first. */
export async function listConsentEvents(actor, query) {
  requireEvidence(actor);
  const filter = eventFilter(query);
  const [events, total] = await Promise.all([
    AudienceConsentEvent.find(filter)
      .sort({ at: -1, _id: -1 })
      .skip(skipFor(query))
      .limit(query.limit)
      .lean(),
    AudienceConsentEvent.countDocuments(filter),
  ]);
  return { events: await decorate(events), pagination: paginationMeta(query, total) };
}

/** The consent collection report: the same records as a CSV (numbers masked). Logged. */
export async function exportConsentEvents(actor, query, requestInfo) {
  requireEvidence(actor);
  const filter = eventFilter(query);
  const max = config.leads.exportMaxRows;
  const total = await AudienceConsentEvent.countDocuments(filter);
  if (total > max) {
    throw ApiError.badRequest(
      `At most ${max.toLocaleString('en-IN')} records per report: pick a shorter period`,
      {
        code: 'EXPORT_TOO_LARGE',
      },
    );
  }
  const lines = [
    [
      'Recorded at',
      'Brand',
      'Contact',
      'Phone (masked)',
      'Record',
      'From',
      'To',
      'Source',
      'Channel',
      'Wording version',
      'Wording',
      'Reference',
      'Agreed or stopped at',
      'Evidence',
      'Outcome',
      'By',
      'Note',
    ],
  ];
  let after = null;
  for (;;) {
    const batch = await AudienceConsentEvent.find({ ...filter, ...(after ? { _id: { $lt: after } } : {}) })
      .sort({ _id: -1 })
      .limit(1000)
      .lean();
    if (!batch.length) break;
    after = batch.at(-1)._id;
    for (const event of await decorate(batch)) {
      lines.push([
        event.at.toISOString(),
        event.brand,
        event.contact.name ?? '',
        event.contact.phone ?? '',
        event.kind,
        event.from ?? '',
        event.to,
        event.sourceLabel ?? '',
        event.channel ?? '',
        event.wordingVersion ?? '',
        event.wordingText ?? '',
        event.reference ?? '',
        event.capturedAt ? new Date(event.capturedAt).toISOString() : '',
        event.evidence ?? event.reason ?? '',
        event.outcome ?? '',
        event.by,
        event.note ?? '',
      ]);
    }
  }
  await recordAudit({
    actor,
    action: AUDIT_ACTIONS.AUDIENCE_EXPORT,
    changes: { what: 'consent records', rows: lines.length - 1, brand: query.brand ?? 'all' },
    requestInfo,
  });
  const body = lines.map((line) => line.map(csvCell).join(',')).join('\r\n');
  return {
    filename: `consent-records-${new Date().toISOString().slice(0, 10)}.csv`,
    csv: `\uFEFF${body}\r\n`,
  };
}

/** Consent requests sent, newest first (for the Consent → Requests list). */
export async function listConsentPrompts(actor, query) {
  requireEvidence(actor);
  const filter = {
    ...(query.brand ? { brand: query.brand } : {}),
    ...(query.status ? { status: query.status } : {}),
  };
  const [prompts, total] = await Promise.all([
    AudienceConsentPrompt.find(filter).sort({ sentAt: -1 }).skip(skipFor(query)).limit(query.limit).lean(),
    AudienceConsentPrompt.countDocuments(filter),
  ]);
  const [contacts, people] = await Promise.all([
    AudienceContact.find({
      brand: { $in: [...new Set(prompts.map((p) => p.brand))] },
      phoneHash: { $in: prompts.map((p) => p.phoneHash) },
    })
      .select('brand phoneHash name phoneMasked')
      .lean(),
    User.find({ _id: { $in: prompts.map((p) => p.sentBy).filter(Boolean) } })
      .select('name')
      .lean(),
  ]);
  const contactByKey = new Map(contacts.map((c) => [`${c.brand}|${c.phoneHash}`, c]));
  const names = new Map(people.map((person) => [String(person._id), person.name]));
  const now = new Date();
  return {
    prompts: prompts.map((prompt) => {
      const contact = contactByKey.get(`${prompt.brand}|${prompt.phoneHash}`);
      const waiting = [PROMPT_STATUSES.SENT, PROMPT_STATUSES.SENDING].includes(prompt.status);
      return {
        id: idOf(prompt),
        brand: prompt.brand,
        contact: contact
          ? { id: idOf(contact), name: contact.name || null, phone: contact.phoneMasked }
          : null,
        lead: idOf(prompt.lead),
        status: waiting && prompt.validUntil <= now ? 'expired' : prompt.status,
        outcome: prompt.outcome ?? null,
        wordingVersion: prompt.wordingVersion,
        auto: Boolean(prompt.auto),
        resubscribeRequest: Boolean(prompt.resubscribeRequest),
        sentBy: prompt.sentBy ? (names.get(String(prompt.sentBy)) ?? 'Someone') : 'Automatic',
        sentAt: prompt.sentAt,
        answeredAt: prompt.answeredAt ?? null,
        error: prompt.error ?? null,
      };
    }),
    pagination: paginationMeta(query, total),
  };
}
