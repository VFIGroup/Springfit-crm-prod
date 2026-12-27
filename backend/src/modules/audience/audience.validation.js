/**
 * Request schemas for /whatsapp/audience. Condition trees are only shape-checked here (an object
 * with a bounded size); segment.compiler.js checks every field, operator and value.
 */
import { z } from 'zod';
import { LEAD_BRAND_KEYS, LEAD_SOURCES, LEAD_STATUSES } from '#constants/leads.js';
import { objectId, paginationQuery } from '#utils/validation.js';
import {
  AUDIENCE_LIMITS as LIMITS,
  ALL_CONSENT_SOURCE_KEYS,
  CONSENT_CHANNEL_KEYS,
  CONSENT_SOURCE_KEYS,
  CONSENT_STATUS_KEYS,
  CONTACT_ORIGIN_KEYS,
  CONTACT_SORTS,
  SEGMENT_TYPES,
  SUPPRESSION_REASON_KEYS,
  TAG_COLORS,
} from './audience.constants.js';
import { IMPORT_COUNTRIES, IMPORT_FIELDS } from './import.service.js';

const brand = z.enum(LEAD_BRAND_KEYS);
const id = (label) => objectId(label);
const ids = (label, max = LIMITS.bulkIds) => z.array(objectId(label)).min(1).max(max);
const text = (max) => z.string().trim().max(max);
const name = (label, max) => z.string().trim().min(1, `${label} is required`).max(max);

// A condition tree: any JSON object, but small (the compiler does the real checking).
const conditions = z
  .any()
  .refine(
    (value) => value && typeof value === 'object' && !Array.isArray(value),
    'Conditions must be a group',
  )
  .refine((value) => JSON.stringify(value).length <= 20_000, 'These conditions are too large');

const params = z.object({ id: id('Id') });

const day = z
  .string()
  .datetime({ offset: true })
  .or(z.string().regex(/^\d{4}-\d{2}-\d{2}$/));
/** Who a campaign goes to: any mix of sources, minus excluded segments (also used by Campaigns). */
export const audienceSelection = {
  segmentIds: z.array(id('Segment')).max(LIMITS.snapshotSegments).default([]),
  excludeSegmentIds: z.array(id('Segment')).max(LIMITS.snapshotSegments).default([]),
  leadFilters: z
    .object({
      city: text(80).optional(),
      state: text(80).optional(),
      status: z
        .array(z.enum(Object.values(LEAD_STATUSES)))
        .max(20)
        .optional(),
      source: z
        .array(z.enum(Object.values(LEAD_SOURCES)))
        .max(20)
        .optional(),
      assignedTo: z.array(id('Sales executive')).max(50).optional(),
      from: day.optional(),
      to: day.optional(),
    })
    .strict()
    .nullable()
    .optional(),
  leadIds: z.array(id('Lead')).max(LIMITS.snapshotLeads).default([]),
  importIds: z.array(id('Import')).max(LIMITS.snapshotImports).default([]),
};
const someone = (body) =>
  Boolean(body.segmentIds.length || body.leadFilters || body.leadIds.length || body.importIds.length);
const SOMEONE = { message: 'Pick at least one segment, lead filter, lead or import', path: ['segmentIds'] };
const pageQuery = {
  page: paginationQuery.page,
  limit: z.coerce.number().int().min(1).max(LIMITS.pageSize).default(25),
};

/** The contacts list's filters (also the "everyone matching" target of bulk actions). */
const contactFilters = z.object({
  brand: brand.optional(),
  q: text(80).optional(),
  consent: z.enum(CONSENT_STATUS_KEYS).optional(),
  tag: id('Tag').optional(),
  origin: z.enum(CONTACT_ORIGIN_KEYS).optional(),
  segment: id('Segment').optional(),
  eligibility: z.enum(['eligible', 'reachable', 'not_eligible']).optional(),
  suppressed: z.enum(['yes']).optional(),
});

