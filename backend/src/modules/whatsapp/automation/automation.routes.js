/**
 * WhatsApp → Automations, mounted at /api/v1/whatsapp/automations (docs/whatsapp-automations.md
 * → "API"). Each action has its own permission: view, create, approve, activate, manage.
 * Responses are never cached: they carry customer names and masked numbers.
 */
import { Router } from 'express';
import { z } from 'zod';
import { LEAD_BRAND_KEYS } from '#constants/leads.js';
import { PERMISSIONS as P } from '#constants/permissions.js';
import { authenticate } from '#middlewares/authenticate.js';
import { requirePermission } from '#middlewares/authorize.js';
import { validate } from '#middlewares/validate.js';
import { sendSuccess } from '#utils/api-response.js';
import { getRequestInfo as requestInfo } from '#utils/request.js';
import { idParams, objectId, paginationQuery } from '#utils/validation.js';
import { AUTOMATION_STATUS_KEYS, RUN_STATUS_KEYS } from './automation.model.js';
import * as service from './automation.service.js';
import { updateAutomationSettings } from './automation.settings.js';
import { TRIGGER_KEYS } from './automation.triggers.js';

const router = Router();
router.use(authenticate, (_req, res, next) => {
  res.set('Cache-Control', 'no-store');
  next();
});

const id = idParams('Automation');
const text = (max) => z.string().trim().max(max);
const date = z
  .string()
  .datetime({ offset: true })
  .or(z.string().regex(/^\d{4}-\d{2}-\d{2}$/));
const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Use HH:MM (24-hour)');

const trigger = z
  .object({
    type: z.enum(TRIGGER_KEYS),
    config: z.record(z.string(), z.unknown()).default({}),
  })
  .strict();
const quietHours = z.object({ enabled: z.boolean(), start: time, end: time }).strict();
const frequency = z
  .object({
    cooldownHours: z
      .number()
      .int()
      .min(0)
      .max(24 * 90),
  })
  .strict();
// The step tree is checked in detail by automation.steps.js; here only its size and shape.
const steps = z.array(z.record(z.string(), z.unknown())).max(40);

const range = { from: date.optional(), to: date.optional() };
const schemas = {
  list: {
    query: z.object({
      ...paginationQuery,
      q: text(100).optional(),
      status: z.enum([...AUTOMATION_STATUS_KEYS, 'all']).optional(),
      trigger: z.enum(TRIGGER_KEYS).optional(),
      brand: z.enum(LEAD_BRAND_KEYS).optional(),
      ...range,
    }),
  },
  summary: { query: z.object({ brand: z.enum(LEAD_BRAND_KEYS).optional(), ...range }) },
  templates: { query: z.object({ brand: z.enum(LEAD_BRAND_KEYS) }) },
  create: {
    body: z
      .object({
        name: text(120).min(3, 'Give the automation a name (3 characters or more)'),
        description: text(1000).optional(),
        brand: z.enum(LEAD_BRAND_KEYS),
        trigger,
        steps: steps.optional(),
        quietHours: quietHours.optional(),
        frequency: frequency.optional(),
      })
      .strict(),
  },
  update: {
    params: id,
    body: z
      .object({
        name: text(120).min(3).optional(),
        description: text(1000).optional(),
        trigger: trigger.optional(),
        steps: steps.optional(),
        quietHours: quietHours.optional(),
        frequency: frequency.optional(),
      })
      .strict(),
  },
  note: { params: id, body: z.object({ note: text(500).optional() }).strict() },
  decide: {
    params: id,
    body: z.object({ decision: z.enum(['approve', 'reject']), note: text(500).optional() }).strict(),
  },
  activate: {
    params: id,
    body: z.object({ mode: z.enum(['dry_run', 'live']), confirm: z.literal(true) }).strict(),
  },
  runs: {
    params: id,
    query: z.object({
      ...paginationQuery,
      status: z.enum(RUN_STATUS_KEYS).optional(),
      q: text(10).optional(),
    }),
  },
  failures: { params: id, query: z.object({ ...paginationQuery, ...range }) },
  run: { params: z.object({ runId: objectId('Journey') }) },
  preview: {
    params: id,
    body: z
      .object({ kind: z.enum(['lead', 'order', 'shopping']), subjectId: objectId('Lead, order or shopper') })
      .strict(),
  },
  settings: {
    body: z
      .object({
        brands: z
          .partialRecord(
            z.enum(LEAD_BRAND_KEYS),
            z.object({ enabled: z.boolean(), note: text(300).optional() }).strict(),
          )
          .optional(),
        triggers: z
          .partialRecord(
            z.enum(TRIGGER_KEYS),
            z.object({ enabled: z.boolean(), note: text(300).optional() }).strict(),
          )
          .optional(),
        convertway: z
          .object({
            add: z
              .array(
                z
                  .object({
                    brand: z.enum(LEAD_BRAND_KEYS),
                    trigger: z.enum(TRIGGER_KEYS),
                    note: text(300).min(5, 'Say how you checked (5 characters or more)'),
                  })
                  .strict(),
              )
              .max(100)
              .optional(),
            remove: z
              .array(z.object({ brand: z.enum(LEAD_BRAND_KEYS), trigger: z.enum(TRIGGER_KEYS) }).strict())
              .max(100)
              .optional(),
          })
          .strict()
          .optional(),
        maxPerContactPerDay: z.number().int().min(1).max(20).optional(),
        maxPerContactPerWeek: z.number().int().min(1).max(50).optional(),
        shoppingGapHours: z.number().int().min(1).max(336).optional(),
        maxPerDay: z.number().int().min(1).max(100_000).optional(),
        messagesPerMinute: z.number().int().min(1).max(1200).optional(),
        maxAttempts: z.number().int().min(1).max(6).optional(),
        freshnessHours: z.number().int().min(1).max(168).optional(),
        maxLateHours: z.number().int().min(1).max(168).optional(),
        separateApprover: z.boolean().optional(),
      })
      .strict(),
  },
};

