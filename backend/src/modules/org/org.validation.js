import { z } from 'zod';
import { LEAD_BRAND_KEYS, LEAD_TYPE_KEYS } from '#constants/leads.js';
import { TEAM_DISTRIBUTION_METHODS } from './team.model.js';
import { atLeastOneField, idParams, objectId, requiredString } from '#utils/validation.js';

const nameField = requiredString('Name')
  .trim()
  .min(2, 'Name must be at least 2 characters')
  .max(60, 'Name must be at most 60 characters');

export const createRegionSchema = {
  body: z.object({ name: nameField }),
};

export const updateRegionSchema = {
  params: idParams('Region id'),
  body: atLeastOneField(z.object({ name: nameField.optional(), isActive: z.boolean().optional() })),
};

export const listTeamsSchema = {
  query: z.object({ regionId: objectId('Region').optional() }),
};

const brandField = z.enum(LEAD_BRAND_KEYS, { error: 'Choose a brand' });
const leadTypeField = z.enum(LEAD_TYPE_KEYS, { error: 'Choose Retail or Hotel leads' });

export const createTeamSchema = {
  body: z.object({
    name: nameField,
    brand: brandField.optional(),
    leadType: leadTypeField.optional(),
    autoAssign: z.boolean().optional(),
    regionId: objectId('Region').optional(),
  }),
};

export const updateTeamSchema = {
  params: idParams('Team id'),
  body: atLeastOneField(
    z.object({
      name: nameField.optional(),
      // null removes the brand
      brand: brandField.nullable().optional(),
      leadType: leadTypeField.optional(),
      autoAssign: z.boolean().optional(),
      distributionMethod: z
        .enum(TEAM_DISTRIBUTION_METHODS, { error: 'Choose how leads are shared' })
        .optional(),
      isActive: z.boolean().optional(),
    }),
  ),
};

export const updateTeamMemberSchema = {
  params: z.object({ id: objectId('Team'), userId: objectId('User') }),
  body: atLeastOneField(
    z
      .object({
        inRotation: z.boolean({ error: 'inRotation must be true or false' }).optional(),
        distributionWeight: z
          .number({ error: 'Weight must be a number' })
          .int()
          .min(1, 'Weight is 1 to 5')
          .max(5, 'Weight is 1 to 5')
          .optional(),
      })
      .strict(),
  ),
};
