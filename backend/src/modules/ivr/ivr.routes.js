import { Router } from 'express';
import { COMPUTED_PERMISSIONS, PERMISSIONS } from '#constants/permissions.js';
import { authenticate } from '#middlewares/authenticate.js';
import { requireAnyPermission, requirePermission } from '#middlewares/authorize.js';
import { validate } from '#middlewares/validate.js';
import * as controller from './ivr.controller.js';
import {
  addMemberSchema,
  assignDeskLeadSchema,
  handOverSchema,
  linkAgentSchema,
  listDeskLeadsSchema,
  removeMemberSchema,
  updateDeskSettingsSchema,
  updateMemberSchema,
} from './ivr.validation.js';

const router = Router();
const manager = requirePermission(PERMISSIONS.IVR_DESK_MANAGE);

// The desk manager (Super Admin) and the people on the desk. Lead data: never cached.
router.use(
  authenticate,
  requireAnyPermission(PERMISSIONS.IVR_DESK_MANAGE, COMPUTED_PERMISSIONS.IVR_DESK_WORK),
);
router.use((_req, res, next) => {
  res.set('Cache-Control', 'no-store');
  next();
});

router.get('/overview', controller.getOverview);
router.get('/summary', controller.getSummary);
router.get('/leads', validate(listDeskLeadsSchema), controller.listLeads);
router.get('/handover-targets', controller.handoverTargets);
router.get('/stream', controller.stream);
router.post('/leads/:id/assign', validate(assignDeskLeadSchema), controller.assignLead);
router.post('/leads/:id/handover', validate(handOverSchema), controller.handOver);

// Running the desk
router.patch('/settings', manager, validate(updateDeskSettingsSchema), controller.updateSettings);
router.get('/candidates', manager, controller.listCandidates);
// MyOperator agents and the CRM person each one is (answered calls go to that person).
router.get('/agents', manager, controller.getAgents);
router.patch('/agents/:id', manager, validate(linkAgentSchema), controller.linkAgent);
router.post('/members', manager, validate(addMemberSchema), controller.addMember);
router.patch('/members/:userId', manager, validate(updateMemberSchema), controller.updateMember);
router.delete('/members/:userId', manager, validate(removeMemberSchema), controller.removeMember);

export default router;
