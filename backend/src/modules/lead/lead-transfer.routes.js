import { Router } from 'express';
import { z } from 'zod';
import { authenticate } from '#middlewares/authenticate.js';
import { validate } from '#middlewares/validate.js';
import { sendSuccess } from '#utils/api-response.js';
import { idParams } from '#utils/validation.js';
import { TRANSFER_STATUSES } from './lead-transfer.model.js';
import * as transferService from './lead-transfer.service.js';

/**
 * /transfers: requests sent to me or by me, and answering them. Asking is POST /leads/:id/transfers.
 * No extra permission: you can only ever see and answer requests addressed to or sent by you.
 */
const router = Router();
router.use(authenticate);
router.use((_req, res, next) => {
  res.set('Cache-Control', 'no-store');
  next();
});

const listSchema = {
  query: z.object({
    box: z.enum(['incoming', 'outgoing']).default('incoming'),
    status: z.enum(Object.values(TRANSFER_STATUSES)).optional(),
  }),
};
const idSchema = { params: idParams('Transfer id') };

router.get('/', validate(listSchema), async (req, res) => {
  sendSuccess(res, { data: await transferService.listTransfers(req.user, req.query) });
});

const answer = (fn, message) => async (req, res) => {
  const transfer = await fn(req.user, req.params.id);
  sendSuccess(res, { message, data: { transfer } });
};
router.post('/:id/accept', validate(idSchema), answer(transferService.acceptTransfer, 'Transfer accepted'));
router.post('/:id/decline', validate(idSchema), answer(transferService.declineTransfer, 'Transfer declined'));
router.post(
  '/:id/cancel',
  validate(idSchema),
  answer(transferService.cancelTransfer, 'Transfer request withdrawn'),
);

export default router;
