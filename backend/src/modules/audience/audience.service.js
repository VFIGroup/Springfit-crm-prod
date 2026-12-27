/**
 * WhatsApp → Audience: the page's data. The dashboard, the contacts list and one contact's details,
 * the audited phone reveal, CSV export, and the builder's vocabulary (config).
 */
import { once } from 'node:events';
import { config } from '#config/env.js';
import { LEAD_BRANDS } from '#constants/leads.js';
import { PERMISSIONS as P } from '#constants/permissions.js';
import { AUDIT_ACTIONS } from '#modules/audit/audit-log.model.js';
import { recordAudit } from '#modules/audit/audit.service.js';
import { checkRevealLimit } from '#modules/audit/reveal-limit.js';
import { csvCell } from '#modules/lead/lead.export.js';
import { Team } from '#modules/org/team.model.js';
import { User } from '#modules/user/user.model.js';
import { hasPermission } from '#utils/access-control.js';
import { ApiError } from '#utils/api-error.js';
import { istDay, addDays } from '#utils/days.js';
import { formatPhone } from '#utils/phone.js';
import { paginationMeta } from '#utils/pagination.js';
import { andFilters, audienceScopeFilter } from './audience.access.js';
import {
  AUDIENCE_LIMITS,
  ALL_CONSENT_SOURCES,
  CONSENT_CHANNELS,
  CONSENT_SOURCES,
  IMPORT_OPT_IN_METHODS,
  OPT_IN_SOURCE_KEYS,
  OPT_IN_SOURCES,
  CONSENT_STATUS_INFO,
  CONSENT_STATUSES,
  CONTACT_ORIGINS,
  OPERATORS,
  SEGMENT_FIELDS,
  SEGMENT_STATUSES,
  SEGMENT_TYPES,
  SUPPRESSION_REASONS,
  TAG_COLORS,
  WA_ENGAGEMENT,
} from './audience.constants.js';
import { AudienceContact, AudienceImport, AudienceSegment, AudienceTag } from './audience.model.js';
import { AudienceConsentWording } from './consent.model.js';
import { contactQueryFilter, oid, segmentMatchFilter, timedCount } from './audience.query.js';
import { contactLookups, toContactDTO, toContactDTOs, toTagDTO } from './audience.serializer.js';
import { syncStatus } from './audience.sync.js';
import { phonesFor } from './campaign-audience.service.js';
import { consentHistory } from './consent.service.js';
import { IMPORT_COUNTRIES, IMPORT_FIELDS } from './import.service.js';
import { contactsPage } from './segment.service.js';

const idOf = (value) => (value ? String(value._id ?? value) : null);
const DAY_MS = 24 * 60 * 60 * 1000;