const sortQuery = {
  sort: z.enum(Object.keys(CONTACT_SORTS)).default('lastInteraction'),
  dir: z.enum(['asc', 'desc']).default('desc'),
};

export const schemas = {
  config: { query: z.object({ brand: brand.optional() }) },
  overview: { query: z.object({ brand: brand.optional() }) },
  contacts: { query: contactFilters.extend({ ...pageQuery, ...sortQuery }) },
  contact: { params },
  exportContacts: {
    body: z
      .object({
        filters: contactFilters.default({}),
        reason: name('A reason', 300),
      })
      .strict(),
  },
  tagContacts: {
    body: z
      .object({
        brand,
        contactIds: ids('Contact').optional(),
        filter: contactFilters.optional(),
        add: z.array(id('Tag')).max(10).default([]),
        remove: z.array(id('Tag')).max(10).default([]),
      })
      .strict()
      .refine((body) => Boolean(body.contactIds) !== Boolean(body.filter), 'Pick contacts, or use the filter')
      .refine((body) => body.add.length + body.remove.length > 0, 'Pick a tag to add or remove'),
  },
  consent: {
    body: z
      .object({
        contactIds: ids('Contact'),
        // Staff can only record opt-outs; opting in is the person's own action.
        status: z.literal('opted_out', { error: 'Consent can’t be recorded by hand: only opt-outs' }),
        source: z.enum(CONSENT_SOURCE_KEYS),
        purpose: text(120).optional(),
        evidence: text(LIMITS.evidence).optional(),
      })
      .strict(),
  },

  // ---- Consent collection ----
  wordings: { query: z.object({ brand: brand.optional() }) },
  createWording: {
    body: z
      .object({
        brand,
        channel: z.enum(CONSENT_CHANNEL_KEYS),
        text: name('The wording', LIMITS.wordingText),
        yesLabel: text(LIMITS.wordingButton).optional(),
        noLabel: text(LIMITS.wordingButton).optional(),
        checkboxKey: text(100).optional(),
        formIds: z
          .array(
            z
              .string()
              .trim()
              .regex(/^\d{1,32}$/, 'A Meta form id is a number'),
          )
          .max(50)
          .optional(),
        note: text(300).optional(),
      })
      .strict(),
  },
  wording: { params },
  consentSettings: {
    params: z.object({ brand }),
    body: z
      .object({
        manualPrompts: z.boolean().optional(),
        autoPrompts: z.boolean().optional(),
        cooldownDays: z.coerce.number().int().min(7).max(365).optional(),
      })
      .strict(),
  },
  consentAnalytics: {
    query: z.object({
      brand: brand.optional(),
      days: z.coerce
        .number()
        .int()
        .refine((value) => [7, 30, 90].includes(value), 'Pick 7, 30 or 90 days')
        .default(30),
    }),
  },
  consentEvents: {
    query: z.object({
      brand: brand.optional(),
      kind: z.enum(['consent', 'suppression', 'prompt']).optional(),
      source: z.enum(ALL_CONSENT_SOURCE_KEYS).optional(),
      to: text(30).optional(),
      from: day.optional(),
      until: day.optional(),
      ...pageQuery,
    }),
  },
  consentPrompts: {
    query: z.object({
      brand: brand.optional(),
      status: z.enum(['sending', 'sent', 'failed', 'answered_yes', 'answered_no']).optional(),
      ...pageQuery,
    }),
  },
  consentImports: {
    query: z.object({
      brand: brand.optional(),
      kind: z.enum(['opt_out', 'opt_in']).optional(),
      status: text(30).optional(),
      ...pageQuery,
    }),
  },
  createConsentImport: {
    body: z
      .object({
        kind: z.enum(['opt_out', 'opt_in']),
        brand,
        origin: name('Where the file comes from', 60),
        fileName: name('The file name', 200),
        totalRows: z.coerce.number().int().min(1).max(LIMITS.consentImportRows),
        defaultCountry: z.enum(IMPORT_COUNTRIES.map((country) => country.key)).default('IN'),
        note: text(500).optional(),
      })
      .strict(),
  },
  consentImport: {
    params,
    query: z.object({
      status: z.enum(['valid', 'invalid', 'duplicate', 'blocked']).optional(),
      ...pageQuery,
    }),
  },
  consentImportRows: {
    params,
    body: z
      .object({
        rows: z
          .array(
            z
              .object({
                rowNumber: z.number().int().min(1),
                phone: z.union([z.string().max(60), z.number()]).optional(),
                at: z.union([z.string().max(60), z.number()]).optional(),
                method: z.string().max(80).optional(),
                wording: z.string().max(2000).optional(),
                preTicked: z.union([z.string().max(30), z.boolean(), z.number()]).optional(),
                reference: z.string().max(300).optional(),
                note: z.string().max(500).optional(),
              })
              .strict(),
          )
          .min(1)
          .max(LIMITS.importChunk),
      })
      .strict(),
  },
  approveConsentImport: { params, body: z.object({ note: text(500).optional() }).strict() },
  rejectConsentImport: { params, body: z.object({ note: name('A reason', 500) }).strict() },
  consentSample: { query: z.object({ kind: z.enum(['opt_out', 'opt_in']).default('opt_in') }) },
  suppress: {
    body: z
      .object({
        contactIds: ids('Contact').optional(),
        brand: z.union([brand, z.literal('all')]).optional(),
        phones: z.array(z.string().max(40)).min(1).max(LIMITS.suppressionPaste).optional(),
        defaultCountry: z.enum(IMPORT_COUNTRIES.map((country) => country.key)).default('IN'),
        reason: z.enum(SUPPRESSION_REASON_KEYS),
        note: text(300).optional(),
      })
      .strict()
      .refine(
        (body) => (body.contactIds ? !body.phones : Boolean(body.phones && body.brand)),
        'Pick contacts, or paste numbers and choose the brand',
      ),
  },
  lift: { body: z.object({ contactIds: ids('Contact'), note: name('A note', 300) }).strict() },
  suppressionList: {
    query: z.object({
      brand: brand.optional(),
      q: text(80).optional(),
      kind: z.enum(['suppressed', 'opted_out', 'all']).default('all'),
      ...pageQuery,
    }),
  },

  segments: {
    query: z.object({
      brand: brand.optional(),
      status: z.enum(['active', 'archived']).default('active'),
      type: z.enum(Object.values(SEGMENT_TYPES)).optional(),
      q: text(80).optional(),
      sort: z.enum(['updated', 'name', 'contacts']).default('updated'),
      ...pageQuery,
    }),
  },
  segment: { params },
  createSegment: {
    body: z
      .object({
        brand,
        name: name('A name', LIMITS.name),
        description: text(LIMITS.description).optional(),
        type: z.enum(Object.values(SEGMENT_TYPES)),
        conditions: conditions.optional(),
        // Static only: the first members.
        contactIds: ids('Contact').optional(),
        filter: contactFilters.optional(),
      })
      .strict()
      .refine(
        (body) => body.type === SEGMENT_TYPES.STATIC || body.conditions,
        'A dynamic segment needs conditions',
      )
      .refine((body) => body.type === SEGMENT_TYPES.STATIC || (!body.contactIds && !body.filter), {
        message: 'A dynamic segment has conditions, not picked contacts',
      }),
  },
  updateSegment: {
    params,
    body: z
      .object({
        name: name('A name', LIMITS.name).optional(),
        description: text(LIMITS.description).optional(),
        conditions: conditions.optional(),
      })
      .strict()
      .refine((body) => Object.keys(body).length > 0, 'Nothing to change'),
  },
  previewSegment: {
    body: z
      .object({
        brand,
        type: z.enum(Object.values(SEGMENT_TYPES)).default(SEGMENT_TYPES.DYNAMIC),
        conditions: conditions.optional(),
        segmentId: id('Segment').optional(),
        page: z.coerce.number().int().min(1).max(1000).default(1),
        limit: z.coerce.number().int().min(1).max(50).default(10),
        ...sortQuery,
      })
      .strict(),
  },
  members: {
    params,
    body: z
      .object({
        action: z.enum(['add', 'remove']),
        contactIds: ids('Contact').optional(),
        filter: contactFilters.optional(),
        conditions: conditions.optional(),
      })
      .strict()
      .refine(
        (body) => [body.contactIds, body.filter, body.conditions].filter(Boolean).length === 1,
        'Pick contacts, use the filter, or give conditions',
      ),
  },

  tags: {
    query: z.object({
      brand: brand.optional(),
      status: z.enum(['active', 'archived', 'all']).default('active'),
      q: text(40).optional(),
    }),
  },
  createTag: {
    body: z
      .object({
        brand,
        name: name('A name', 40),
        color: z.enum(TAG_COLORS).default('lavender'),
        description: text(200).optional(),
      })
      .strict(),
  },
  updateTag: {
    params,
    body: z
      .object({
        name: name('A name', 40).optional(),
        color: z.enum(TAG_COLORS).optional(),
        description: text(200).optional(),
        archived: z.boolean().optional(),
      })
      .strict()
      .refine((body) => Object.keys(body).length > 0, 'Nothing to change'),
  },

  imports: { query: z.object({ brand: brand.optional(), ...pageQuery }) },
  importId: { params },
  createImport: {
    body: z
      .object({
        brand,
        fileName: name('The file name', 200),
        totalRows: z.number().int().min(1).max(LIMITS.importRows),
        defaultCountry: z.enum(IMPORT_COUNTRIES.map((country) => country.key)).default('IN'),
        fields: z
          .array(z.enum(IMPORT_FIELDS.map((field) => field.key)))
          .max(IMPORT_FIELDS.length)
          .default([]),
        // Other columns to keep (encrypted, 30 days) for personalising campaigns.
        columns: z
          .array(name('The column name', LIMITS.importColumnName))
          .max(LIMITS.importColumns)
          .default([]),
        options: z
          .object({
            tags: z.array(id('Tag')).max(10).default([]),
            segment: id('Segment').optional(),
            consent: z.enum(['none', 'opt_out']).default('none'),
          })
          .strict()
          .default({ tags: [], consent: 'none' }),
      })
      .strict(),
  },
  importRows: {
    params,
    body: z
      .object({
        rows: z
          .array(
            z
              .object({
                rowNumber: z.number().int().min(1).max(1_000_000),
                phone: z.union([z.string().max(60), z.number()]).optional(),
                name: z.string().max(500).optional(),
                city: z.string().max(500).optional(),
                state: z.string().max(500).optional(),
                tags: z.string().max(500).optional(),
                columns: z.record(z.string().max(100), z.string().max(2000)).optional(),
              })
              .strict(),
          )
          .min(1)
          .max(LIMITS.importChunk),
      })
      .strict(),
  },

  campaignSegments: { query: z.object({ brand }) },
  campaignAudience: {
    body: z
      .object({
        brand,
        ...audienceSelection,
      })
      .strict()
      .refine(someone, SOMEONE),
  },
  campaignResolve: {
    body: z
      .object({
        brand,
        ...audienceSelection,
        after: id('Cursor').optional(),
        limit: z.number().int().min(1).max(1000).default(500),
      })
      .strict()
      .refine(someone, SOMEONE),
  },
  createSnapshot: {
    body: z
      .object({
        brand,
        ...audienceSelection,
        campaignRef: text(100).optional(),
      })
      .strict()
      .refine(someone, SOMEONE),
  },
  snapshot: { params },
  snapshotPage: {
    params,
    query: z.object({
      after: z.coerce.number().int().min(0).default(0),
      limit: z.coerce.number().int().min(1).max(1000).default(500),
    }),
  },
};
