import { z } from 'zod';
import { LEAD_BRAND_KEYS } from '#constants/leads.js';
import {
  BEAT_PLAN_STATUSES,
  DEALER_SORTS,
  DEALER_STATUSES,
  DEALER_TYPES,
  INSPECTION_OUTCOME_KEYS,
  TRAVEL_PLAN_LIMITS,
  VISIT_FREQUENCIES,
  VISIT_PURPOSE_KEYS,
  VISIT_STATUSES,
  WEEKDAYS,
} from '#constants/visits.js';
import { atLeastOneField, idParams, objectId, paginationQuery } from '#utils/validation.js';

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use a date like 2026-12-14');
const text = (max) => z.string().trim().max(max, `Keep it under ${max} characters`);
const latitude = z.coerce.number().min(-90).max(90);
const longitude = z.coerce.number().min(-180).max(180);
const accuracy = z.coerce.number().min(0).max(100_000).optional();
const deviceAt = z.coerce.date().optional();
const flag = z
  .union([z.boolean(), z.enum(['true', 'false', '1', '0'])])
  .transform((value) => value === true || value === 'true' || value === '1');

/** A GPS reading from the phone. */
const position = { lat: latitude, lng: longitude, accuracyM: accuracy };
const optionalPosition = { lat: latitude.optional(), lng: longitude.optional(), accuracyM: accuracy };

export const visitIdSchema = { params: idParams('Visit id') };
export const dealerIdSchema = { params: idParams('Dealer id') };
export const planIdSchema = { params: idParams('Beat plan id') };
export const photoIdSchema = { params: idParams('Photo id') };
export const travelPlanIdSchema = { params: idParams('Travel plan id') };

// ---- Visits ----

export const listVisitsSchema = {
  query: z.object({
    from: day.optional(),
    to: day.optional(),
    assignedTo: objectId('Person').optional(),
    team: objectId('Team').optional(),
    dealer: objectId('Dealer').optional(),
    status: z.enum(Object.values(VISIT_STATUSES)).optional(),
    flag: z.enum(['far', 'new_location']).optional(),
  }),
};

export const createVisitSchema = {
  body: z.object({
    dealerId: objectId('Shop'),
    plannedDate: day.optional(),
    assignedTo: objectId('Person').optional(),
    purpose: z.enum(VISIT_PURPOSE_KEYS).optional(),
    note: text(500).optional(),
  }),
};

export const checkInSchema = {
  params: idParams('Visit id'),
  body: z.object({ photoId: objectId('Photo'), ...position, deviceAt }),
};

const feedbackShape = z.object({
  said: text(1000).optional(),
  needs: text(1000).optional(),
  support: text(1000).optional(),
  suggestions: text(1000).optional(),
});

export const checkOutSchema = {
  params: idParams('Visit id'),
  body: z.object({ ...optionalPosition, deviceAt, feedback: feedbackShape.optional() }),
};

export const feedbackSchema = { params: idParams('Visit id'), body: atLeastOneField(feedbackShape) };

export const cancelVisitSchema = {
  params: idParams('Visit id'),
  body: z.object({ reason: text(300).min(2, 'Say why it is cancelled') }),
};

export const rescheduleVisitSchema = { params: idParams('Visit id'), body: z.object({ plannedDate: day }) };

export const startDaySchema = { body: z.object({ ...optionalPosition, deviceAt }) };
export const endDaySchema = startDaySchema;

export const pingsSchema = {
  body: z.object({
    points: z
      .array(z.object({ ...position, at: z.coerce.date().optional() }))
      .min(1)
      .max(200),
  }),
};

export const teamMapSchema = {
  query: z.object({ day: day.optional(), assignedTo: objectId('Person').optional() }),
};

export const visitSettingsSchema = {
  body: atLeastOneField(
    z.object({
      checkInRadiusM: z.coerce.number().int().min(25).max(5000).optional(),
      shortVisitMinutes: z.coerce.number().int().min(1).max(120).optional(),
    }),
  ),
};

// ---- Dealers ----

export const listDealersSchema = {
  query: z.object({
    ...paginationQuery,
    q: text(80).optional(),
    status: z.enum(Object.values(DEALER_STATUSES)).optional(),
    type: z.enum(Object.values(DEALER_TYPES)).optional(),
    assignedTo: objectId('Person').optional(),
    brand: z.enum(LEAD_BRAND_KEYS).optional(),
    city: text(80).optional(),
    noLocation: flag.optional(),
    view: z.enum(['list', 'map']).default('list'),
    sort: z.enum(DEALER_SORTS).default('name'),
    lat: latitude.optional(),
    lng: longitude.optional(),
  }),
};

const dealerFields = {
  name: text(120).min(2, 'Enter the shop name'),
  type: z.enum(Object.values(DEALER_TYPES)).optional(),
  status: z.enum(Object.values(DEALER_STATUSES)).optional(),
  code: text(40)
    .regex(/^[A-Za-z0-9-_/]+$/, 'Letters, numbers and - _ / only')
    .optional(),
  brands: z.array(z.enum(LEAD_BRAND_KEYS)).max(10).optional(),
  contactName: text(100).optional(),
  phone: text(32).optional(),
  email: z.union([z.literal(''), z.email('Enter a valid email')]).optional(),
  gstin: z
    .union([
      z.literal(''),
      z
        .string()
        .trim()
        .regex(/^[0-9A-Za-z]{15}$/, 'GSTIN has 15 letters and numbers'),
    ])
    .optional(),
  address: text(300).optional(),
  area: text(80).optional(),
  city: text(80).optional(),
  state: text(80).optional(),
  pincode: z
    .union([
      z.literal(''),
      z
        .string()
        .trim()
        .regex(/^\d{6}$/, 'PIN code has 6 digits'),
    ])
    .optional(),
  lat: latitude.nullable().optional(),
  lng: longitude.nullable().optional(),
  assignedTo: z.array(objectId('Person')).max(20).optional(),
  visitFrequency: z.enum(VISIT_FREQUENCIES).optional(),
  notes: text(1000).optional(),
};

