/**
 * WhatsApp templates beyond the read-only library, mounted inside /api/v1/whatsapp. Every route
 * names its own permission (this router is mounted before the chat routes' lead.view gate):
 *
 * - Sending (lead access, like a chat reply): the lead's brand's templates, prepare, send, and
 *   the brand's header files.
 * - Managing (whatsapp.templates): header files of any brand, which CRM field fills each blank.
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

export default router;
