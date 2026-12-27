/**
 * WhatsApp → Campaigns, mounted at /api/v1/whatsapp/campaigns (docs/whatsapp-campaigns.md → "API").
 * Each step has its own permission: view, create, approve, launch (and pause/resume), cancel.
 * Responses are never cached: they carry customer counts and masked numbers.
 */
import express, { Router } from 'express';
import { z } from 'zod';
import { LEAD_BRAND_KEYS } from '#constants/leads.js';
import { PERMISSIONS as P } from '#constants/permissions.js';
import { authenticate } from '#middlewares/authenticate.js';
import { requireAnyPermission, requirePermission } from '#middlewares/authorize.js';
import { validate } from '#middlewares/validate.js';
import { audienceSelection } from '#modules/audience/audience.validation.js';
import { sendSuccess } from '#utils/api-response.js';
import { getRequestInfo as requestInfo } from '#utils/request.js';
import { idParams, objectId, paginationQuery } from '#utils/validation.js';
import { CAMPAIGN_PURPOSE_KEYS, CAMPAIGN_STATUS_KEYS, VARIABLE_SOURCES } from './campaign.model.js';
import { MAX_MEDIA_BYTES, MEDIA_TYPES } from '../template-media.js';
import * as service from './campaign.service.js';
import { loadSettings } from './campaign.settings.js';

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
// 0 would make every message look free and a budget endless: leave it empty instead.
const rateInr = z.number().positive('Enter a rate above 0, or leave it empty').max(100).nullable();
const money = z.number().min(0).max(10_000_000).nullable();

// The same choices as the Audience module's own campaign endpoints.
const selection = z.object(audienceSelection).strict();
const mediaKind = z.enum(['IMAGE', 'VIDEO', 'DOCUMENT']);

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
          .object({ mediaId: objectId('File') })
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
  media: { query: z.object({ brand: z.enum(LEAD_BRAND_KEYS), kind: mediaKind.optional() }) },
  mediaUpload: { query: z.object({ brand: z.enum(LEAD_BRAND_KEYS) }) },
  mediaLink: {
    params: z.object({ mediaId: objectId('File') }),
    query: z.object({ brand: z.enum(LEAD_BRAND_KEYS) }),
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
              .object({ inr: rateInr, note: text(200).nullable().optional() })
              .strict()
              .optional(),
            UTILITY: z
              .object({ inr: rateInr, note: text(200).nullable().optional() })
              .strict()
              .optional(),
            AUTHENTICATION: z
              .object({ inr: rateInr, note: text(200).nullable().optional() })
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
  sendSuccess(res, { data: { settings: service.settingsView(await loadSettings({ fresh: true })) } });
});
router.patch(
  '/settings',
  requirePermission(P.WHATSAPP_MANAGE),
  validate(schemas.settings),
  async (req, res) => {
    sendSuccess(res, {
      message: 'Campaign settings saved',
      data: { settings: await service.changeSettings(req.user, req.body, requestInfo(req)) },
    });
  },
);
router.get('/templates', create, validate(schemas.templates), async (req, res) => {
  sendSuccess(res, { data: { templates: await service.listCampaignTemplates(req.user, req.query) } });
});

// The brand's header files (shared with WhatsApp → Templates): list, look at, add.
router.get('/media', create, validate(schemas.media), async (req, res) => {
  sendSuccess(res, { data: { items: await service.listCampaignMedia(req.user, req.query) } });
});
// Whoever may see a campaign (an approver) sees its header picture.
router.get('/media/:mediaId/link', view, validate(schemas.mediaLink), async (req, res) => {
  sendSuccess(res, { data: await service.campaignMediaLink(req.user, req.params.mediaId, req.query) });
});
// Raw bytes with the file's own Content-Type; its name URI-encoded in X-Filename.
router.post(
  '/media',
  create,
  validate(schemas.mediaUpload),
  express.raw({ type: MEDIA_TYPES, limit: MAX_MEDIA_BYTES }),
  async (req, res) => {
    let filename = '';
    try {
      filename = decodeURIComponent(String(req.get('x-filename') ?? '')).slice(0, 200);
    } catch {
      // a name we can't read: the file gets a plain one
    }
    const item = await service.uploadCampaignMedia(
      req.user,
      {
        brand: req.query.brand,
        buffer: req.body,
        mimeType: String(req.get('content-type') ?? '')
          .split(';')[0]
          .trim(),
        filename,
      },
      requestInfo(req),
    );
    sendSuccess(res, { statusCode: 201, message: 'File added', data: { item } });
  },
);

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

// ---- Audience (WhatsApp → Audience & Segments) ----
router.get('/:id/audience/segments', create, validate({ params: id }), async (req, res) => {
  sendSuccess(res, { data: { segments: await service.audienceSegments(req.user, req.params.id) } });
});
router.get('/:id/audience/leads', create, validate(schemas.leadSearch), async (req, res) => {
  sendSuccess(res, { data: { leads: await service.audienceLeadSearch(req.user, req.params.id, req.query) } });
});
router.get('/:id/audience/imports', create, validate({ params: id }), async (req, res) => {
  sendSuccess(res, { data: { imports: await service.audienceImports(req.user, req.params.id) } });
});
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