/** What the segment builder, filters and forms offer (fields only where the CRM has the data). */
export async function audienceConfig(actor, { brand }) {
  const scope = audienceScopeFilter(actor);
  const [assignees, teams, tags] = await Promise.all([
    AudienceContact.distinct(
      'assignedTo',
      andFilters(scope, brand ? { brand } : {}, { assignedTo: { $ne: null } }),
    ),
    Team.find({ isActive: true }).select('name brand').sort({ name: 1 }).lean(),
    AudienceTag.find(brand ? { brand } : {})
      .sort({ nameKey: 1 })
      .lean(),
  ]);
  const people = await User.find({ _id: { $in: assignees.slice(0, 1000) } })
    .select('name isActive')
    .sort({ name: 1 })
    .lean();
  return {
    brands: LEAD_BRANDS,
    fields: SEGMENT_FIELDS.map(({ path: _path, ...field }) => field),
    operators: OPERATORS,
    consentStatuses: CONSENT_STATUS_INFO,
    // What staff may record: opt-outs only. Opt-ins come from the person (see optInSources).
    consentSources: CONSENT_SOURCES,
    optInSources: OPT_IN_SOURCES,
    // Every source, for labels in the history.
    allConsentSources: ALL_CONSENT_SOURCES,
    consentChannels: CONSENT_CHANNELS,
    optInMethods: IMPORT_OPT_IN_METHODS,
    suppressionReasons: SUPPRESSION_REASONS,
    origins: CONTACT_ORIGINS,
    engagement: WA_ENGAGEMENT,
    tagColors: TAG_COLORS,
    importFields: IMPORT_FIELDS,
    importCountries: IMPORT_COUNTRIES,
    limits: {
      maxDepth: AUDIENCE_LIMITS.maxDepth,
      maxRules: AUDIENCE_LIMITS.maxRules,
      maxListValues: AUDIENCE_LIMITS.maxListValues,
      bulkIds: AUDIENCE_LIMITS.bulkIds,
      importChunk: AUDIENCE_LIMITS.importChunk,
      importRows: AUDIENCE_LIMITS.importRows,
      importColumns: AUDIENCE_LIMITS.importColumns,
      importColumnDays: AUDIENCE_LIMITS.importColumnDays,
      wordingText: AUDIENCE_LIMITS.wordingText,
      wordingButton: AUDIENCE_LIMITS.wordingButton,
      promptValidDays: AUDIENCE_LIMITS.promptValidDays,
      consentImportRows: AUDIENCE_LIMITS.consentImportRows,
      optInMaxAgeDays: AUDIENCE_LIMITS.optInMaxAgeDays,
      suppressionPaste: AUDIENCE_LIMITS.suppressionPaste,
      exportRows: config.leads.exportMaxRows,
    },
    people: people.map((person) => ({
      id: idOf(person),
      name: person.name,
      active: person.isActive !== false,
    })),
    teams: teams.map((team) => ({ id: idOf(team), name: team.name, brand: team.brand })),
    tags: tags.map((tag) => ({ ...toTagDTO(tag), brand: tag.brand })),
  };
}

const sumIf = (condition) => ({ $sum: { $cond: [condition, 1, 0] } });
const IS_SUPPRESSED = { $eq: ['$suppression.active', true] };
const IS_OPTED_OUT = { $eq: ['$consent.status', CONSENT_STATUSES.OPTED_OUT] };
// Opted in with accepted evidence (audience.query.js hasValidConsent).
const IS_OPTED_IN = {
  $and: [
    { $eq: ['$consent.status', CONSENT_STATUSES.OPTED_IN] },
    { $in: [{ $ifNull: ['$consent.source', ''] }, [...OPT_IN_SOURCE_KEYS]] },
  ],
};
const IS_CAPABLE = { $eq: ['$whatsappCapable', true] };

