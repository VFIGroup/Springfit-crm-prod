import { z } from 'zod';
import {
  CALL_OUTCOMES,
  DASHBOARD_RANGES,
  IVR_CALL_RESULTS,
  JUNK_REASONS,
  LEAD_BRAND_KEYS,
  LEAD_TYPE_KEYS,
  LEAD_LIMITS,
  LEAD_SOURCES,
  ACTIVE_LEAD_STATUSES,
  LEAD_STATUSES,
  LEAD_VIEWS,
  SALE_LIMITS,
} from '#constants/leads.js';
import { idParams, objectId, paginationQuery, requiredString } from '#utils/validation.js';

const optionalText = (max, label) =>
  z
    .string({ error: `${label} must be text` })
    .trim()
    .max(max, `${label} must be at most ${max} characters`)
    .optional();

const campaignField = optionalText(LEAD_LIMITS.campaignField, 'Campaign field');

/**
 * What any source hands to ingestLead(). Integrations (Meta, Google…) map their payloads to
 * this shape; it is validated again inside ingestLead, because webhook data is untrusted.
 */
export const leadIntakeInput = z.object({
  name: requiredString('Name')
    .trim()
    .min(1, 'Name is required')
    .max(LEAD_LIMITS.name, `Name must be at most ${LEAD_LIMITS.name} characters`),
  phone: requiredString('Phone').trim().min(1, 'Phone is required').max(32, 'Phone number is too long'),
  email: z
    .string({ error: 'Email must be text' })
    .trim()
    .toLowerCase()
    .max(254, 'Email is too long')
    .pipe(z.email('Please provide a valid email address'))
    .optional()
    .or(z.literal('').transform(() => undefined)),
  brand: z.enum(LEAD_BRAND_KEYS, { error: 'Choose a brand' }),
  interest: optionalText(LEAD_LIMITS.interest, 'Interest'),
  city: optionalText(LEAD_LIMITS.city, 'City'),
  pincode: z
    .string({ error: 'Pincode must be text' })
    .trim()
    .regex(/^[A-Za-z0-9 -]{3,10}$/, 'Please provide a valid pincode')
    .optional()
    .or(z.literal('').transform(() => undefined)),
  source: z.enum(Object.values(LEAD_SOURCES)),
  sourceRef: z.string().trim().min(1).max(LEAD_LIMITS.sourceRef).optional(),
  receivedAt: z.coerce.date().optional(),
  campaign: z
    .object({
      id: campaignField,
      name: campaignField,
      adSetId: campaignField,
      adSetName: campaignField,
      adId: campaignField,
      adName: campaignField,
      formId: campaignField,
      formName: campaignField,
    })
    .optional(),
  formAnswers: z
    .array(
      z.object({
        question: z.string().trim().max(LEAD_LIMITS.formQuestion),
        answer: z.string().trim().max(LEAD_LIMITS.formAnswer),
      }),
    )
    .max(LEAD_LIMITS.formAnswers)
    .optional(),
  note: optionalText(LEAD_LIMITS.note, 'Note'),
});

// ---- Request schemas ----

export const leadIdSchema = { params: idParams('Lead id') };

export const ivrRecordingSchema = {
  params: z.object({ id: objectId('Lead id'), callId: objectId('Call id') }),
};

/** Added by hand from the Leads page. The source is always "manual". */
export const createLeadSchema = {
  body: leadIntakeInput
    .pick({
      name: true,
      phone: true,
      email: true,
      brand: true,
      interest: true,
      city: true,
      pincode: true,
      note: true,
    })
    .strict(),
};

const dateParam = (label) => z.coerce.date({ error: `${label} must be a valid date` }).optional();

/**
 * One or more of a fixed set: "meta" or "meta,google" in a query string, or an array in a body.
 * Empty means no filter.
 */
const oneOrMore = (values) =>
  z
    .union([z.string(), z.array(z.string())])
    .transform((value) =>
      (Array.isArray(value) ? value : value.split(',')).map((item) => item.trim()).filter(Boolean),
    )
    .pipe(z.array(z.enum(values)).max(values.length))
    .transform((list) => (list.length > 0 ? [...new Set(list)] : undefined))
    .optional();

/** Filters shared by the list and the export. */
const leadFilterFields = {
  view: z.enum(Object.values(LEAD_VIEWS)).default(LEAD_VIEWS.ALL),
  search: z.string().trim().max(100).optional(),
  source: oneOrMore(Object.values(LEAD_SOURCES)),
  brand: oneOrMore(LEAD_BRAND_KEYS),
  leadType: z.enum(LEAD_TYPE_KEYS).optional(),
  status: oneOrMore(Object.values(LEAD_STATUSES)),
  // IVR leads only: call result and MyOperator department.
  call: z.enum(IVR_CALL_RESULTS.map((result) => result.key)).optional(),
  department: z.string().trim().min(1).max(100).optional(),
  ownerId: objectId('Owner').optional(),
  teamId: objectId('Team').optional(),
  from: dateParam('From'),
  to: dateParam('To'),
  sort: z.enum(['newest', 'oldest']).default('newest'),
};

