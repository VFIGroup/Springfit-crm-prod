import { Router } from 'express';
import { PERMISSIONS } from '#constants/permissions.js';
import { authenticate } from '#middlewares/authenticate.js';
import { requirePermission } from '#middlewares/authorize.js';
import { validate } from '#middlewares/validate.js';
import * as orgController from './org.controller.js';
import {
  createRegionSchema,
  createTeamSchema,
  listTeamsSchema,
  updateRegionSchema,
  updateTeamMemberSchema,
  updateTeamSchema,
} from './org.validation.js';

const router = Router();
const canManageOrg = requirePermission(PERMISSIONS.ORG_MANAGE);

// Any logged-in user can read the structure (needed for dropdowns and filters).
router.use(authenticate);

router.get('/regions', orgController.listRegions);
router.post('/regions', canManageOrg, validate(createRegionSchema), orgController.createRegion);
router.patch('/regions/:id', canManageOrg, validate(updateRegionSchema), orgController.updateRegion);

router.get('/teams', validate(listTeamsSchema), orgController.listTeams);
router.post('/teams', canManageOrg, validate(createTeamSchema), orgController.createTeam);
router.patch('/teams/:id', canManageOrg, validate(updateTeamSchema), orgController.updateTeam);
router.patch(
  '/teams/:id/members/:userId',
  canManageOrg,
  validate(updateTeamMemberSchema),
  orgController.updateTeamMember,
);

export default router;
