import { Router } from 'express';
import { PERMISSIONS } from '#constants/permissions.js';
import { authenticate } from '#middlewares/authenticate.js';
import { requireAnyPermission, requirePermission } from '#middlewares/authorize.js';
import { validate } from '#middlewares/validate.js';
import * as roleController from './role.controller.js';
import { createRoleSchema, roleIdSchema, updateRoleSchema } from './role.validation.js';

const router = Router();
const canManageRoles = requirePermission(PERMISSIONS.ROLE_MANAGE);
// Reading roles (and what each permission means) is also needed by people who manage or view
// users: to pick a role when adding someone, or to see what a colleague's role allows.
const canReadRoles = requireAnyPermission(
  PERMISSIONS.ROLE_MANAGE,
  PERMISSIONS.USER_MANAGE,
  PERMISSIONS.USER_VIEW,
);

router.use(authenticate);

router.get('/permissions', canReadRoles, roleController.getPermissionCatalog);
router.get('/', canReadRoles, roleController.listRoles);
router.get('/:id', canManageRoles, validate(roleIdSchema), roleController.getRole);
router.post('/', canManageRoles, validate(createRoleSchema), roleController.createRole);
router.patch('/:id', canManageRoles, validate(updateRoleSchema), roleController.updateRole);
router.delete('/:id', canManageRoles, validate(roleIdSchema), roleController.deleteRole);

export default router;