export const listLeadsSchema = {
  query: z.object({
    ...paginationQuery,
    limit: z.coerce.number().int().min(1).max(100).default(25),
    ...leadFilterFields,
  }),
};

/** "Anything new since…?" for the live banner. Takes the list's filters so the count matches the view. */
export const leadUpdatesSchema = {
  query: z.object({
    since: z.coerce.date({ error: 'since must be a valid date' }),
    ...leadFilterFields,
  }),
};

/** The Future tab's summary takes the list's filters (the view is always "future"). */
export const futureSummarySchema = {
  query: z.object({ ...leadFilterFields, view: z.literal(LEAD_VIEWS.FUTURE).optional() }),
};

export const leadActivitySchema = {
  params: idParams('Lead id'),
  query: z.object({ ...paginationQuery, limit: z.coerce.number().int().min(1).max(100).default(50) }),
};

/** Merge another lead for the same person into this one. */
export const mergeLeadSchema = {
  params: idParams('Lead id'),
  body: z.object({ otherId: objectId('Other lead id') }),
};

export const addNoteSchema = {
  params: idParams('Lead id'),
  body: z.object({
    text: requiredString('Note')
      .trim()
      .min(1, 'Write a note first')
      .max(LEAD_LIMITS.note, `Notes can be at most ${LEAD_LIMITS.note} characters`),
  }),
};

// ---- Lead flow ----

const MAX_FOLLOW_UP_DAYS = 400;

/** The status a lead moves to, with what that status needs (callback date / junk reason). */
const statusFields = {
  status: z.enum(ACTIVE_LEAD_STATUSES, { error: 'Choose a status' }),
  followUpAt: z.coerce
    .date({ error: 'Choose a valid callback date' })
    .refine(
      (date) => date.getTime() < Date.now() + MAX_FOLLOW_UP_DAYS * 24 * 60 * 60 * 1000,
      'The callback date is too far ahead',
    )
    .optional(),
  junkReason: z
    .enum(
      JUNK_REASONS.map((reason) => reason.key),
      { error: 'Choose a reason' },
    )
    .optional(),
  junkNote: z
    .string({ error: 'Reason must be text' })
    .trim()
    .max(LEAD_LIMITS.junkNote, `Keep the reason under ${LEAD_LIMITS.junkNote} characters`)
    .optional()
    .transform((value) => value || undefined),
  // For "Sale": what was sold. Checked against the catalogue in lead-sale.service.js.
  sale: z
    .object({
      items: z
        .array(
          z
            .object({
              productId: objectId('Product').optional(),
              name: z
                .string({ error: 'Enter the product' })
                .trim()
                .min(1, 'Enter the product')
                .max(SALE_LIMITS.name, `Keep the product name under ${SALE_LIMITS.name} characters`),
              size: z.string().trim().max(SALE_LIMITS.size).optional().default(''),
              quantity: z.coerce
                .number({ error: 'Enter the quantity' })
                .int('Enter a whole number')
                .min(1, 'At least 1')
                .max(SALE_LIMITS.quantity, `At most ${SALE_LIMITS.quantity}`)
                .default(1),
              unitPrice: z.coerce
                .number({ error: 'Enter the price' })
                .min(1, 'Enter the price')
                .max(SALE_LIMITS.price, 'That price is too high'),
            })
            .strict(),
        )
        .min(1, 'Add the product that was sold')
        .max(SALE_LIMITS.items, `At most ${SALE_LIMITS.items} products`),
    })
    .strict()
    .optional(),
};

export const missedIvrSchema = {
  query: z.object({
    ...paginationQuery,
    limit: z.coerce.number().int().min(1).max(100).default(25),
    search: z.string().trim().max(100).optional(),
  }),
};

export const pickUpSchema = { params: idParams('Lead id') };

// Remarks: required whenever the status changes (checked in the service, which knows if it does).
const remarkField = z
  .string({ error: 'Remarks must be text' })
  .trim()
  .max(LEAD_LIMITS.note, `Remarks can be at most ${LEAD_LIMITS.note} characters`)
  .optional()
  .transform((value) => value || undefined);

export const changeStatusSchema = {
  params: idParams('Lead id'),
  body: z.object({ ...statusFields, note: remarkField }).strict(),
};

