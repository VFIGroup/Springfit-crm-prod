import express, { Router } from 'express';
import { MAX_PHOTO_BYTES } from '#constants/visits.js';
import { PERMISSIONS as P } from '#constants/permissions.js';
import { authenticate } from '#middlewares/authenticate.js';
import { requireAnyPermission, requirePermission } from '#middlewares/authorize.js';
import { validate } from '#middlewares/validate.js';
import { MAX_SERVICE_FILE_BYTES } from '#constants/service.js';
import * as ticketVisits from '#modules/service/ticket-visit.service.js';
import { sendSuccess } from '#utils/api-response.js';
import { getRequestInfo as requestInfo } from '#utils/request.js';
import * as planService from './beat-plan.service.js';
import * as dealerService from './dealer.service.js';
import * as photoService from './photo.service.js';
import * as travelPlanService from './travel-plan.service.js';
import * as v from './visit.validation.js';
import * as visitService from './visit.service.js';
import { getVisitSettings, saveVisitSettings } from './visit-settings.model.js';

const anyVisitAccess = requireAnyPermission(P.VISIT_FIELD, P.VISIT_VIEW, P.VISIT_MANAGE);
const viewers = requireAnyPermission(P.VISIT_VIEW, P.VISIT_MANAGE);
const fieldOrManager = requireAnyPermission(P.VISIT_FIELD, P.VISIT_MANAGE);
const field = requirePermission(P.VISIT_FIELD);

const noStore = (_req, res, next) => {
  res.set('Cache-Control', 'no-store');
  next();
};

// ---- /visits --------------------------------------------------------------------------------

export const visitRouter = Router();
visitRouter.use(authenticate);

visitRouter.get('/config', anyVisitAccess, noStore, async (_req, res) => {
  sendSuccess(res, { data: await visitService.getVisitConfig() });
});

visitRouter.get('/people', viewers, noStore, async (req, res) => {
  sendSuccess(res, { data: { people: await visitService.fieldPeople(req.user) } });
});

visitRouter.get('/settings', anyVisitAccess, noStore, async (_req, res) => {
  sendSuccess(res, { data: { settings: await getVisitSettings() } });
});

visitRouter.patch(
  '/settings',
  requirePermission(P.SETTINGS_MANAGE),
  validate(v.visitSettingsSchema),
  async (req, res) => {
    sendSuccess(res, {
      message: 'Visit rules saved',
      data: { settings: await saveVisitSettings(req.user, req.body) },
    });
  },
);

// My day (the field app)
visitRouter.get('/my-day', field, noStore, async (req, res) => {
  sendSuccess(res, { data: await visitService.getMyDay(req.user) });
});
visitRouter.post('/my-day/start', field, validate(v.startDaySchema), async (req, res) => {
  sendSuccess(res, { message: 'Day started', data: await visitService.startDay(req.user, req.body) });
});
visitRouter.post('/my-day/end', field, validate(v.endDaySchema), async (req, res) => {
  sendSuccess(res, { message: 'Day ended', data: await visitService.endDay(req.user, req.body) });
});
visitRouter.post('/my-day/pings', field, validate(v.pingsSchema), async (req, res) => {
  sendSuccess(res, { data: await visitService.recordPings(req.user, req.body) });
});

// Photos: raw JPEG bytes in; out, a short-lived link, only after a scope check.
visitRouter.post(
  '/photos',
  fieldOrManager,
  express.raw({ type: ['image/jpeg', 'image/webp'], limit: MAX_PHOTO_BYTES }),
  async (req, res) => {
    const photo = await photoService.savePhoto(req.user, req.body);
    sendSuccess(res, { statusCode: 201, message: 'Photo saved', data: { photo } });
  },
);
visitRouter.get('/photos/:id', anyVisitAccess, noStore, validate(v.photoIdSchema), async (req, res) => {
  sendSuccess(res, { data: { photo: await photoService.photoLink(req.user, req.params.id) } });
});

