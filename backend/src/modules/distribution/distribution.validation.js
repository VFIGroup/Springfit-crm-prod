import { z } from 'zod';
import { LEAD_BRAND_KEYS } from '#constants/leads.js';
import { atLeastOneField, objectId, paginationQuery } from '#utils/validation.js';
import { DISTRIBUTION_OUTCOMES } from './distribution-event.model.js';
import { NOBODY_AVAILABLE_OPTIONS } from './distribution-settings.model.js';

const time = (label) =>
  z
    .string({ error: `${label} must be a time` })
    .regex(/^([01]\d|2[0-3]):[0-5]\d$/, `${label} must look like 10:00`);

const officeHours = z
  .object({
    enabled: z.boolean().optional(),
    days: z
      .array(z.number().int().min(0).max(6), { error: 'Days must be a list' })
      .max(7)
      .transform((days) => [...new Set(days)].sort())
      .optional(),
    start: time('Start time').optional(),
    end: time('End time').optional(),
  })
  .strict()
  .refine((value) => !value.start || !value.end || value.start !== value.end, {
    message: 'Start and end time must be different',
    path: ['end'],
  });

export const updateSettingsSchema = {
  body: atLeastOneField(
    z
      .object({
        enabled: z.boolean({ error: 'enabled must be true or false' }).optional(),
        startFrom: z.coerce.date({ error: 'Start date must be a valid date' }).nullable().optional(),
        officeHours: officeHours.optional(),
        dryRun: z.boolean({ error: 'dryRun must be true or false' }).optional(),
        onlineOnly: z.boolean({ error: 'onlineOnly must be true or false' }).optional(),
        maxOpenPerPerson: z
          .number({ error: 'The limit must be a number' })
          .int()
          .min(1, 'The limit must be at least 1')
          .max(5000)
          .nullable()
          .optional(),
        whenNobodyAvailable: z.enum(NOBODY_AVAILABLE_OPTIONS).optional(),
      })
      .strict(),
  ),
};

export const previewSchema = {
  query: z.object({ startFrom: z.coerce.date({ error: 'Start date must be a valid date' }) }),
};

export const listEventsSchema = {
  query: z.object({
    ...paginationQuery,
    outcome: z.enum(Object.values(DISTRIBUTION_OUTCOMES)).optional(),
    brand: z.enum(LEAD_BRAND_KEYS).optional(),
    teamId: objectId('Team').optional(),
    from: z.coerce.date().optional(),
    to: z.coerce.date().optional(),
  }),
};