export const logCallSchema = {
  params: idParams('Lead id'),
  body: z
    .object({
      outcome: z.enum(
        CALL_OUTCOMES.map((outcome) => outcome.key),
        { error: 'Choose what happened on the call' },
      ),
      note: z
        .string({ error: 'Note must be text' })
        .trim()
        .max(LEAD_LIMITS.note, `Notes can be at most ${LEAD_LIMITS.note} characters`)
        .optional()
        .transform((value) => value || undefined),
      // Optional: the call may not change the status (e.g. not answered, try again).
      ...statusFields,
      status: statusFields.status.optional(),
    })
    .strict(),
};

export const requestTransferSchema = {
  params: idParams('Lead id'),
  body: z
    .object({
      toUserId: objectId('Teammate'),
      note: z
        .string({ error: 'Note must be text' })
        .trim()
        .max(300, 'Keep the note under 300 characters')
        .optional()
        .transform((value) => value || undefined),
    })
    .strict(),
};

export const assigneesSchema = {
  query: z.object({
    search: z.string().trim().max(100).optional(),
    teamId: objectId('Team').optional(),
  }),
};

const leadIdList = z
  .array(objectId('Lead'), { error: 'Choose at least one lead' })
  .min(1, 'Choose at least one lead')
  .max(LEAD_LIMITS.bulkIds, `You can change at most ${LEAD_LIMITS.bulkIds} leads at once`)
  .transform((ids) => [...new Set(ids)]);

export const assignLeadsSchema = {
  body: z
    .object({
      leadIds: leadIdList,
      expectedOwnerId: objectId('Current owner').optional(),
      dayStart: z.string().datetime().optional(),
      // Exactly one of these three:
      assigneeId: objectId('Assignee').optional(),
      teamId: objectId('Team').optional(),
      distributeTo: z
        .array(objectId('Assignee'))
        .min(2, 'Choose at least two people to share the leads between')
        .max(100, 'Choose at most 100 people')
        .transform((ids) => [...new Set(ids)])
        .optional(),
    })
    .strict()
    .refine(
      (body) =>
        (!body.expectedOwnerId && !body.dayStart) ||
        (body.expectedOwnerId &&
          body.dayStart &&
          body.assigneeId &&
          body.assigneeId !== body.expectedOwnerId),
      'Choose a different recipient and provide the original owner and preview date',
    )
    .refine(
      (body) => [body.assigneeId, body.teamId, body.distributeTo].filter(Boolean).length === 1,
      'Choose one person, one team, or people to share the leads between',
    ),
};

export const exportLeadsSchema = {
  body: z
    .object({
      filters: z
        .object({ ...leadFilterFields, leadIds: leadIdList.optional() })
        .strict()
        .prefault({}),
      reason: requiredString('Reason')
        .trim()
        .min(5, 'Tell us briefly why you need this export')
        .max(300, 'Keep the reason under 300 characters'),
    })
    .strict(),
};

/** View counts, optionally for one team or person (the Leads page's sidebar selection). */
export const summarySchema = {
  query: z.object({ teamId: objectId('Team').optional(), ownerId: objectId('Owner').optional() }),
};

/** A person's profile page, for the last week, month or year. */
/** Lead dashboard: a time range and, optionally, one brand. */
export const dashboardSchema = {
  query: z.object({
    range: z.enum(DASHBOARD_RANGES).default('7d'),
    brand: z.enum(LEAD_BRAND_KEYS).optional(),
  }),
};

export const personProfileSchema = {
  params: z.object({ userId: objectId('Person') }),
  query: z.object({ period: z.enum(['week', 'month', 'year']).default('week') }),
};

/** Move someone's open leads: all to one teammate, or shared among the teammates taking leads. */
export const moveLeadsSchema = {
  params: z.object({ userId: objectId('Person') }),
  body: z
    .object({
      to: z.enum(['person', 'team'], { error: 'Choose a teammate or the whole team' }),
      toUserId: objectId('Teammate').optional(),
      // For someone in several teams: which team's leads to move (default: their main team).
      teamId: objectId('Team').optional(),
    })
    .strict()
    .refine((body) => body.to !== 'person' || Boolean(body.toUserId), {
      message: 'Pick the teammate to give the leads to',
      path: ['toUserId'],
    }),
};

// My customers: sales the person can see.
export const listSalesSchema = {
  query: z.object({
    ...paginationQuery,
    limit: z.coerce.number().int().min(1).max(100).default(25),
    search: z.string().trim().max(100).optional(),
    from: z.coerce.date().optional(),
    to: z.coerce.date().optional(),
    ownerId: objectId('Owner').optional(),
  }),
};

// Products for the Sale form.
export const saleProductsSchema = {
  query: z.object({
    search: z.string().trim().max(80).optional(),
    brand: z.enum(LEAD_BRAND_KEYS).optional(),
  }),
};