// Ticket visits: the executive's own inspection visits to customers (before '/:id').
visitRouter.get('/ticket-visits', field, noStore, async (req, res) => {
  sendSuccess(res, { data: await ticketVisits.myTicketVisits(req.user) });
});
visitRouter.get('/:id/ticket', field, noStore, validate(v.visitIdSchema), async (req, res) => {
  sendSuccess(res, { data: await ticketVisits.ticketForVisit(req.user, req.params.id) });
});
visitRouter.post('/:id/contact', field, noStore, validate(v.visitIdSchema), async (req, res) => {
  sendSuccess(res, {
    data: { contact: await ticketVisits.revealVisitContact(req.user, req.params.id, requestInfo(req)) },
  });
});
visitRouter.patch('/:id/inspection', field, validate(v.inspectionSchema), async (req, res) => {
  sendSuccess(res, {
    message: 'Saved',
    data: await ticketVisits.saveInspection(req.user, req.params.id, req.body),
  });
});
visitRouter.post(
  '/:id/inspection/photos',
  field,
  validate(v.visitIdSchema),
  express.raw({ type: ['image/jpeg', 'image/webp'], limit: MAX_SERVICE_FILE_BYTES }),
  async (req, res) => {
    sendSuccess(res, {
      statusCode: 201,
      message: 'Photo added',
      data: await ticketVisits.addInspectionPhoto(req.user, req.params.id, req.body),
    });
  },
);
visitRouter.get(
  '/:id/inspection/photos/:fileId',
  field,
  noStore,
  validate(v.inspectionPhotoSchema),
  async (req, res) => {
    sendSuccess(res, {
      data: { file: await ticketVisits.inspectionPhotoLink(req.user, req.params.id, req.params.fileId) },
    });
  },
);

visitRouter.get('/team-map', viewers, noStore, validate(v.teamMapSchema), async (req, res) => {
  sendSuccess(res, { data: await visitService.teamMap(req.user, req.query) });
});

// Travel plans: managers upload Excel plans, check them, then schedule them (before '/:id').
const managers = requirePermission(P.VISIT_MANAGE);
visitRouter.get('/travel-plans', managers, noStore, async (req, res) => {
  sendSuccess(res, { data: { travelPlans: await travelPlanService.listTravelPlans(req.user) } });
});
visitRouter.post('/travel-plans/check', managers, validate(v.checkTravelPlansSchema), async (req, res) => {
  sendSuccess(res, { data: await travelPlanService.checkTravelPlans(req.user, req.body) });
});
visitRouter.post('/travel-plans', managers, validate(v.scheduleTravelPlansSchema), async (req, res) => {
  const result = await travelPlanService.scheduleTravelPlans(req.user, req.body);
  sendSuccess(res, { statusCode: 201, message: 'Visits scheduled', data: result });
});
visitRouter.post('/travel-plans/:id/withdraw', managers, validate(v.travelPlanIdSchema), async (req, res) => {
  sendSuccess(res, {
    message: 'Travel plan withdrawn',
    data: { travelPlan: await travelPlanService.withdrawTravelPlan(req.user, req.params.id) },
  });
});

visitRouter.get('/', anyVisitAccess, noStore, validate(v.listVisitsSchema), async (req, res) => {
  sendSuccess(res, { data: await visitService.listVisits(req.user, req.query) });
});
visitRouter.post('/', fieldOrManager, validate(v.createVisitSchema), async (req, res) => {
  const visit = await visitService.createVisit(req.user, req.body);
  sendSuccess(res, { statusCode: 201, message: 'Visit added', data: { visit } });
});
visitRouter.get('/:id', anyVisitAccess, noStore, validate(v.visitIdSchema), async (req, res) => {
  sendSuccess(res, { data: { visit: await visitService.getVisit(req.user, req.params.id) } });
});
visitRouter.post('/:id/check-in', field, validate(v.checkInSchema), async (req, res) => {
  sendSuccess(res, {
    message: 'Checked in',
    data: { visit: await visitService.checkIn(req.user, req.params.id, req.body) },
  });
});
visitRouter.post('/:id/check-out', field, validate(v.checkOutSchema), async (req, res) => {
  sendSuccess(res, {
    message: 'Checked out',
    data: { visit: await visitService.checkOut(req.user, req.params.id, req.body) },
  });
});
visitRouter.patch('/:id/feedback', field, validate(v.feedbackSchema), async (req, res) => {
  sendSuccess(res, {
    message: 'Saved',
    data: { visit: await visitService.saveFeedback(req.user, req.params.id, req.body) },
  });
});
visitRouter.post('/:id/cancel', fieldOrManager, validate(v.cancelVisitSchema), async (req, res) => {
  sendSuccess(res, {
    message: 'Visit cancelled',
    data: { visit: await visitService.cancelVisit(req.user, req.params.id, req.body) },
  });
});
visitRouter.post('/:id/reschedule', fieldOrManager, validate(v.rescheduleVisitSchema), async (req, res) => {
  sendSuccess(res, {
    message: 'Visit moved',
    data: { visit: await visitService.rescheduleVisit(req.user, req.params.id, req.body) },
  });
});

