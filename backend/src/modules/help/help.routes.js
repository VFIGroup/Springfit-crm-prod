/**
 * /help: the Help page for everyone (FAQs, the help contact, sending feedback) and the Developer's
 * feedback inbox (feedback.manage). The help bot itself is Orbi in help mode (POST /orbi/ask).
 */
import express, { Router } from 'express';
import { z } from 'zod';
import { PERMISSIONS } from '#constants/permissions.js';
import { authenticate } from '#middlewares/authenticate.js';
import { requirePermission } from '#middlewares/authorize.js';
import { validate } from '#middlewares/validate.js';
import { sendSuccess } from '#utils/api-response.js';
import { idParams, objectId, paginationQuery } from '#utils/validation.js';
import { FEEDBACK_LIMITS, FEEDBACK_STATUSES, FEEDBACK_TYPES } from './help.model.js';
import * as help from './help.service.js';
import * as welcome from './welcome.service.js';

const TYPES = FEEDBACK_TYPES.map((item) => item.key);
const STATUSES = FEEDBACK_STATUSES.map((item) => item.key);

const schemas = {
  create: {
    body: z
      .object({
        type: z.enum(TYPES),
        title: z.string().trim().min(3, 'Write a short title').max(FEEDBACK_LIMITS.title),
        details: z.string().trim().max(FEEDBACK_LIMITS.details).optional(),
        page: z.string().trim().max(200).optional(),
      })
      .strict(),
  },
  list: {
    query: z.object({
      ...paginationQuery,
      status: z.enum(STATUSES).optional(),
      type: z.enum(TYPES).optional(),
    }),
  },
  update: {
    params: idParams('Feedback id'),
    body: z
      .object({
        status: z.enum(STATUSES).optional(),
        reply: z.string().max(FEEDBACK_LIMITS.reply).optional(),
      })
      .strict()
      .refine((body) => Object.keys(body).length > 0, 'Nothing to change'),
  },
  id: { params: idParams('Feedback id') },
  contact: { body: z.object({ userId: objectId('Person') }).strict() },
  preview: { query: z.object({ roleId: objectId('Role').optional() }) },
  welcomeSend: { body: z.object({ again: z.boolean().optional() }).strict() },
};

const manage = requirePermission(PERMISSIONS.FEEDBACK_MANAGE);
const sendsWelcome = requirePermission(PERMISSIONS.WELCOME_SEND);
const router = Router();
router.use(authenticate);
router.use((_req, res, next) => {
  res.set('Cache-Control', 'no-store');
  next();
});

router.get('/faq', (req, res) => sendSuccess(res, { data: help.getFaq(req.user) }));
router.get('/contact', async (_req, res) =>
  sendSuccess(res, { data: { contact: await help.helpContact() } }),
);
router.patch('/contact', manage, validate(schemas.contact), async (req, res) => {
  sendSuccess(res, {
    message: 'Help contact saved',
    data: { contact: await help.setHelpContact(req.body.userId) },
  });
});

router.post('/feedback', validate(schemas.create), async (req, res) => {
  sendSuccess(res, {
    statusCode: 201,
    message: 'Thank you! Your feedback was sent.',
    data: { feedback: await help.createFeedback(req.user, req.body) },
  });
});
router.get('/feedback/mine', async (req, res) => sendSuccess(res, { data: await help.myFeedback(req.user) }));
router.get('/feedback/count', manage, async (_req, res) => {
  sendSuccess(res, { data: { new: await help.newFeedbackCount() } });
});
router.get('/feedback', manage, validate(schemas.list), async (req, res) => {
  sendSuccess(res, { data: await help.listFeedback(req.query) });
});
router.post(
  '/feedback/:id/screenshot',
  validate(schemas.id),
  express.raw({ type: help.SCREENSHOT_TYPES, limit: FEEDBACK_LIMITS.screenshotBytes + 1024 }),
  async (req, res) => {
    sendSuccess(res, { statusCode: 201, data: await help.addScreenshot(req.user, req.params.id, req.body) });
  },
);
router.get('/feedback/:id/screenshot', validate(schemas.id), async (req, res) => {
  sendSuccess(res, { data: { link: await help.screenshotLink(req.user, req.params.id) } });
});
router.patch('/feedback/:id', manage, validate(schemas.update), async (req, res) => {
  sendSuccess(res, {
    message: 'Saved',
    data: { feedback: await help.updateFeedback(req.user, req.params.id, req.body) },
  });
});

// Developer → Welcome email: status, preview as a role, a test to yourself, send to everyone.
router.get('/welcome', sendsWelcome, async (_req, res) =>
  sendSuccess(res, { data: await welcome.welcomeStatus() }),
);
router.get('/welcome/preview', sendsWelcome, validate(schemas.preview), async (req, res) => {
  sendSuccess(res, { data: await welcome.previewWelcome(req.user, req.query.roleId) });
});
router.post('/welcome/test', sendsWelcome, async (req, res) => {
  const result = await welcome.sendTestWelcome(req.user);
  sendSuccess(res, { message: `Sent to ${result.to}`, data: result });
});
router.post('/welcome/send', sendsWelcome, validate(schemas.welcomeSend), async (req, res) => {
  const result = await welcome.startWelcomeSend(req.user, { again: req.body.again === true });
  sendSuccess(res, { message: `Sending to ${result.total} people`, data: result });
});

export default router;
