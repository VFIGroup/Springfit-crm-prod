/**
 * WhatsApp → Campaigns, mounted at /api/v1/whatsapp/campaigns (docs/whatsapp-campaigns.md → "API").
 * Each step has its own permission: view, create, approve, launch (and pause/resume), cancel.
 * Responses are never cached: they carry customer counts and masked numbers.
 */
import express, { Router } from 'express';
import { z } from 'zod';
import { LEAD_BRAND_KEYS, LEAD_SOURCES, LEAD_STATUSES } from '#constants/leads.js';
import { PERMISSIONS as P } from '#constants/permissions.js';
import { authenticate } from '#middlewares/authenticate.js';
import { requireAnyPermission, requirePermission } from '#middlewares/authorize.js';
import { validate } from '#middlewares/validate.js';
import { sendSuccess } from '#utils/api-response.js';
import { getRequestInfo as requestInfo } from '#utils/request.js';
import { idParams, objectId, paginationQuery } from '#utils/validation.js';
import { CAMPAIGN_PURPOSE_KEYS, CAMPAIGN_STATUS_KEYS, VARIABLE_SOURCES } from './campaign.model.js';
import * as service from './campaign.service.js';
import { loadSettings, settingsDTO, updateSettings } from './campaign.settings.js';

const router = Router();
router.use(authenticate, (_req, res, next) => {
  res.set('Cache-Control', 'no-store');
  next();
});

const id = idParams('Campaign');
const text = (max) => z.string().trim().max(max);
const date = z
  .string()
  .datetime({ offset: true })
  .or(z.string().regex(/^\d{4}-\d{2}-\d{2}$/));
const money = z.number().min(0).max(10_000_000).nullable();

const selection = z
  .object({
    leadFilters: z
      .object({
        city: text(60).optional(),
        state: text(60).optional(),
        status: z
          .array(z.enum(Object.values(LEAD_STATUSES)))
          .max(20)
          .optional(),
        source: z
          .array(z.enum(Object.values(LEAD_SOURCES)))
          .max(20)
          .optional(),
        assignedTo: z.array(objectId('Sales executive')).max(50).optional(),
        from: date.optional(),
        to: date.optional(),
      })
      .strict()
      .nullable()
      .optional(),
    leadIds: z.array(objectId('Lead')).max(500).optional(),
    segmentIds: z.array(text(64)).max(20).optional(),
    importIds: z.array(z.string().uuid()).max(10).optional(),
  })
  .strict();

const schedule = z
  .object({
    mode: z.enum(['now', 'later']),
    at: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/)
      .optional(),
    timezone: text(60).default('Asia/Kolkata'),
  })
  .strict()
  .refine((value) => value.mode === 'now' || value.at, { message: 'Choose a date and time', path: ['at'] });

