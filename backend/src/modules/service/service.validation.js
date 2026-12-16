import { z } from 'zod';
import { SERVICE_BRAND_KEYS, SERVICE_FILE_KINDS, TICKET_CATEGORY_KEYS } from '#constants/service.js';
import { idParams, objectId } from '#utils/validation.js';

export const fileIdSchema = { params: idParams('File id') };

export const uploadFileSchema = {
  query: z.object({
    kind: z.enum(SERVICE_FILE_KINDS).default('photo'),
    name: z.string().trim().max(200).optional(),
  }),
};

export const shopSearchSchema = { query: z.object({ q: z.string().trim().max(80).default('') }) };

const hours = z.coerce.number().int().min(1).max(720);
const careLine = z.object({
  phone: z.string().trim().max(40).default(''),
  email: z.union([z.literal(''), z.email('Enter a valid email').max(200)]).default(''),
});

export const settingsSchema = {
  body: z
    .object({
      slaHours: z.partialRecord(z.enum(TICKET_CATEGORY_KEYS), hours).optional(),
      firstResponseHours: z.coerce.number().int().min(1).max(72).optional(),
      reopenWindowDays: z.coerce.number().int().min(1).max(60).optional(),
      claimTargetDays: z.coerce.number().int().min(1).max(90).optional(),
      approvalReminderHours: z.coerce.number().int().min(2).max(168).optional(),
      customerEmails: z.boolean().optional(),
      brandTeams: z
        .partialRecord(z.enum(SERVICE_BRAND_KEYS), z.union([objectId('Team id'), z.null()]))
        .optional(),
      careLines: z.partialRecord(z.enum(SERVICE_BRAND_KEYS), careLine).optional(),
      factories: z
        .array(z.string().trim().min(2, 'Name the factory').max(80, 'Keep it under 80 characters'))
        .min(1, 'Keep at least one factory')
        .max(30, 'Up to 30 factories')
        .refine((list) => new Set(list.map((name) => name.toLowerCase())).size === list.length, {
          message: 'Each factory once',
        })
        .optional(),
    })
    .refine((body) => Object.keys(body).length > 0, 'Provide at least one setting'),
};

export const unsubscribeSchema = { body: z.object({ token: z.string().trim().min(10).max(200) }) };