/** The dashboard: totals, consent, growth over 30 days, brands, origins and the newest contacts. */
export async function overview(actor, { brand }) {
  const base = andFilters(audienceScopeFilter(actor), brand ? { brand } : {});
  const now = new Date();
  const since30 = new Date(now.getTime() - 30 * DAY_MS);
  const since60 = new Date(now.getTime() - 60 * DAY_MS);
  const since7 = new Date(now.getTime() - 7 * DAY_MS);
  const [facets] = await AudienceContact.aggregate([
    { $match: base },
    {
      $facet: {
        totals: [
          {
            $group: {
              _id: null,
              contacts: { $sum: 1 },
              whatsappCapable: sumIf(IS_CAPABLE),
              reachable: sumIf({ $and: [IS_CAPABLE, { $not: [IS_OPTED_OUT] }, { $not: [IS_SUPPRESSED] }] }),
              eligible: sumIf({ $and: [IS_CAPABLE, IS_OPTED_IN, { $not: [IS_SUPPRESSED] }] }),
              optedIn: sumIf(IS_OPTED_IN),
              optedOut: sumIf(IS_OPTED_OUT),
              unknown: sumIf({ $and: [{ $not: [IS_OPTED_IN] }, { $not: [IS_OPTED_OUT] }] }),
              suppressed: sumIf(IS_SUPPRESSED),
              added7: sumIf({ $gte: ['$firstSeenAt', since7] }),
              added30: sumIf({ $gte: ['$firstSeenAt', since30] }),
              addedPrevious30: sumIf({
                $and: [{ $gte: ['$firstSeenAt', since60] }, { $lt: ['$firstSeenAt', since30] }],
              }),
            },
          },
        ],
        growth: [
          { $match: { firstSeenAt: { $gte: since30 } } },
          {
            $group: {
              _id: { $dateToString: { format: '%Y-%m-%d', date: '$firstSeenAt', timezone: '+05:30' } },
              count: { $sum: 1 },
            },
          },
        ],
        brands: [
          {
            $group: {
              _id: '$brand',
              contacts: { $sum: 1 },
              eligible: sumIf({ $and: [IS_CAPABLE, IS_OPTED_IN, { $not: [IS_SUPPRESSED] }] }),
            },
          },
        ],
        origins: [{ $unwind: '$origins' }, { $group: { _id: '$origins', count: { $sum: 1 } } }],
      },
    },
  ]).option({ maxTimeMS: 20_000 });

  const totals = facets.totals[0] ?? {};
  delete totals._id;
  const byDay = new Map(facets.growth.map((row) => [row._id, row.count]));
  const today = istDay(now);
  const growth = Array.from({ length: 30 }, (_, index) => {
    const day = addDays(today, index - 29);
    return { day, added: byDay.get(day) ?? 0 };
  });
  const [recent, segments, tags, imports, sync] = await Promise.all([
    AudienceContact.find(base).sort({ firstSeenAt: -1, _id: -1 }).limit(6).lean(),
    AudienceSegment.aggregate([
      { $match: { status: SEGMENT_STATUSES.ACTIVE, ...(brand ? { brand } : {}) } },
      { $group: { _id: '$type', count: { $sum: 1 } } },
    ]),
    AudienceTag.countDocuments({ archived: false, ...(brand ? { brand } : {}) }),
    AudienceImport.countDocuments({ status: 'completed', ...(brand ? { brand } : {}) }),
    syncStatus(),
  ]);
  const segmentCounts = Object.fromEntries(segments.map((row) => [row._id, row.count]));
  const added30 = totals.added30 ?? 0;
  const previous = totals.addedPrevious30 ?? 0;
  return {
    brand: brand ?? null,
    totals: {
      contacts: totals.contacts ?? 0,
      whatsappCapable: totals.whatsappCapable ?? 0,
      reachable: totals.reachable ?? 0,
      eligible: totals.eligible ?? 0,
      optedIn: totals.optedIn ?? 0,
      optedOut: totals.optedOut ?? 0,
      unknown: totals.unknown ?? 0,
      suppressed: totals.suppressed ?? 0,
      segments: (segmentCounts.static ?? 0) + (segmentCounts.dynamic ?? 0),
      staticSegments: segmentCounts.static ?? 0,
      dynamicSegments: segmentCounts.dynamic ?? 0,
      tags,
      imports,
    },
    growth: {
      days: growth,
      added7: totals.added7 ?? 0,
      added30,
      previous30: previous,
      // Change against the 30 days before (null when there is nothing to compare with).
      changePct: previous > 0 ? Math.round(((added30 - previous) / previous) * 1000) / 10 : null,
    },
    brands: LEAD_BRANDS.map((item) => {
      const row = facets.brands.find((entry) => entry._id === item.key);
      return {
        brand: item.key,
        label: item.label,
        contacts: row?.contacts ?? 0,
        eligible: row?.eligible ?? 0,
      };
    }),
    origins: CONTACT_ORIGINS.map((origin) => ({
      origin: origin.key,
      label: origin.label,
      count: facets.origins.find((row) => row._id === origin.key)?.count ?? 0,
    })),
    recent: await toContactDTOs(recent),
    sync,
  };
}

