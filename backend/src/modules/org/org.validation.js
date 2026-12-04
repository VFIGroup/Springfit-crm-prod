import { z } from 'zod';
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

export const createTeamSchema = {
  body: z.object({ name: nameField, regionId: objectId('Region') }),
};

export const updateTeamSchema = {
  params: idParams('Team id'),
  body: atLeastOneField(z.object({ name: nameField.optional(), isActive: z.boolean().optional() })),
};
