/**
 * /help: the Help page for everyone (FAQs, What's new, the help contact, sending feedback, the
 * first-login tour, the help bot's 👍 / 👎) and the Developer's side (feedback.manage): the
 * feedback inbox and Help content (FAQs, What's new, what the help bot couldn't answer).
 * The help bot itself is Orbi in help mode (POST /orbi/ask).
 */
import express, { Router } from 'express';
import { z } from 'zod';
import { PERMISSIONS } from '#constants/permissions.js';
import { authenticate } from '#middlewares/authenticate.js';
import { requirePermission } from '#middlewares/authorize.js';
import { validate } from '#middlewares/validate.js';
import { sendSuccess } from '#utils/api-response.js';
import { idParams, objectId, paginationQuery } from '#utils/validation.js';
import { BOT_QUESTION_STATUSES, HELP_CONTENT_LIMITS } from './help-content.model.js';
import * as editor from './help-editor.service.js';
import { FEEDBACK_LIMITS, FEEDBACK_STATUSES, FEEDBACK_TYPES } from './help.model.js';
import * as help from './help.service.js';
import { ANNOUNCEMENT_LIMITS } from './announcement.model.js';
import * as announcements from './announcement.service.js';
import * as welcome from './welcome.service.js';

const TYPES = FEEDBACK_TYPES.map((item) => item.key);
const STATUSES = FEEDBACK_STATUSES.map((item) => item.key);
const QUESTION_STATUSES = BOT_QUESTION_STATUSES.map((item) => item.key);
const L = HELP_CONTENT_LIMITS;
const permissionsField = z.array(z.string().trim().min(1).max(60)).max(L.permissions);
const faqFields = {
  group: z.string().trim().min(1).max(40),
  question: z.string().trim().min(3, 'Write the question').max(L.question),
  answer: z.string().trim().min(3, 'Write the answer').max(L.answer),
  permissions: permissionsField,
};
const noteFields = {
  title: z.string().trim().min(3, 'Write a title').max(L.title),
  body: z.string().trim().min(3, 'Write the note').max(L.body),
  permissions: permissionsField,
};
const atLeastOne = (body) => Object.keys(body).length > 0;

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
  announcement: {
    body: z
      .object({
        subject: z.string().trim().min(3, 'Write a subject').max(ANNOUNCEMENT_LIMITS.subject),
        body: z.string().trim().min(3, 'Write the message').max(ANNOUNCEMENT_LIMITS.body),
        buttonLabel: z.string().trim().max(ANNOUNCEMENT_LIMITS.buttonLabel).optional(),
        buttonUrl: z.string().trim().max(ANNOUNCEMENT_LIMITS.buttonUrl).optional(),
        roleIds: z.array(objectId('Role')).max(ANNOUNCEMENT_LIMITS.roles).optional(),
        whatsNew: z.boolean().optional(),
      })
      .strict(),
  },
  rating: {
    body: z.object({ runId: objectId('Answer'), value: z.enum(['up', 'down']).nullable() }).strict(),
  },
  share: {
    body: z
      .object({
        runId: objectId('Answer').optional(),
        question: z.string().trim().min(2, 'Write the question').max(L.botQuestion),
        answer: z.string().trim().max(L.botAnswer).optional(),
      })
      .strict(),
  },
  faqCreate: { body: z.object({ ...faqFields, permissions: permissionsField.default([]) }).strict() },
  faqUpdate: {
    params: idParams('Question id'),
    body: z
      .object({
        group: faqFields.group.optional(),
        question: faqFields.question.optional(),
        answer: faqFields.answer.optional(),
        permissions: permissionsField.optional(),
        hidden: z.boolean().optional(),
      })
      .strict()
      .refine(atLeastOne, 'Nothing to change'),
  },
  faqMove: {
    params: idParams('Question id'),
    body: z.object({ direction: z.enum(['up', 'down']) }).strict(),
  },
  noteCreate: { body: z.object({ ...noteFields, permissions: permissionsField.default([]) }).strict() },
  noteUpdate: {
    params: idParams('Note id'),
    body: z
      .object({
        title: noteFields.title.optional(),
        body: noteFields.body.optional(),
        permissions: permissionsField.optional(),
        hidden: z.boolean().optional(),
      })
      .strict()
      .refine(atLeastOne, 'Nothing to change'),
  },
  botStats: { query: z.object({ days: z.coerce.number().int().min(1).max(365).default(30) }) },
  questions: {
    query: z.object({ ...paginationQuery, status: z.enum(QUESTION_STATUSES).optional() }),
  },
  questionUpdate: {
    params: idParams('Question id'),
    body: z.object({ status: z.enum(QUESTION_STATUSES) }).strict(),
  },
};

