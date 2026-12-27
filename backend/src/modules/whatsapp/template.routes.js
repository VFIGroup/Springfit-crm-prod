/**
 * WhatsApp templates beyond the read-only library, mounted inside /api/v1/whatsapp. Every route
 * names its own permission (this router is mounted before the chat routes' lead.view gate):
 *
 * - Sending (lead access, like a chat reply): the lead's brand's templates, prepare, send, and
 *   the brand's header files.
 * - Managing (whatsapp.templates): header files of any brand, which CRM field fills each blank.
 * - The editor (whatsapp.templates): drafts, Meta's rules, submit, edit, duplicate, delete, history.
 * - Analytics (whatsapp.templates): sent, delivered, read, failed, costs, failure reasons, CSV.
 */
import express, { Router } from 'express';
import { z } from 'zod';
import { LEAD_BRAND_KEYS } from '#constants/leads.js';
import { PERMISSIONS } from '#constants/permissions.js';
import { authenticate } from '#middlewares/authenticate.js';
import { requirePermission } from '#middlewares/authorize.js';
import { validate } from '#middlewares/validate.js';
import { AUDIT_ACTIONS } from '#modules/audit/audit-log.model.js';
import { recordAudit } from '#modules/audit/audit.service.js';
import { findLeadInScope } from '#modules/lead/lead.access.js';
import { sendSuccess } from '#utils/api-response.js';
import { getRequestInfo as requestInfo } from '#utils/request.js';
import { objectId } from '#utils/validation.js';
import { VARIABLE_SOURCES, VARIABLE_SOURCE_KEYS } from './template-fields.js';
import * as analytics from './template-analytics.js';
import { metaReportedCosts } from './pricing/meta-costs.js';
import * as editor from './template-editor.js';
import * as library from './template-library.js';
import * as media from './template-media.js';
import * as send from './template-send.js';

const router = Router();

const noStore = (_req, res, next) => {
  res.set('Cache-Control', 'no-store');
  next();
};
const canRead = [authenticate, requirePermission(PERMISSIONS.LEAD_VIEW), noStore];
const canSend = [authenticate, requirePermission(PERMISSIONS.LEAD_UPDATE), noStore];
const canManage = [authenticate, requirePermission(PERMISSIONS.WHATSAPP_TEMPLATES), noStore];

const leadParams = z.object({ leadId: objectId('Lead') });
const mediaKinds = z.enum(['IMAGE', 'VIDEO', 'DOCUMENT']);
const values = z.record(z.string().max(80), z.string().max(2000)).default({});
const templateRef = z.union([
  z.object({ id: objectId('Template') }).strict(),
  z.object({ name: z.string().trim().min(1).max(512), language: z.string().trim().min(2).max(15) }).strict(),
]);

const schemas = {
  lead: { params: leadParams },
  // Prepare takes the same body as send (the confirmation and key are ignored here).
  prepare: {
    params: leadParams,
    body: z
      .object({
        template: templateRef,
        values,
        mediaId: objectId('File').nullish(),
        confirm: z.unknown().optional(),
        sendKey: z.string().max(120).optional(),
      })
      .strict(),
  },
  send: {
    params: leadParams,
    body: z
      .object({
        template: templateRef,
        values,
        mediaId: objectId('File').nullish(),
        // The lead and brand shown in the confirmation (must still be this lead's).
        confirm: z.object({ leadId: objectId('Lead'), brand: z.enum(LEAD_BRAND_KEYS) }).strict(),
        // Optional: a key for this one send; sending again with it never sends twice.
        sendKey: z
          .string()
          .trim()
          .min(8)
          .max(120)
          .regex(/^[\w:.-]+$/)
          .optional(),
      })
      .strict(),
  },
  leadMedia: { params: leadParams, query: z.object({ kind: mediaKinds.optional() }) },
  leadMediaItem: { params: leadParams.extend({ mediaId: objectId('File') }) },
  brandMedia: { query: z.object({ brand: z.enum(LEAD_BRAND_KEYS), kind: mediaKinds.optional() }) },
  brandMediaItem: {
    params: z.object({ mediaId: objectId('File') }),
    query: z.object({ brand: z.enum(LEAD_BRAND_KEYS) }),
  },
  mapping: {
    params: z.object({ templateId: objectId('Template') }),
    body: z
      .object({ mapping: z.record(z.string().max(80), z.enum(VARIABLE_SOURCE_KEYS).or(z.literal(''))) })
      .strict(),
  },
};

