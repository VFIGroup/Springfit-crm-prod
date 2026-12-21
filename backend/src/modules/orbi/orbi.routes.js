/**
 * Orbi, the helper on every page (orbi.service.js). Everyone signed in can use it; what it can
 * look up is limited by the person's own permissions and scope, tool by tool.
 */
import { Router } from 'express';
import { z } from 'zod';
import { ORBI } from '#constants/ai.js';
import { authenticate } from '#middlewares/authenticate.js';
import { validate } from '#middlewares/validate.js';
import { sendSuccess } from '#utils/api-response.js';
import * as orbi from './orbi.service.js';

const askSchema = {
  body: z
    .object({
      // The conversation so far, kept in the browser; only the last few are used.
      messages: z
        .array(
          z
            .object({
              role: z.enum(['user', 'assistant']),
              text: z.string().max(ORBI.messageChars * 2),
            })
            .strip(),
        )
        .min(1)
        .max(40),
      // The page the person is on ("/leads"), so "this page" makes sense.
      voice: z.boolean().optional(),
      page: z.string().max(200).optional(),
      // 'help': the Help page's bot (how-to only). 'orbi' (default): Orbi.
      mode: z.enum(['orbi', 'help']).optional(),
      // The lead open on screen, for "summarise this lead".
      leadId: z
        .string()
        .regex(/^[a-f\d]{24}$/i)
        .optional(),
    })
    .strict(),
};

const router = Router();

router.use(authenticate);
router.use((_req, res, next) => {
  res.set('Cache-Control', 'no-store');
  next();
});

router.get('/status', async (req, res) => {
  sendSuccess(res, { data: await orbi.orbiStatus(req.user) });
});
router.post('/ask', validate(askSchema), async (req, res) => {
  sendSuccess(res, { data: await orbi.ask(req.user, req.body) });
});

export default router;
