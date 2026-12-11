import { z } from 'zod';
import { LEAD_BRAND_KEYS } from '#constants/leads.js';
import { atLeastOneField, idParams, objectId, paginationQuery } from '#utils/validation.js';
import { IVR_CALL_STATUSES } from './ivr-call.model.js';
import { IVR_VIEWS } from './ivr.service.js';

export const listDeskLeadsSchema = {
  query: z.object({
    ...paginationQuery,
    limit: z.coerce.number().int().min(1).max(100).default(25),
    view: z.enum(IVR_VIEWS).default('open'),
    search: z.string().trim().max(100).optional(),
    brand: z.enum(LEAD_BRAND_KEYS).optional(),
    call: z.enum(Object.values(IVR_CALL_STATUSES)).optional(),
    department: z.string().trim().min(1).max(120).optional(),
    ownerId: z.union([z.literal('none'), objectId('Owner')]).optional(),
    // Time of the caller's latest call.
    from: z.coerce.date({ error: 'From must be a valid date' }).optional(),
    to: z.coerce.date({ error: 'To must be a valid date' }).optional(),
  }),
};

export const linkAgentSchema = {
  params: idParams('Agent id'),
  body: z.object({ userId: objectId('Person').nullable() }).strict(),
};

export const assignDeskLeadSchema = {
  params: idParams('Lead id'),
  body: z
    .object({ userId: objectId('Person').optional() })
    .strict()
    .default({}),
};

export const handOverSchema = {
  params: idParams('Lead id'),
  body: z
    .object({
      to: z.enum(['brand_team', 'person'], { error: 'Choose a brand team or a person' }),
      userId: objectId('Person').optional(),
      note: z.string().trim().max(500, 'Keep the note under 500 characters').optional(),
    })
    .strict()
    .refine((body) => body.to !== 'person' || Boolean(body.userId), {
      message: 'Pick the person to hand this lead to',
      path: ['userId'],
    }),
};

export const updateDeskSettingsSchema = {
  body: atLeastOneField(
    z.object({ autoAssign: z.boolean().optional(), onlineOnly: z.boolean().optional() }).strict(),
  ),
};

export const addMemberSchema = {
  body: z.object({ userId: objectId('Person') }).strict(),
};

const memberParams = z.object({ userId: objectId('Person') });

export const updateMemberSchema = {
  params: memberParams,
  body: z.object({ inRotation: z.boolean({ error: 'inRotation must be true or false' }) }).strict(),
};

export const removeMemberSchema = { params: memberParams };