export const createDealerSchema = {
  body: z.object({ ...dealerFields, photoId: objectId('Photo').optional() }),
};

export const updateDealerSchema = {
  params: idParams('Dealer id'),
  body: atLeastOneField(z.object({ ...dealerFields, name: dealerFields.name.optional() })),
};

const importCell = (max) => z.string().trim().max(max).optional();

export const importDealersSchema = {
  body: z.object({
    apply: z.boolean().default(false),
    rows: z
      .array(
        z.object({
          code: importCell(40),
          name: importCell(120),
          type: importCell(30),
          status: importCell(30),
          brands: importCell(100),
          contactName: importCell(100),
          phone: importCell(32),
          email: importCell(120),
          gstin: importCell(20),
          address: importCell(300),
          area: importCell(80),
          city: importCell(80),
          state: importCell(80),
          pincode: importCell(10),
          lat: importCell(30),
          lng: importCell(30),
          location: importCell(500),
          executive: importCell(300),
        }),
      )
      .min(1, 'The file has no rows')
      .max(2000, 'Import up to 2000 rows at a time'),
  }),
};

// ---- Beat plans ----

const stops = z
  .array(z.object({ day: z.enum(WEEKDAYS), dealerId: objectId('Shop') }))
  .max(300, 'That is too many stops for one week');

export const listPlansSchema = {
  query: z.object({
    status: z.enum(Object.values(BEAT_PLAN_STATUSES)).optional(),
    assignedTo: objectId('Person').optional(),
    box: z.enum(['all', 'approvals']).default('all'),
  }),
};

export const createPlanSchema = {
  body: z.object({
    assignedTo: objectId('Person').optional(),
    stops: stops.optional(),
    note: text(500).optional(),
  }),
};

export const updatePlanSchema = {
  params: idParams('Beat plan id'),
  body: atLeastOneField(z.object({ stops: stops.optional(), note: text(500).optional() })),
};

export const approvePlanSchema = {
  params: idParams('Beat plan id'),
  body: z.object({ comment: text(500).optional() }),
};

export const rejectPlanSchema = {
  params: idParams('Beat plan id'),
  body: z.object({ comment: text(500).min(2, 'Say what needs to change') }),
};

// ---- Travel plans (Excel uploads) ----

const L = TRAVEL_PLAN_LIMITS;

/** The files as the browser read them: each sheet's rows of cell text. */
export const checkTravelPlansSchema = {
  body: z.object({
    files: z
      .array(
        z.object({
          name: text(200),
          sheets: z
            .array(
              z.object({
                name: text(100).default(''),
                rows: z
                  .array(z.array(z.string().max(500)).max(L.cellsPerRow, 'Too many columns'))
                  .max(L.rowsPerSheet, `Keep each sheet under ${L.rowsPerSheet} rows`),
              }),
            )
            .min(1)
            .max(L.sheetsPerFile, `Keep each file under ${L.sheetsPerFile} sheets`),
        }),
      )
      .min(1, 'Choose a file')
      .max(L.files, `Upload up to ${L.files} files at a time`),
    // Plan key -> the executive picked for it on the page.
    people: z.record(z.string().max(300), objectId('Person')).optional(),
  }),
};

export const scheduleTravelPlansSchema = {
  body: z.object({
    plans: z
      .array(
        z.object({
          assignedTo: objectId('Person'),
          fileName: text(200).optional(),
          sheet: text(100).optional(),
          visits: z
            .array(
              z.object({
                date: day,
                shop: z.string().min(1).max(300),
                name: text(120).optional(), // the store's name as written, for stores that aren't dealers
                purpose: z.enum(VISIT_PURPOSE_KEYS).optional(),
                note: text(500).optional(),
                order: z.number().int().min(0).max(499).optional(),
              }),
            )
            .min(1)
            .max(L.visitsPerPlan, `Up to ${L.visitsPerPlan} visits per person`),
        }),
      )
      .min(1, 'Nothing to schedule')
      .max(L.plans),
    // Shop key -> the dealer it is, or a store that isn't a dealer (visited as written).
    shops: z.record(
      z.string().max(300),
      z.union([
        z.object({ dealerId: objectId('Shop') }).strict(),
        z
          .object({
            store: z.object({
              name: text(120).min(2, 'Store name is too short'),
              city: text(80).default(''),
              state: text(80).default(''),
            }),
          })
          .strict(),
      ]),
    ),
  }),
};

// ---- Ticket visits (inspections at a customer's home) ----

export const inspectionSchema = {
  params: idParams('Visit id'),
  body: z
    .object({
      outcome: z.enum(INSPECTION_OUTCOME_KEYS).nullable().optional(),
      findings: z.string().trim().max(2000).optional(),
    })
    .refine((body) => body.outcome !== undefined || body.findings !== undefined, 'Nothing to save'),
};

export const inspectionPhotoSchema = {
  params: z.object({ id: objectId('Visit id'), fileId: objectId('File id') }),
};