const manage = requirePermission(PERMISSIONS.FEEDBACK_MANAGE);
const sendsWelcome = requirePermission(PERMISSIONS.WELCOME_SEND);
const router = Router();
router.use(authenticate);
router.use((_req, res, next) => {
  res.set('Cache-Control', 'no-store');
  next();
});

router.get('/faq', async (req, res) => sendSuccess(res, { data: await help.getFaq(req.user) }));
router.get('/whats-new', async (req, res) => sendSuccess(res, { data: await help.getWhatsNew(req.user) }));
router.post('/whats-new/seen', async (req, res) =>
  sendSuccess(res, { data: await help.markWhatsNewSeen(req.user) }),
);
router.post('/tour/done', async (req, res) => sendSuccess(res, { data: await help.finishTour(req.user) }));
router.post('/bot/rating', validate(schemas.rating), async (req, res) => {
  sendSuccess(res, { data: await help.rateBotAnswer(req.user, req.body) });
});
router.post('/bot/questions', validate(schemas.share), async (req, res) => {
  sendSuccess(res, {
    statusCode: 201,
    message: 'Sent. Thank you, it helps make the answers better.',
    data: await help.shareBotQuestion(req.user, req.body),
  });
});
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

// Developer → Help content: FAQs, What's new, the help bot's numbers and shared questions.
router.get('/manage/faq', manage, async (_req, res) =>
  sendSuccess(res, { data: await editor.listFaqAdmin() }),
);
router.post('/manage/faq', manage, validate(schemas.faqCreate), async (req, res) => {
  sendSuccess(res, {
    statusCode: 201,
    message: 'Question added',
    data: { item: await editor.createFaq(req.user, req.body) },
  });
});
router.patch('/manage/faq/:id', manage, validate(schemas.faqUpdate), async (req, res) => {
  sendSuccess(res, {
    message: 'Saved',
    data: { item: await editor.updateFaq(req.user, req.params.id, req.body) },
  });
});
router.post('/manage/faq/:id/move', manage, validate(schemas.faqMove), async (req, res) => {
  sendSuccess(res, { data: await editor.moveFaq(req.user, req.params.id, req.body.direction) });
});
router.get('/manage/whats-new', manage, async (_req, res) =>
  sendSuccess(res, { data: await editor.listWhatsNewAdmin() }),
);
router.post('/manage/whats-new', manage, validate(schemas.noteCreate), async (req, res) => {
  sendSuccess(res, {
    statusCode: 201,
    message: 'Posted',
    data: { item: await editor.createWhatsNew(req.user, req.body) },
  });
});
router.patch('/manage/whats-new/:id', manage, validate(schemas.noteUpdate), async (req, res) => {
  sendSuccess(res, {
    message: 'Saved',
    data: { item: await editor.updateWhatsNew(req.user, req.params.id, req.body) },
  });
});
router.get('/manage/bot', manage, validate(schemas.botStats), async (req, res) => {
  sendSuccess(res, { data: await editor.botStats({ days: req.query.days }) });
});
router.get('/manage/questions', manage, validate(schemas.questions), async (req, res) => {
  sendSuccess(res, { data: await editor.listBotQuestions(req.query) });
});
router.get('/manage/questions/count', manage, async (_req, res) => {
  sendSuccess(res, { data: { new: await editor.newBotQuestionCount() } });
});
router.patch('/manage/questions/:id', manage, validate(schemas.questionUpdate), async (req, res) => {
  sendSuccess(res, {
    message: 'Saved',
    data: { item: await editor.updateBotQuestion(req.params.id, req.body) },
  });
});

// Developer → Emails → Welcome email: status, preview as a role, a test to yourself, send to everyone.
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

// Developer → Emails → Announcements: preview, a test to yourself, send, and what was sent.
router.get('/announcements', sendsWelcome, async (_req, res) =>
  sendSuccess(res, { data: await announcements.listAnnouncements() }),
);
router.post('/announcements/preview', sendsWelcome, validate(schemas.announcement), async (req, res) => {
  sendSuccess(res, { data: await announcements.previewAnnouncement(req.body) });
});
router.post('/announcements/test', sendsWelcome, validate(schemas.announcement), async (req, res) => {
  const result = await announcements.sendTestAnnouncement(req.user, req.body);
  sendSuccess(res, { message: `Sent to ${result.to}`, data: result });
});
router.post('/announcements', sendsWelcome, validate(schemas.announcement), async (req, res) => {
  const result = await announcements.startAnnouncement(req.user, req.body);
  sendSuccess(res, {
    statusCode: 201,
    message: `Sending to ${result.announcement.total} people`,
    data: result,
  });
});

export default router;