// The editor's fields. Lengths are generous here: Meta's own limits are checked by
// template-editor.js validateDraft and reported per field.
const draftButton = z
  .object({
    type: z.enum(['QUICK_REPLY', 'URL', 'PHONE_NUMBER', 'COPY_CODE']),
    text: z.string().max(40).default(''),
    url: z.string().trim().max(2000).nullish(),
    example: z.string().trim().max(2000).nullish(),
    phone: z.string().trim().max(25).nullish(),
  })
  .strict();
const draftFields = {
  name: z.string().max(512).optional(),
  language: z.string().max(15).optional(),
  category: z.enum(['MARKETING', 'UTILITY', 'AUTHENTICATION']).optional(),
  parameterFormat: z.enum(['POSITIONAL', 'NAMED']).optional(),
  header: z
    .object({
      format: z.enum(['NONE', 'TEXT', 'IMAGE', 'VIDEO', 'DOCUMENT']),
      text: z.string().max(200).default(''),
      media: objectId('File').nullish(),
    })
    .strict()
    .optional(),
  body: z.string().max(2000).optional(),
  footer: z.string().max(200).optional(),
  buttons: z.array(draftButton).max(12).optional(),
  samples: z.record(z.string().max(80), z.string().max(400)).optional(),
  auth: z
    .object({
      securityRecommendation: z.boolean().default(true),
      codeExpirationMinutes: z.number().int().min(1).max(90).nullish(),
      buttonText: z.string().max(25).default(''),
    })
    .strict()
    .optional(),
};
const draftParams = z.object({ draftId: objectId('Draft') });
const templateParams = z.object({ templateId: objectId('Template') });
schemas.drafts = {
  query: z.object({
    brand: z.enum(LEAD_BRAND_KEYS),
    status: z.enum(['open', 'draft', 'failed', 'submitted']).optional(),
  }),
};
schemas.newDraft = { body: z.object({ brand: z.enum(LEAD_BRAND_KEYS), ...draftFields }).strict() };
schemas.checkDraft = {
  body: z
    .object({ brand: z.enum(LEAD_BRAND_KEYS), editOf: z.string().max(32).nullish(), ...draftFields })
    .strict(),
};
schemas.draft = { params: draftParams };
schemas.saveDraft = { params: draftParams, body: z.object(draftFields).strict() };
schemas.template = { params: templateParams };
schemas.duplicate = {
  params: templateParams,
  body: z.object({ name: z.string().trim().max(512).optional() }).strict(),
};
schemas.duplicateDraft = {
  params: draftParams,
  body: z.object({ name: z.string().trim().max(512).optional() }).strict(),
};
schemas.deleteTemplate = {
  params: templateParams,
  body: z.object({ confirmName: z.string().max(512) }).strict(),
};

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD');
schemas.analytics = {
  query: z.object({
    brand: z.enum(LEAD_BRAND_KEYS).optional(),
    from: day.optional(),
    to: day.optional(),
    template: z.string().trim().max(512).optional(),
    origin: z.enum(send.SEND_ORIGINS).optional(),
  }),
};

schemas.metaCosts = {
  query: z.object({ brand: z.enum(LEAD_BRAND_KEYS).optional(), from: day.optional(), to: day.optional() }),
};

const rawMedia = express.raw({ type: media.MEDIA_TYPES, limit: media.MAX_MEDIA_BYTES });
const contentType = (req) =>
  String(req.get('content-type') ?? '')
    .split(';')[0]
    .trim()
    .toLowerCase();
const fileName = (req) => {
  try {
    return decodeURIComponent(req.get('x-filename') ?? '').slice(0, 200);
  } catch {
    return '';
  }
};

// ---- Sending (lead access) ----

router.get('/template-fields', ...canRead, (_req, res) => {
  sendSuccess(res, { data: { fields: VARIABLE_SOURCES } });
});
router.get('/leads/:leadId/templates', ...canRead, validate(schemas.lead), async (req, res) => {
  sendSuccess(res, { data: await send.templatesForLead(req.user, req.params.leadId) });
});
router.post('/leads/:leadId/templates/prepare', ...canSend, validate(schemas.prepare), async (req, res) => {
  sendSuccess(res, { data: await send.prepareTemplateSend(req.user, req.params.leadId, req.body) });
});
router.post('/leads/:leadId/templates/send', ...canSend, validate(schemas.send), async (req, res) => {
  const result = await send.sendTemplateMessage(req.user, req.params.leadId, { ...req.body, origin: 'chat' });
  sendSuccess(res, {
    statusCode: result.duplicate ? 200 : 201,
    message: result.duplicate ? 'Already sent with this key' : 'Sent',
    data: result,
  });
});

