import { z } from 'zod';
import {
  IVR_CALL_RESULTS,
  LEAD_BRAND_KEYS,
  LEAD_LIMITS,
  LEAD_SOURCES,
  LEAD_STATUSES,
  LEAD_VIEWS,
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

/** Filters shared by the list and the export. */
const leadFilterFields = {
  view: z.enum(Object.values(LEAD_VIEWS)).default(LEAD_VIEWS.ALL),
  search: z.string().trim().max(100).optional(),
  source: z.enum(Object.values(LEAD_SOURCES)).optional(),
  brand: z.enum(LEAD_BRAND_KEYS).optional(),
  status: z.enum(Object.values(LEAD_STATUSES)).optional(),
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

export const leadActivitySchema = {
  params: idParams('Lead id'),
  query: z.object({ ...paginationQuery, limit: z.coerce.number().int().min(1).max(100).default(50) }),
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
      // Exactly one of these three:
      assigneeId: objectId('Assignee').optional(),
      teamId: objectId('Team').optional(),
      distributeTo: z
        .array(objectId('Assignee'))
        .min(2, 'Choose at least two people to share the leads between')
        .max(50, 'Choose at most 50 people')
        .transform((ids) => [...new Set(ids)])
        .optional(),
    })
    .strict()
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