export async function listContacts(actor, query) {
  const filter = await contactQueryFilter(actor, query);
  const [contacts, total] = await Promise.all([contactsPage(filter, query), timedCount(filter)]);
  return { contacts, pagination: paginationMeta(query, total) };
}

async function findContactInScope(actor, id) {
  const contact = await AudienceContact.findOne(
    andFilters({ _id: oid(id) }, audienceScopeFilter(actor)),
  ).lean();
  if (!contact) throw ApiError.notFound('Contact not found');
  return contact;
}

/** One contact: details, tags, every segment they are in (static and dynamic), consent history. */
export async function getContact(actor, id) {
  const contact = await findContactInScope(actor, id);
  const lookups = await contactLookups([contact]);
  const dynamic = await AudienceSegment.find({
    brand: contact.brand,
    type: SEGMENT_TYPES.DYNAMIC,
    status: SEGMENT_STATUSES.ACTIVE,
  })
    .select('name type brand conditions')
    .limit(200)
    .lean();
  const now = new Date();
  const matches = await Promise.all(
    dynamic.map((segment) =>
      AudienceContact.exists(andFilters({ _id: contact._id }, segmentMatchFilter(segment, { now })))
        .then((found) => (found ? segment : null))
        .catch(() => null),
    ),
  );
  const dto = toContactDTO(contact, lookups);
  return {
    contact: {
      ...dto,
      segments: [
        ...dto.segments,
        ...matches
          .filter(Boolean)
          .map((segment) => ({ id: idOf(segment), name: segment.name, type: 'dynamic' })),
      ],
      imported: contact.imported?.at
        ? {
            name: contact.imported.name,
            city: contact.imported.city,
            state: contact.imported.state,
            at: contact.imported.at,
          }
        : null,
      consent: {
        ...dto.consent,
        purpose: contact.consent?.purpose ?? null,
        evidence: contact.consent?.evidence ?? null,
        // Structured evidence of the latest decision.
        channel: contact.consent?.channel ?? null,
        wordingVersion: contact.consent?.wordingVersion ?? null,
        wordingText: contact.consent?.wording
          ? ((await AudienceConsentWording.findById(contact.consent.wording).select('text').lean())?.text ??
            null)
          : null,
        reference: contact.consent?.reference ?? null,
        promptedAt: contact.consent?.promptedAt ?? null,
        declinedAt: contact.consent?.declinedAt ?? null,
        recordedStatus: contact.consent?.status ?? 'unknown',
      },
      suppression: contact.suppression?.active
        ? {
            active: true,
            reason: contact.suppression.reason,
            note: contact.suppression.note,
            at: contact.suppression.at,
          }
        : { active: false },
      waLastMessageAt: contact.waLastMessageAt ?? null,
      lastEnquiryAt: contact.lastEnquiryAt ?? null,
      syncedAt: contact.syncedAt ?? null,
      history: await consentHistory(contact._id),
    },
  };
}

/**
 * The full number of one contact, for someone with audience.contact.reveal. Logged every time;
 * people without lead.phone.view share the daily reveal limit with lead and customer reveals.
 */
export async function revealContact(actor, id, requestInfo) {
  const contact = await findContactInScope(actor, id);
  const unlimited = hasPermission(actor, P.LEAD_PHONE_VIEW);
  const remaining = unlimited ? null : (await checkRevealLimit(actor, contact._id)).remaining;
  const phones = await phonesFor([contact]);
  const e164 = phones.get(String(contact._id));
  if (!e164) throw ApiError.notFound('This contact’s number is no longer in the CRM');
  await recordAudit({
    actor,
    action: AUDIT_ACTIONS.AUDIENCE_CONTACT_REVEAL,
    target: { type: 'audience_contact', id: contact._id },
    changes: { brand: contact.brand },
    requestInfo,
  });
  return {
    phone: formatPhone(e164),
    dial: e164,
    remaining,
    limit: unlimited ? null : config.leads.phoneRevealDailyLimit,
  };
}