// The lead's brand's header files: list, add, look at.
router.get('/leads/:leadId/template-media', ...canSend, validate(schemas.leadMedia), async (req, res) => {
  const lead = await findLeadInScope(req.user, req.params.leadId);
  sendSuccess(res, { data: { items: await media.listTemplateMedia(lead.brand, req.query) } });
});
router.post(
  '/leads/:leadId/template-media',
  ...canSend,
  validate(schemas.lead),
  rawMedia,
  async (req, res) => {
    const lead = await findLeadInScope(req.user, req.params.leadId);
    const item = await media.uploadTemplateMedia({
      actor: req.user,
      brand: lead.brand,
      buffer: req.body,
      mimeType: contentType(req),
      filename: fileName(req),
    });
    await recordAudit({
      actor: req.user,
      action: AUDIT_ACTIONS.WHATSAPP_TEMPLATE_MEDIA,
      target: { type: 'WhatsAppTemplateMedia', id: item.id },
      changes: { added: item.filename, brand: lead.brand },
      requestInfo: requestInfo(req),
    });
    sendSuccess(res, { statusCode: 201, data: { item } });
  },
);
router.get(
  '/leads/:leadId/template-media/:mediaId/link',
  ...canSend,
  validate(schemas.leadMediaItem),
  async (req, res) => {
    const lead = await findLeadInScope(req.user, req.params.leadId);
    sendSuccess(res, { data: await media.templateMediaLink(req.params.mediaId, lead.brand) });
  },
);

// ---- Managing (whatsapp.templates) ----

router.get('/templates/media', ...canManage, validate(schemas.brandMedia), async (req, res) => {
  sendSuccess(res, { data: { items: await media.listTemplateMedia(req.query.brand, req.query) } });
});
router.post(
  '/templates/media',
  ...canManage,
  validate({ query: z.object({ brand: z.enum(LEAD_BRAND_KEYS) }) }),
  rawMedia,
  async (req, res) => {
    const item = await media.uploadTemplateMedia({
      actor: req.user,
      brand: req.query.brand,
      buffer: req.body,
      mimeType: contentType(req),
      filename: fileName(req),
    });
    await recordAudit({
      actor: req.user,
      action: AUDIT_ACTIONS.WHATSAPP_TEMPLATE_MEDIA,
      target: { type: 'WhatsAppTemplateMedia', id: item.id },
      changes: { added: item.filename, brand: req.query.brand },
      requestInfo: requestInfo(req),
    });
    sendSuccess(res, { statusCode: 201, data: { item } });
  },
);
router.get(
  '/templates/media/:mediaId/link',
  ...canManage,
  validate(schemas.brandMediaItem),
  async (req, res) => {
    sendSuccess(res, { data: await media.templateMediaLink(req.params.mediaId, req.query.brand) });
  },
);
router.delete(
  '/templates/media/:mediaId',
  ...canManage,
  validate(schemas.brandMediaItem),
  async (req, res) => {
    await media.removeTemplateMedia(req.params.mediaId, req.query.brand);
    await recordAudit({
      actor: req.user,
      action: AUDIT_ACTIONS.WHATSAPP_TEMPLATE_MEDIA,
      target: { type: 'WhatsAppTemplateMedia', id: req.params.mediaId },
      changes: { removed: true, brand: req.query.brand },
      requestInfo: requestInfo(req),
    });
    sendSuccess(res, { message: 'Removed' });
  },
);
router.put(
  '/templates/library/:templateId/mapping',
  ...canManage,
  validate(schemas.mapping),
  async (req, res) => {
    sendSuccess(res, {
      message: 'Saved',
      data: await library.setVariableMap(req.user, req.params.templateId, req.body.mapping, requestInfo(req)),
    });
  },
);

// ---- Analytics (whatsapp.templates) ----

