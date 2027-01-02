import { Router } from 'express';
import { PERMISSIONS } from '#constants/permissions.js';
import { authenticate } from '#middlewares/authenticate.js';
import { requireAnyPermission, requirePermission } from '#middlewares/authorize.js';
import { exportLimiter } from '#middlewares/rate-limiter.js';
import { validate } from '#middlewares/validate.js';
import { sendSuccess } from '#utils/api-response.js';
import * as leadController from './lead.controller.js';
import { listSales, saleProducts } from './lead-sale.service.js';
import {
  addNoteSchema,
  assignLeadsSchema,
  assigneesSchema,
  changeStatusSchema,
  createLeadSchema,
  exportLeadsSchema,
  futureSummarySchema,
  ivrRecordingSchema,
  leadActivitySchema,
  leadIdSchema,
  leadUpdatesSchema,
  listLeadsSchema,
  listSalesSchema,
  logCallSchema,
  mergeLeadSchema,
  moveLeadsSchema,
  missedIvrSchema,
  personProfileSchema,
  dashboardSchema,
  summarySchema,
  pickUpSchema,
  requestTransferSchema,
  saleProductsSchema,
} from './lead.validation.js';

const router = Router();

// Lead responses contain personal data: browsers and proxies must never store them.
router.use((_req, res, next) => {
  res.set('Cache-Control', 'no-store');
  next();
});

// Every /leads route needs a signed-in user who can view leads. What they see is then
// limited to their role's scope inside the service.
router.use(authenticate, requirePermission(PERMISSIONS.LEAD_VIEW));

// Fixed paths first, so they aren't read as an :id
router.get('/config', leadController.getConfig);
// Calling customers from the CRM (MyOperator click to call): which brands, and is this person set up.
router.get('/calling', leadController.callingStatus);
// Developer → Fresh start
const freshStart = requirePermission(PERMISSIONS.LEAD_FRESH_START);
router.get('/fresh-start', freshStart, leadController.freshStartStatus);
router.post('/fresh-start', freshStart, leadController.startFreshStart);
router.delete('/fresh-start', freshStart, leadController.undoFreshStart);
router.get('/summary', validate(summarySchema), leadController.getSummary);
// Lead dashboard: numbers, charts and short lists for a range and brand, within the viewer's scope.
router.get('/dashboard', validate(dashboardSchema), leadController.dashboard);
router.get('/transfer-targets', requirePermission(PERMISSIONS.LEAD_TRANSFER), leadController.transferTargets);
router.get('/future-summary', validate(futureSummarySchema), leadController.getFutureSummary);
router.get('/updates', validate(leadUpdatesSchema), leadController.getUpdates);
router.get(
  '/assignees',
  requirePermission(PERMISSIONS.LEAD_ASSIGN),
  validate(assigneesSchema),
  leadController.listAssignees,
);
router.post(
  '/assign',
  requirePermission(PERMISSIONS.LEAD_ASSIGN),
  validate(assignLeadsSchema),
  leadController.assignLeads,
);
// Team view (managers): people and their leads, moving one person's leads to teammates.
router.get('/teams', leadController.teamsOverview);
// My customers (sales in the person's scope, with totals) and the products for the Sale form.
router.get('/sales', validate(listSalesSchema), async (req, res) => {
  sendSuccess(res, { data: await listSales(req.user, req.query) });
});
router.get(
  '/sale-products',
  requirePermission(PERMISSIONS.LEAD_UPDATE),
  validate(saleProductsSchema),
  async (req, res) => sendSuccess(res, { data: await saleProducts(req.query) }),
);
// Missed IVR: missed calls of the person's brand team, picked up as their own leads.
router.get('/missed-ivr', validate(missedIvrSchema), leadController.listMissedIvr);
// One person's profile: today, pipeline and week/month/year numbers (self, or people in scope).
router.get('/people/:userId/profile', validate(personProfileSchema), leadController.personProfile);
router.post(
  '/people/:userId/move-leads',
  requirePermission(PERMISSIONS.LEAD_ASSIGN),
  validate(moveLeadsSchema),
  leadController.moveLeadsFrom,
);
router.post(
  '/export',
  requirePermission(PERMISSIONS.LEAD_EXPORT),
  exportLimiter,
  validate(exportLeadsSchema),
  leadController.exportLeads,
);

router.get('/', validate(listLeadsSchema), leadController.listLeads);
router.post(
  '/',
  requirePermission(PERMISSIONS.LEAD_CREATE),
  validate(createLeadSchema),
  leadController.createLead,
);

router.get('/:id', validate(leadIdSchema), leadController.getLead);
router.post(
  '/:id/merge',
  requirePermission(PERMISSIONS.LEAD_UPDATE),
  validate(mergeLeadSchema),
  leadController.mergeLead,
);
router.post(
  '/:id/pick-up',
  requirePermission(PERMISSIONS.LEAD_UPDATE),
  validate(pickUpSchema),
  leadController.pickUpMissedIvr,
);
router.get('/:id/activity', validate(leadActivitySchema), leadController.listActivity);
router.get('/:id/ivr-calls', validate(leadIdSchema), leadController.listIvrCalls);
router.get('/:id/ivr-calls/:callId/recording', validate(ivrRecordingSchema), leadController.playIvrRecording);
router.post(
  '/:id/notes',
  requirePermission(PERMISSIONS.LEAD_UPDATE),
  validate(addNoteSchema),
  leadController.addNote,
);
router.post(
  '/:id/calls',
  requirePermission(PERMISSIONS.LEAD_UPDATE),
  validate(logCallSchema),
  leadController.logCall,
);
router.post(
  '/:id/status',
  requirePermission(PERMISSIONS.LEAD_UPDATE),
  validate(changeStatusSchema),
  leadController.changeStatus,
);
router.post(
  '/:id/transfers',
  requirePermission(PERMISSIONS.LEAD_TRANSFER),
  validate(requestTransferSchema),
  leadController.requestTransfer,
);
// Call the customer through MyOperator: rings the person's phone first. docs/calls.md
router.post(
  '/:id/call',
  requirePermission(PERMISSIONS.LEAD_UPDATE),
  validate(leadIdSchema),
  leadController.placeCall,
);
// Calls with the Bolna AI. docs/ai-calls.md
router.post(
  '/:id/ai-call',
  requirePermission(PERMISSIONS.AI_CALL_MANAGE),
  validate(leadIdSchema),
  leadController.placeAiCall,
);
router.get('/:id/ai-calls/:callId/transcript', validate(ivrRecordingSchema), leadController.getAiTranscript);
router.get('/:id/call/:callId', validate(ivrRecordingSchema), leadController.getPlacedCall);
router.post(
  '/:id/reveal-phone',
  requireAnyPermission(PERMISSIONS.LEAD_PHONE_REVEAL, PERMISSIONS.LEAD_PHONE_VIEW),
  validate(leadIdSchema),
  leadController.revealPhone,
);

export default router;