// ---- /dealers -------------------------------------------------------------------------------

export const dealerRouter = Router();
dealerRouter.use(authenticate);

dealerRouter.get('/', anyVisitAccess, noStore, validate(v.listDealersSchema), async (req, res) => {
  sendSuccess(res, { data: await dealerService.listDealers(req.user, req.query) });
});
dealerRouter.post('/', fieldOrManager, validate(v.createDealerSchema), async (req, res) => {
  const dealer = await dealerService.createDealer(req.user, req.body);
  sendSuccess(res, { statusCode: 201, message: 'Shop added', data: { dealer } });
});
dealerRouter.post(
  '/import',
  requirePermission(P.VISIT_MANAGE),
  validate(v.importDealersSchema),
  async (req, res) => {
    const result = await dealerService.importDealers(req.user, req.body);
    sendSuccess(res, { message: result.applied ? 'Dealers imported' : 'Checked', data: result });
  },
);
dealerRouter.get('/:id', anyVisitAccess, noStore, validate(v.dealerIdSchema), async (req, res) => {
  sendSuccess(res, { data: { dealer: await dealerService.getDealer(req.user, req.params.id) } });
});
dealerRouter.patch(
  '/:id',
  requirePermission(P.VISIT_MANAGE),
  validate(v.updateDealerSchema),
  async (req, res) => {
    const dealer = await dealerService.updateDealer(req.user, req.params.id, req.body);
    sendSuccess(res, { message: 'Dealer saved', data: { dealer } });
  },
);

// ---- /beat-plans ----------------------------------------------------------------------------

export const beatPlanRouter = Router();
beatPlanRouter.use(authenticate);

beatPlanRouter.get('/', anyVisitAccess, noStore, validate(v.listPlansSchema), async (req, res) => {
  sendSuccess(res, { data: { plans: await planService.listPlans(req.user, req.query) } });
});
beatPlanRouter.get('/people', viewers, noStore, async (req, res) => {
  sendSuccess(res, { data: { people: await planService.planOverview(req.user) } });
});
beatPlanRouter.post('/', fieldOrManager, validate(v.createPlanSchema), async (req, res) => {
  const plan = await planService.createPlan(req.user, req.body);
  sendSuccess(res, { statusCode: 201, message: 'Draft started', data: { plan } });
});
beatPlanRouter.get('/:id', anyVisitAccess, noStore, validate(v.planIdSchema), async (req, res) => {
  sendSuccess(res, { data: { plan: await planService.getPlan(req.user, req.params.id) } });
});
beatPlanRouter.patch('/:id', fieldOrManager, validate(v.updatePlanSchema), async (req, res) => {
  sendSuccess(res, {
    message: 'Saved',
    data: { plan: await planService.updatePlan(req.user, req.params.id, req.body) },
  });
});
beatPlanRouter.delete('/:id', fieldOrManager, validate(v.planIdSchema), async (req, res) => {
  sendSuccess(res, {
    message: 'Draft deleted',
    data: await planService.discardPlan(req.user, req.params.id),
  });
});

const planAction = (fn, message) => async (req, res) => {
  sendSuccess(res, { message, data: { plan: await fn(req.user, req.params.id, req.body) } });
};
beatPlanRouter.post(
  '/:id/submit',
  fieldOrManager,
  validate(v.planIdSchema),
  planAction(planService.submitPlan, 'Sent for approval'),
);
beatPlanRouter.post(
  '/:id/withdraw',
  fieldOrManager,
  validate(v.planIdSchema),
  planAction(planService.withdrawPlan, 'Taken back'),
);
beatPlanRouter.post(
  '/:id/approve',
  requirePermission(P.VISIT_MANAGE),
  validate(v.approvePlanSchema),
  planAction(planService.approvePlan, 'Plan approved'),
);
beatPlanRouter.post(
  '/:id/reject',
  requirePermission(P.VISIT_MANAGE),
  validate(v.rejectPlanSchema),
  planAction(planService.rejectPlan, 'Sent back'),
);