const CONSENT_LABEL = Object.fromEntries(CONSENT_STATUS_INFO.map((item) => [item.key, item.label]));
const BRAND_LABEL = Object.fromEntries(LEAD_BRANDS.map((item) => [item.key, item.label]));
const day = (value) => (value ? istDay(new Date(value)) : '');

const EXPORT_COLUMNS = [
  ['Name', (c) => c.name],
  ['Phone (masked)', (c) => c.phone],
  ['Brand', (c) => BRAND_LABEL[c.brand] ?? c.brand],
  ['City', (c) => c.city],
  ['State', (c) => c.state],
  ['Lead source', (c) => c.leadSource ?? ''],
  ['Lead status', (c) => c.leadStatus ?? ''],
  ['Assigned to', (c) => c.assignedTo?.name ?? ''],
  ['Team', (c) => c.team?.name ?? ''],
  ['Product interest', (c) => c.interest ?? ''],
  ['Last interaction', (c) => day(c.lastInteractionAt)],
  ['Last purchase', (c) => day(c.lastPurchase?.at)],
  ['Orders', (c) => c.orderCount],
  ['Total spent', (c) => c.totalSpent],
  ['WhatsApp consent', (c) => CONSENT_LABEL[c.consent.status] ?? c.consent.status],
  ['Do not contact', (c) => (c.suppression.active ? 'Yes' : '')],
  ['Eligible for campaigns', (c) => (c.eligible ? 'Yes' : 'No')],
  ['Tags', (c) => c.tags.map((tag) => tag.name).join(', ')],
];
const csvRow = (cells) => `${cells.map(csvCell).join(',')}\r\n`;

/**
 * Audits, then streams, a CSV of the contacts matching the list's filters. Numbers are always
 * masked (reveal them one at a time). Capped at LEAD_EXPORT_MAX_ROWS rows.
 */
export async function exportContacts(actor, { filters, reason }, requestInfo, res) {
  const filter = await contactQueryFilter(actor, filters);
  const maxRows = config.leads.exportMaxRows;
  const total = await AudienceContact.countDocuments(filter, { limit: maxRows + 1 });
  const rowCount = Math.min(total, maxRows);
  await recordAudit({
    actor,
    action: AUDIT_ACTIONS.AUDIENCE_EXPORT,
    target: { type: 'audience_contact' },
    changes: { reason, rowCount, truncated: total > maxRows, filters: JSON.parse(JSON.stringify(filters)) },
    requestInfo,
  });
  const date = istDay();
  res.status(200);
  res.set({
    'Content-Type': 'text/csv; charset=utf-8',
    'Content-Disposition': `attachment; filename="audience-${filters.brand ?? 'all'}-${date}.csv"`,
    'X-Export-Rows': String(rowCount),
    'X-Export-Truncated': String(total > maxRows),
    'Access-Control-Expose-Headers': 'Content-Disposition, X-Export-Rows, X-Export-Truncated',
  });
  res.write(`\uFEFF${csvRow(EXPORT_COLUMNS.map(([header]) => header))}`);
  if (rowCount > 0) {
    const cursor = AudienceContact.find(filter)
      .sort({ lastInteractionAt: -1, _id: -1 })
      .limit(rowCount)
      .lean()
      .cursor();
    let batch = [];
    const flush = async () => {
      const dtos = await toContactDTOs(batch);
      batch = [];
      for (const dto of dtos) {
        if (!res.write(csvRow(EXPORT_COLUMNS.map(([, read]) => read(dto))))) {
          await Promise.race([once(res, 'drain'), once(res, 'close')]);
        }
      }
    };
    try {
      for await (const contact of cursor) {
        if (res.destroyed) break;
        batch.push(contact);
        if (batch.length >= 500) await flush();
      }
      if (batch.length && !res.destroyed) await flush();
    } finally {
      await cursor.close();
    }
  }
  res.end();
}
