/** The AI calls page, mounted at /api/v1/ai-calls. Lead pages use /leads/:id/ai-call(s). */
import { Router } from 'express';
import { z } from 'zod';
import { LEAD_BRAND_KEYS } from '#constants/leads.js';
import { PERMISSIONS } from '#constants/permissions.js';
import { authenticate } from '#middlewares/authenticate.js';
import { requirePermission } from '#middlewares/authorize.js';
import { validate } from '#middlewares/validate.js';
import { sendSuccess } from '#utils/api-response.js';
import { getRequestInfo } from '#utils/request.js';
import { idParams, objectId, paginationQuery } from '#utils/validation.js';
import * as service from './ai-call.service.js';

const router = Router();
router.use(authenticate, requirePermission(PERMISSIONS.AI_CALL_MANAGE), (_req, res, next) => {
  res.set('Cache-Control', 'no-store');
  next();
});

const switches = z
  .object({ incoming: z.enum(['off', 'backup', 'all']).optional(), outgoing: z.boolean().optional() })
  .strict();
const whole = (min, max) => z.number().int().min(min).max(max).optional();
const settingsSchema = {
  body: z
    .object({
      brands: z.partialRecord(z.enum(LEAD_BRAND_KEYS), switches).optional(),
      stopped: z.boolean().optional(),
      delayMinutes: whole(5, 24 * 60),
      // Bolna's docs give 9:00 to 21:00 as India's calling hours.
      startHour: whole(9, 20),
      endHour: whole(10, 21),
      maxPerDay: whole(1, 500),
      maxMinutesPerMonth: whole(1, 20_000),
    })
    .strict(),
};
const listSchema = {
  query: z.object({
    ...paginationQuery,
    brand: z.enum(LEAD_BRAND_KEYS).optional(),
    view: z.enum(['all', 'not_matched', 'planned']).default('all'),
  }),
};
const matchSchema = { params: idParams('Call'), body: z.object({ ivrCallId: objectId('Call id') }).strict() };

router.get('/overview', async (_req, res) => sendSuccess(res, { data: await service.getOverview() }));
router.patch('/settings', validate(settingsSchema), async (req, res) =>
  sendSuccess(res, { data: await service.saveSettings(req.user, req.body, getRequestInfo(req)) }),
);
router.get('/', validate(listSchema), async (req, res) =>
  sendSuccess(res, { data: await service.listCalls(req.query) }),
);
router.post('/:id/match', validate(matchSchema), async (req, res) => {
  await service.matchByHand(req.params.id, req.body.ivrCallId);
  sendSuccess(res, { message: 'The call is on the customer’s lead.' });
});

export default router;