const view = requirePermission(P.AUTOMATION_VIEW);
const create = requirePermission(P.AUTOMATION_CREATE);

router.get('/meta', view, async (req, res) =>
  sendSuccess(res, { data: await service.automationMeta(req.user) }),
);
router.get('/summary', view, validate(schemas.summary), async (req, res) =>
  sendSuccess(res, { data: await service.automationSummary(req.user, req.query) }),
);
router.get('/settings', view, async (_req, res) =>
  sendSuccess(res, { data: await service.getAutomationSettings() }),
);
router.patch(
  '/settings',
  requirePermission(P.AUTOMATION_MANAGE),
  validate(schemas.settings),
  async (req, res) =>
    sendSuccess(res, { data: await updateAutomationSettings(req.user, req.body, requestInfo(req)) }),
);
router.get('/templates', create, validate(schemas.templates), async (req, res) =>
  sendSuccess(res, { data: await service.automationTemplates(req.user, req.query.brand) }),
);
router.get('/shopping', view, async (req, res) =>
  sendSuccess(res, { data: await service.shoppingSetup(req.user) }),
);
router.get('/runs/:runId', view, validate(schemas.run), async (req, res) =>
  sendSuccess(res, { data: await service.getRun(req.user, req.params.runId) }),
);
router.post(
  '/runs/:runId/cancel',
  requirePermission(P.AUTOMATION_MANAGE),
  validate(schemas.run),
  async (req, res) =>
    sendSuccess(res, { data: await service.cancelRun(req.user, req.params.runId, requestInfo(req)) }),
);

router.get('/', view, validate(schemas.list), async (req, res) => {
  sendSuccess(res, { data: await service.listAutomations(req.user, req.query) });
});
router.post('/', create, validate(schemas.create), async (req, res) =>
  sendSuccess(res, {
    statusCode: 201,
    data: await service.createAutomation(req.user, req.body, requestInfo(req)),
  }),
);
router.get('/:id', view, validate({ params: id }), async (req, res) =>
  sendSuccess(res, { data: await service.getAutomation(req.user, req.params.id) }),
);
router.patch('/:id', create, validate(schemas.update), async (req, res) =>
  sendSuccess(res, {
    data: await service.updateAutomation(req.user, req.params.id, req.body, requestInfo(req)),
  }),
);
router.post('/:id/duplicate', create, validate({ params: id }), async (req, res) =>
  sendSuccess(res, {
    statusCode: 201,
    data: await service.duplicateAutomation(req.user, req.params.id, requestInfo(req)),
  }),
);
router.post('/:id/submit', create, validate(schemas.note), async (req, res) =>
  sendSuccess(res, {
    data: await service.submitAutomation(req.user, req.params.id, req.body, requestInfo(req)),
  }),
);
router.post(
  '/:id/approval',
  requirePermission(P.AUTOMATION_APPROVE),
  validate(schemas.decide),
  async (req, res) =>
    sendSuccess(res, {
      data: await service.decideAutomation(req.user, req.params.id, req.body, requestInfo(req)),
    }),
);
router.post(
  '/:id/activate',
  requirePermission(P.AUTOMATION_ACTIVATE),
  validate(schemas.activate),
  async (req, res) =>
    sendSuccess(res, {
      data: await service.activateAutomation(req.user, req.params.id, req.body, requestInfo(req)),
    }),
);
router.post('/:id/pause', requirePermission(P.AUTOMATION_MANAGE), validate(schemas.note), async (req, res) =>
  sendSuccess(res, {
    data: await service.pauseAutomation(req.user, req.params.id, req.body, requestInfo(req)),
  }),
);
router.post(
  '/:id/resume',
  requirePermission(P.AUTOMATION_MANAGE),
  validate({ params: id }),
  async (req, res) =>
    sendSuccess(res, { data: await service.resumeAutomation(req.user, req.params.id, requestInfo(req)) }),
);
router.post(
  '/:id/archive',
  requirePermission(P.AUTOMATION_MANAGE),
  validate(schemas.note),
  async (req, res) =>
    sendSuccess(res, {
      data: await service.archiveAutomation(req.user, req.params.id, req.body, requestInfo(req)),
    }),
);
router.get('/:id/runs', view, validate(schemas.runs), async (req, res) => {
  sendSuccess(res, { data: await service.listRuns(req.user, req.params.id, req.query) });
});
router.get('/:id/failures', view, validate(schemas.failures), async (req, res) =>
  sendSuccess(res, { data: await service.failureLog(req.user, req.params.id, req.query) }),
);
router.get('/:id/samples', create, validate({ params: id }), async (req, res) =>
  sendSuccess(res, { data: await service.previewSamples(req.user, req.params.id) }),
);
router.post('/:id/preview', create, validate(schemas.preview), async (req, res) =>
  sendSuccess(res, {
    data: await service.previewAutomation(req.user, req.params.id, req.body, requestInfo(req)),
  }),
);

export default router;