const schemas = {
  list: {
    query: z.object({
      ...paginationQuery,
      q: text(100).optional(),
      status: z.enum(CAMPAIGN_STATUS_KEYS).optional(),
      purpose: z.enum(CAMPAIGN_PURPOSE_KEYS).optional(),
      brand: z.enum(LEAD_BRAND_KEYS).optional(),
      from: date.optional(),
      to: date.optional(),
    }),
  },
  create: {
    body: z
      .object({
        name: text(120).min(3, 'Give the campaign a name (3 characters or more)'),
        brand: z.enum(LEAD_BRAND_KEYS),
        purpose: z.enum(CAMPAIGN_PURPOSE_KEYS),
        description: text(1000).optional(),
      })
      .strict(),
  },
  update: {
    params: id,
    body: z
      .object({
        name: text(120).min(3).optional(),
        description: text(1000).optional(),
        purpose: z.enum(CAMPAIGN_PURPOSE_KEYS).optional(),
        templateId: text(64).nullable().optional(),
        mappings: z
          .array(
            z
              .object({
                part: text(20),
                key: text(60),
                source: z.enum(VARIABLE_SOURCES),
                value: text(1000).nullable().optional(),
                column: text(100).nullable().optional(),
                fallback: text(1000).nullable().optional(),
              })
              .strict(),
          )
          .max(40)
          .optional(),
        headerMedia: z
          .object({
            link: z
              .string()
              .trim()
              .url()
              .max(2000)
              .regex(/^https:\/\//i, 'Use an https link'),
            filename: text(200).nullable().optional(),
          })
          .strict()
          .nullable()
          .optional(),
        selection: selection.optional(),
        budgetCap: money.optional(),
        schedule: schedule.optional(),
        step: z.number().int().min(1).max(5).optional(),
      })
      .strict(),
  },
  templates: {
    query: z.object({ brand: z.enum(LEAD_BRAND_KEYS), purpose: z.enum(CAMPAIGN_PURPOSE_KEYS).optional() }),
  },
  leadSearch: { params: id, query: z.object({ q: text(100).default('') }) },
  approval: {
    params: id,
    body: z.object({ decision: z.enum(['approve', 'reject']), note: text(500).optional() }).strict(),
  },
  launch: {
    params: id,
    body: z
      .object({
        confirm: z.boolean(),
        expectedRecipients: z.number().int().min(0),
        schedule: schedule.optional(),
        budgetCap: money.optional(),
        acknowledgeUnknownCost: z.boolean().optional(),
      })
      .strict(),
  },
  note: { params: id, body: z.object({ note: text(500).optional() }).strict() },
  resume: { params: id, body: z.object({ budgetCap: money.optional() }).strict() },
  recipients: {
    params: id,
    query: z.object({
      ...paginationQuery,
      limit: z.coerce.number().int().min(1).max(100).default(25),
      status: z.enum(['sent', 'delivered', 'read', 'failed', 'pending', 'unknown', 'skipped']).optional(),
      q: text(20).optional(),
    }),
  },
  settings: {
    body: z
      .object({
        rates: z
          .object({
            MARKETING: z
              .object({ inr: z.number().min(0).max(100).nullable(), note: text(200).nullable().optional() })
              .strict()
              .optional(),
            UTILITY: z
              .object({ inr: z.number().min(0).max(100).nullable(), note: text(200).nullable().optional() })
              .strict()
              .optional(),
            AUTHENTICATION: z
              .object({ inr: z.number().min(0).max(100).nullable(), note: text(200).nullable().optional() })
              .strict()
              .optional(),
          })
          .strict()
          .optional(),
        batchSize: z.number().int().min(1).max(500).optional(),
        messagesPerSecond: z.number().min(0.1).max(1000).optional(),
        maxAttempts: z.number().int().min(1).max(10).optional(),
        failureStreakLimit: z.number().int().min(5).max(10_000).optional(),
        maxRecipients: z.number().int().min(1).max(200_000).optional(),
        separateApprover: z.boolean().optional(),
      })
      .strict(),
  },
};

const view = requirePermission(P.CAMPAIGN_VIEW);
const create = requirePermission(P.CAMPAIGN_CREATE);

// ---- Settings and what the screens need ----
router.get('/meta', requireAnyPermission(P.CAMPAIGN_VIEW, P.CAMPAIGN_CREATE), async (req, res) => {
  sendSuccess(res, { data: await service.campaignMeta(req.user) });
});
router.get('/settings', requireAnyPermission(P.CAMPAIGN_VIEW, P.WHATSAPP_MANAGE), async (_req, res) => {
  sendSuccess(res, { data: { settings: settingsDTO(await loadSettings({ fresh: true })) } });
});
router.patch(
  '/settings',
  requirePermission(P.WHATSAPP_MANAGE),
  validate(schemas.settings),
  async (req, res) => {
    sendSuccess(res, {
      message: 'Campaign settings saved',
      data: { settings: await updateSettings(req.user, req.body, requestInfo(req)) },
    });
  },
);
router.get('/templates', create, validate(schemas.templates), async (req, res) => {
  sendSuccess(res, { data: { templates: await service.listCampaignTemplates(req.user, req.query) } });
});

// ---- Campaigns ----
router.get('/', view, validate(schemas.list), async (req, res) => {
  sendSuccess(res, { data: await service.listCampaigns(req.user, req.query) });
});
router.post('/', create, validate(schemas.create), async (req, res) => {
  const campaign = await service.createCampaign(req.user, req.body, requestInfo(req));
  sendSuccess(res, { statusCode: 201, message: 'Draft created', data: { campaign } });
});
router.get('/:id', view, validate({ params: id }), async (req, res) => {
  sendSuccess(res, { data: { campaign: await service.getCampaign(req.user, req.params.id) } });
});
router.patch('/:id', create, validate(schemas.update), async (req, res) => {
  const campaign = await service.updateCampaign(req.user, req.params.id, req.body, requestInfo(req));
  sendSuccess(res, { message: 'Saved', data: { campaign } });
});
router.delete('/:id', create, validate({ params: id }), async (req, res) => {
  await service.discardCampaign(req.user, req.params.id, requestInfo(req));
  sendSuccess(res, { message: 'Draft discarded' });
});
router.post('/:id/duplicate', create, validate({ params: id }), async (req, res) => {
  const campaign = await service.duplicateCampaign(req.user, req.params.id, requestInfo(req));
  sendSuccess(res, { statusCode: 201, message: 'Copied to a new draft', data: { campaign } });
});

// ---- Audience (through the Audience provider) ----
router.get('/:id/audience/segments', create, validate({ params: id }), async (req, res) => {
  sendSuccess(res, { data: { segments: await service.audienceSegments(req.user, req.params.id) } });
});
router.get('/:id/audience/leads', create, validate(schemas.leadSearch), async (req, res) => {
  sendSuccess(res, { data: { leads: await service.audienceLeadSearch(req.user, req.params.id, req.query) } });
});
// A file: raw bytes with its own Content-Type; its name URI-encoded in X-Filename. X-Consent-
// Confirmed: "true" when the uploader confirms the consent column is true.
router.post(
  '/:id/audience/imports',
  create,
  validate({ params: id }),
  express.raw({
    type: [
      'text/csv',
      'text/plain',
      'application/vnd.ms-excel',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'application/octet-stream',
    ],
    limit: 5 * 1024 * 1024,
  }),
  async (req, res) => {
    let filename = 'upload.csv';
    try {
      filename = decodeURIComponent(String(req.get('x-filename') ?? 'upload.csv')).slice(0, 200);
    } catch {
      // keep the default
    }
    const result = await service.audienceImport(req.user, req.params.id, {
      buffer: Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0),
      filename,
      mimeType: String(req.get('content-type') ?? '').split(';')[0],
      consentConfirmed: req.get('x-consent-confirmed') === 'true',
    });
    sendSuccess(res, { statusCode: 201, message: 'File read', data: { import: result } });
  },
);
router.post('/:id/audience/preview', create, validate({ params: id }), async (req, res) => {
  sendSuccess(res, { data: await service.previewAudience(req.user, req.params.id) });
});

