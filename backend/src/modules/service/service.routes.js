import express, { Router } from 'express';
import { PERMISSIONS as P } from '#constants/permissions.js';
import { MAX_SERVICE_FILE_BYTES } from '#constants/service.js';
import { authenticate } from '#middlewares/authenticate.js';
import { requireAnyPermission, requirePermission } from '#middlewares/authorize.js';
import { validate } from '#middlewares/validate.js';
import { AUDIT_ACTIONS } from '#modules/audit/audit-log.model.js';
import { waitingProductCount } from '#modules/integration/shopify/shopify.service.js';
import { recordAudit } from '#modules/audit/audit.service.js';
import { hasPermission } from '#utils/access-control.js';
import { ApiError } from '#utils/api-error.js';
import { sendSuccess } from '#utils/api-response.js';
import { getRequestInfo as requestInfo } from '#utils/request.js';
import { unsubscribeCustomer } from './customer-emails.js';
import { findShops, getServiceConfig } from './service.config.js';
import * as fileService from './service-file.service.js';
import { getServiceSettings, saveServiceSettings } from './service-settings.model.js';
import { fieldPeopleForTickets } from './ticket-visit.service.js';
import { ticketCounts, ticketPeople } from './ticket.service.js';
import * as v from './service.validation.js';

/** Anyone who works in Account management in some way. */
const anyServiceAccess = requireAnyPermission(
  P.CUSTOMER_VIEW,
  P.CUSTOMER_MANAGE,
  P.SERVICE_WORK,
  P.SERVICE_MANAGE,
  P.CLAIM_APPROVE,
  P.CLAIM_APPROVE_GOODWILL,
);
/** People who add photos and invoices to warranties, tickets and claims. */
const uploaders = requireAnyPermission(P.CUSTOMER_MANAGE, P.SERVICE_WORK, P.SERVICE_MANAGE);

const noStore = (_req, res, next) => {
  res.set('Cache-Control', 'no-store');
  next();
};

// ---- /service -------------------------------------------------------------------------------

export const serviceRouter = Router();
serviceRouter.use(authenticate);

serviceRouter.get('/config', anyServiceAccess, noStore, async (_req, res) => {
  // Factories are a list Service Managers keep in Service settings.
  const { factories } = await getServiceSettings();
  sendSuccess(res, { data: { ...getServiceConfig(), factories } });
});

// Shops a customer bought from (dealer name and city only), for warranty forms.
serviceRouter.get('/dealers', anyServiceAccess, noStore, validate(v.shopSearchSchema), async (req, res) => {
  sendSuccess(res, { data: { dealers: await findShops(req.query.q) } });
});

// Photos and PDFs: uploaded first (raw bytes), then attached when the ticket or claim is saved.
serviceRouter.post(
  '/files',
  uploaders,
  express.raw({ type: fileService.SERVICE_FILE_TYPES, limit: MAX_SERVICE_FILE_BYTES }),
  validate(v.uploadFileSchema),
  async (req, res) => {
    const file = await fileService.saveServiceFile(req.user, req.body, req.query);
    sendSuccess(res, { statusCode: 201, message: 'File saved', data: { file } });
  },
);
serviceRouter.get('/files/:id', anyServiceAccess, noStore, validate(v.fileIdSchema), async (req, res) => {
  sendSuccess(res, { data: { file: await fileService.serviceFileLink(req.user, req.params.id) } });
});

// Service rules: time to resolve per category, queues per brand, customer emails, care lines.
serviceRouter.get('/settings', anyServiceAccess, noStore, async (_req, res) => {
  sendSuccess(res, { data: { settings: await getServiceSettings() } });
});
serviceRouter.patch(
  '/settings',
  requirePermission(P.SERVICE_MANAGE),
  noStore,
  validate(v.settingsSchema),
  async (req, res) => {
    const settings = await saveServiceSettings(req.user, req.body);
    await recordAudit({
      actor: req.user,
      action: AUDIT_ACTIONS.SERVICE_SETTINGS_UPDATE,
      target: { type: 'service_settings', id: null },
      changes: { fields: Object.keys(req.body) },
      requestInfo: requestInfo(req),
    });
    sendSuccess(res, { message: 'Service settings saved', data: { settings } });
  },
);

// Menu badges.
serviceRouter.get('/counts', anyServiceAccess, noStore, async (req, res) => {
  const [tickets, shopifySkus] = await Promise.all([
    ticketCounts(req.user),
    // Item codes from online orders waiting for a product (Products -> Shopify items).
    hasPermission(req.user, P.CUSTOMER_MANAGE) ? waitingProductCount() : 0,
  ]);
  sendSuccess(res, { data: { tickets, shopifySkus } });
});

// People a service manager can give tickets to.
serviceRouter.get('/people', requirePermission(P.SERVICE_MANAGE), noStore, async (req, res) => {
  sendSuccess(res, { data: await ticketPeople(req.user) });
});

// Field executives a service manager can send to a customer (inspection visits).
serviceRouter.get('/field-people', requirePermission(P.SERVICE_MANAGE), noStore, async (req, res) => {
  sendSuccess(res, { data: { people: await fieldPeopleForTickets(req.user) } });
});

// ---- /customer-emails (public: the unsubscribe link in customer emails) ---------------------

export const customerEmailsRouter = Router();
customerEmailsRouter.post('/unsubscribe', noStore, validate(v.unsubscribeSchema), async (req, res) => {
  const result = await unsubscribeCustomer(req.body.token);
  if (!result) throw ApiError.badRequest('This link is not valid', { code: 'INVALID_LINK' });
  sendSuccess(res, {
    message: 'Service emails turned off',
    data: { done: true, firstName: result.firstName },
  });
});
