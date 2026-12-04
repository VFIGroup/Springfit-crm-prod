import { z } from 'zod';
import { ALL_PERMISSIONS } from '#constants/permissions.js';
import { SCOPES } from '#constants/scopes.js';
import { atLeastOneField, idParams, requiredString } from '#utils/validation.js';

const nameField = requiredString('Name')
  .trim()
  .min(2, 'Name must be at least 2 characters')
  .max(50, 'Name must be at most 50 characters');

const descriptionField = z.string().trim().max(300, 'Description must be at most 300 characters');

const permissionsField = z
  .array(z.enum(ALL_PERMISSIONS, { error: (issue) => `Unknown permission "${issue.input}"` }), {
    error: 'Permissions must be a list',
  })
  .transform((permissions) => [...new Set(permissions)]);

const scopeField = z.enum(Object.values(SCOPES), {
  error: `Scope must be one of: ${Object.values(SCOPES).join(', ')}`,
});

const roleIdParams = idParams('Role id');

export const roleIdSchema = { params: roleIdParams };

export const createRoleSchema = {
  body: z.object({
    name: nameField,
    description: descriptionField.optional(),
    permissions: permissionsField,
    scope: scopeField,
  }),
};

export const updateRoleSchema = {
  params: roleIdParams,
  body: atLeastOneField(
    z.object({
      name: nameField.optional(),
      description: descriptionField.optional(),
      permissions: permissionsField.optional(),
      scope: scopeField.optional(),
    }),
  ),
};