router.get('/templates/analytics', ...canManage, validate(schemas.analytics), async (req, res) => {
  sendSuccess(res, { data: await analytics.templateAnalytics(req.query) });
});
// What Meta itself reports for the brand's account (its own approximate amounts; asks Meta).
router.get('/templates/analytics/meta-costs', ...canManage, validate(schemas.metaCosts), async (req, res) => {
  const { start, end } = analytics.analyticsPeriod(req.query);
  const days = { from: start.toISOString().slice(0, 10), to: end.toISOString().slice(0, 10) };
  sendSuccess(res, { data: await metaReportedCosts({ brand: req.query.brand, ...days }) });
});
router.get('/templates/analytics/export', ...canManage, validate(schemas.analytics), async (req, res) => {
  const { filename, csv } = await analytics.templateAnalyticsCsv(req.query);
  res.set('Content-Type', 'text/csv; charset=utf-8');
  res.set('Content-Disposition', `attachment; filename="${filename}"`);
  res.send(csv);
});

// ---- The editor (whatsapp.templates) ----

router.get('/templates/editor', ...canManage, (_req, res) => {
  sendSuccess(res, { data: editor.editorOptions() });
});
router.get('/templates/drafts', ...canManage, validate(schemas.drafts), async (req, res) => {
  sendSuccess(res, { data: { drafts: await editor.listDrafts(req.query) } });
});
router.post('/templates/drafts', ...canManage, validate(schemas.newDraft), async (req, res) => {
  sendSuccess(res, {
    statusCode: 201,
    message: 'Saved',
    data: { draft: await editor.createDraft(req.user, req.body, requestInfo(req)) },
  });
});
// Meta's rules for what is typed, without saving (the editor's live checks).
router.post('/templates/drafts/check', ...canManage, validate(schemas.checkDraft), async (req, res) => {
  sendSuccess(res, { data: await editor.checkDraft(req.body) });
});
router.get('/templates/drafts/:draftId', ...canManage, validate(schemas.draft), async (req, res) => {
  sendSuccess(res, { data: { draft: await editor.getDraft(req.params.draftId) } });
});
router.put('/templates/drafts/:draftId', ...canManage, validate(schemas.saveDraft), async (req, res) => {
  sendSuccess(res, {
    message: 'Saved',
    data: { draft: await editor.updateDraft(req.user, req.params.draftId, req.body, requestInfo(req)) },
  });
});
router.delete('/templates/drafts/:draftId', ...canManage, validate(schemas.draft), async (req, res) => {
  await editor.deleteDraft(req.user, req.params.draftId, requestInfo(req));
  sendSuccess(res, { message: 'Deleted' });
});
router.post('/templates/drafts/:draftId/submit', ...canManage, validate(schemas.draft), async (req, res) => {
  sendSuccess(res, {
    message: 'Sent to Meta for review',
    data: { draft: await editor.submitDraft(req.user, req.params.draftId, requestInfo(req)) },
  });
});
router.post(
  '/templates/drafts/:draftId/duplicate',
  ...canManage,
  validate(schemas.duplicateDraft),
  async (req, res) => {
    sendSuccess(res, {
      statusCode: 201,
      data: {
        draft: await editor.duplicate(
          req.user,
          { draftId: req.params.draftId, name: req.body.name },
          requestInfo(req),
        ),
      },
    });
  },
);
router.get('/templates/drafts/:draftId/history', ...canManage, validate(schemas.draft), async (req, res) => {
  sendSuccess(res, { data: { events: await editor.templateHistory({ draftId: req.params.draftId }) } });
});
router.post(
  '/templates/library/:templateId/duplicate',
  ...canManage,
  validate(schemas.duplicate),
  async (req, res) => {
    sendSuccess(res, {
      statusCode: 201,
      data: {
        draft: await editor.duplicate(
          req.user,
          { templateId: req.params.templateId, name: req.body.name },
          requestInfo(req),
        ),
      },
    });
  },
);
router.post(
  '/templates/library/:templateId/edit',
  ...canManage,
  validate(schemas.template),
  async (req, res) => {
    sendSuccess(res, {
      data: { draft: await editor.draftForEdit(req.user, req.params.templateId, requestInfo(req)) },
    });
  },
);
router.delete(
  '/templates/library/:templateId',
  ...canManage,
  validate(schemas.deleteTemplate),
  async (req, res) => {
    await editor.deleteLibraryTemplate(req.user, req.params.templateId, req.body, requestInfo(req));
    sendSuccess(res, { message: 'Deleted at Meta' });
  },
);
router.get(
  '/templates/library/:templateId/history',
  ...canManage,
  validate(schemas.template),
  async (req, res) => {
    sendSuccess(res, {
      data: { events: await editor.templateHistory({ templateId: req.params.templateId }) },
    });
  },
);

export default router;
