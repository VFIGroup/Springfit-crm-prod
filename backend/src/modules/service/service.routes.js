import express, { Router } from 'express';
import { PERMISSIONS as P } from '#constants/permissions.js';
import { MAX_SERVICE_FILE_BYTES } from '#constants/service.js';
import { authenticate } from '#middlewares/authenticate.js';
import { requireAnyPermission } from '#middlewares/authorize.js';
import { validate } from '#middlewares/validate.js';
import { sendSuccess } from '#utils/api-response.js';
import { findShops, getServiceConfig } from './service.config.js';
import * as fileService from './service-file.service.js';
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

serviceRouter.get('/config', anyServiceAccess, noStore, (_req, res) => {
  sendSuccess(res, { data: getServiceConfig() });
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
