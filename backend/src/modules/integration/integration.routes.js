/**
 * Integration settings for admins, mounted at /api/v1/integrations (Super Admin: integration.manage).
 * The webhooks Meta and Google call are separate: see webhook.routes.js.
 */
import { Router } from 'express';
import { PERMISSIONS } from '#constants/permissions.js';
import { authenticate } from '#middlewares/authenticate.js';
import { requirePermission } from '#middlewares/authorize.js';
import { authLimiter, emailLimiter } from '#middlewares/rate-limiter.js';
import { validate } from '#middlewares/validate.js';
import { sendSuccess } from '#utils/api-response.js';
import * as emailSettings from './email/email-settings.controller.js';
import * as metaPages from './meta/meta-pages.controller.js';
import { storeStatus } from './shopify/shopify.service.js';
import {
  connectPagesSchema,
  importSchema,
  loginCallbackSchema,
  loginSessionSchema,
  pageParamsSchema,
} from './meta/meta-pages.validation.js';

const router = Router();

router.use(authenticate, requirePermission(PERMISSIONS.INTEGRATION_MANAGE));

// Account emails (AWS SES over SMTP): status, and a test email to yourself.
router.get('/email', emailSettings.getStatus);
router.post('/email/test', emailLimiter, emailSettings.sendTest);
router.patch('/email/security', validate(emailSettings.updateSecuritySchema), emailSettings.updateSecurity);

router.get('/meta', metaPages.getIntegration);
router.post('/meta/login', authLimiter, metaPages.startLogin);
router.post('/meta/login/callback', authLimiter, validate(loginCallbackSchema), metaPages.finishLogin);
router.get('/meta/login/:id', validate(loginSessionSchema), metaPages.getLoginSession);
router.post('/meta/pages', validate(connectPagesSchema), metaPages.connectPages);
router.post('/meta/pages/:pageId/check', validate(pageParamsSchema), metaPages.checkPage);
router.post('/meta/pages/:pageId/import', validate(importSchema), metaPages.startImport);
router.delete('/meta/pages/:pageId', validate(pageParamsSchema), metaPages.disconnectPage);

// Online stores (Shopify): each store's status. Setup is in .env and `npm run shopify`.
router.get('/shopify', async (_req, res) => {
  res.set('Cache-Control', 'no-store');
  sendSuccess(res, { data: await storeStatus() });
});

export default router;