// ---- Approval, launch and controls ----
router.post('/:id/submit', create, validate({ params: id }), async (req, res) => {
  const campaign = await service.submitForApproval(req.user, req.params.id, requestInfo(req));
  sendSuccess(res, { message: 'Sent for approval', data: { campaign } });
});
router.post(
  '/:id/approval',
  requirePermission(P.CAMPAIGN_APPROVE),
  validate(schemas.approval),
  async (req, res) => {
    const campaign = await service.decideApproval(req.user, req.params.id, req.body, requestInfo(req));
    sendSuccess(res, {
      message: req.body.decision === 'approve' ? 'Approved' : 'Rejected',
      data: { campaign },
    });
  },
);
router.post(
  '/:id/launch',
  requirePermission(P.CAMPAIGN_LAUNCH),
  validate(schemas.launch),
  async (req, res) => {
    const campaign = await service.launchCampaign(req.user, req.params.id, req.body, requestInfo(req));
    sendSuccess(res, {
      message: campaign.status === 'scheduled' ? 'Scheduled' : 'Sending started',
      data: { campaign },
    });
  },
);
router.post('/:id/pause', requirePermission(P.CAMPAIGN_LAUNCH), validate(schemas.note), async (req, res) => {
  const campaign = await service.pauseCampaign(req.user, req.params.id, req.body, requestInfo(req));
  sendSuccess(res, { message: 'Paused', data: { campaign } });
});
router.post(
  '/:id/resume',
  requirePermission(P.CAMPAIGN_LAUNCH),
  validate(schemas.resume),
  async (req, res) => {
    const campaign = await service.resumeCampaign(req.user, req.params.id, req.body, requestInfo(req));
    sendSuccess(res, { message: 'Resumed', data: { campaign } });
  },
);
router.post(
  '/:id/unschedule',
  requirePermission(P.CAMPAIGN_LAUNCH),
  validate({ params: id }),
  async (req, res) => {
    const campaign = await service.unscheduleCampaign(req.user, req.params.id, requestInfo(req));
    sendSuccess(res, { message: 'Moved back to draft', data: { campaign } });
  },
);
router.post('/:id/cancel', requirePermission(P.CAMPAIGN_CANCEL), validate(schemas.note), async (req, res) => {
  const campaign = await service.cancelCampaign(req.user, req.params.id, req.body, requestInfo(req));
  sendSuccess(res, { message: 'Cancelled', data: { campaign } });
});

// ---- Results ----
router.get('/:id/recipients', view, validate(schemas.recipients), async (req, res) => {
  sendSuccess(res, { data: await service.listRecipients(req.user, req.params.id, req.query) });
});
router.post('/:id/export', view, validate({ params: id }), async (req, res) => {
  const { filename, csv } = await service.exportRecipients(req.user, req.params.id, requestInfo(req));
  res.set('Content-Type', 'text/csv; charset=utf-8');
  res.set('Content-Disposition', `attachment; filename="${filename}"`);
  res.send(csv);
});

export default router;
