/**
 * WhatsApp chats in the CRM, mounted at /api/v1/whatsapp. Chats are reached through their lead,
 * so the lead's scope rules decide who sees them: reading needs lead.view, writing lead.update.
 */
import express, { Router } from 'express';
import { z } from 'zod';
import { LEAD_BRAND_KEYS } from '#constants/leads.js';
import { PERMISSIONS } from '#constants/permissions.js';
import { authenticate } from '#middlewares/authenticate.js';
import { requirePermission } from '#middlewares/authorize.js';
import { validate } from '#middlewares/validate.js';
import { LEAD_SCOPE_FIELDS } from '#modules/lead/lead.access.js';
import { canUseIvrDesk } from '#modules/ivr/ivr-desk.js';
import { subscribeTopic, topicListenerCount } from '#modules/notification/notification.bus.js';
import { isInScope } from '#utils/access-control.js';
import { ApiError } from '#utils/api-error.js';
import { openEventStream } from '#utils/sse.js';
import { sendSuccess } from '#utils/api-response.js';
import { objectId, paginationQuery } from '#utils/validation.js';
import * as service from './whatsapp.service.js';

const leadParams = z.object({ leadId: objectId('Lead') });
const flag = z
  .enum(['true', 'false', '1', '0'])
  .optional()
  .transform((value) => value === 'true' || value === '1');

const schemas = {
  inbox: {
    query: z.object({
      ...paginationQuery,
      unread: flag,
      mine: flag,
      q: z.string().trim().max(100).optional(),
      brand: z.enum(LEAD_BRAND_KEYS).optional(),
    }),
  },
  chat: { params: leadParams, query: z.object({ before: objectId('Message').optional() }) },
  lead: { params: leadParams },
  sendText: {
    params: leadParams,
    body: z
      .object({
        text: z
          .string({ error: 'Write a message' })
          .trim()
          .min(1, 'Write a message')
          .max(4096, 'A WhatsApp message can be at most 4096 characters'),
        // Reply to this message of the chat (shown quoted, like in WhatsApp).
        replyTo: objectId('Message').optional(),
      })
      .strict(),
  },
  react: {
    params: z.object({ leadId: objectId('Lead'), messageId: objectId('Message') }),
    // An emoji, or '' to remove our reaction.
    body: z.object({ emoji: z.string().max(16, 'Pick one emoji') }).strict(),
  },
  sendTemplate: {
    params: leadParams,
    body: z
      .object({
        name: z.string().trim().min(1).max(512),
        language: z.string().trim().min(2).max(15),
        params: z
          .object({
            header: z.record(z.string(), z.string().max(1000)).optional(),
            body: z.record(z.string(), z.string().max(1000)).optional(),
          })
          .optional(),
      })
      .strict(),
  },
  templates: { query: z.object({ leadId: objectId('Lead'), fresh: flag }) },
  media: { params: z.object({ messageId: objectId('Message') }) },
};

/** Caption and file name travel in headers (URI-encoded), so they stay out of access logs. */
function headerText(req, name, max) {
  const raw = req.get(name);
  if (!raw) return undefined;
  try {
    return decodeURIComponent(raw).trim().slice(0, max) || undefined;
  } catch {
    return undefined;
  }
}

const router = Router();
const canWrite = requirePermission(PERMISSIONS.LEAD_UPDATE);

router.use(authenticate, requirePermission(PERMISSIONS.LEAD_VIEW));
// Chats are personal data: never cached.
router.use((_req, res, next) => {
  res.set('Cache-Control', 'no-store');
  next();
});

// Live: "lead X's chat changed", for the leads this person can see. One per open tab.
const MAX_STREAMS = 1000;
router.get('/stream', (req, res) => {
  if (topicListenerCount(service.WHATSAPP_TOPIC) >= MAX_STREAMS) {
    throw ApiError.tooManyRequests('Too many live chats open. Close some and reload.', {
      code: 'TOO_MANY_STREAMS',
    });
  }
  const seesIvrDesk = canUseIvrDesk(req.user);
  let unsubscribe = () => {};
  const send = openEventStream(req, res, () => unsubscribe());
  send({ type: 'ready' });
  unsubscribe = subscribeTopic(service.WHATSAPP_TOPIC, (event) => {
    if (seesIvrDesk || isInScope(req.user, event.lead, LEAD_SCOPE_FIELDS)) {
      send({ type: 'whatsapp', leadId: event.leadId, kind: event.kind });
    }
  });
});

router.get('/summary', async (req, res) => {
  sendSuccess(res, { data: await service.inboxSummary(req.user) });
});
router.get('/inbox', validate(schemas.inbox), async (req, res) => {
  sendSuccess(res, { data: await service.listInbox(req.user, req.query) });
});
router.get('/templates', validate(schemas.templates), async (req, res) => {
  sendSuccess(res, {
    data: await service.listTemplates(req.user, req.query.leadId, { fresh: req.query.fresh }),
  });
});
router.get('/messages/:messageId/media', validate(schemas.media), async (req, res) => {
  sendSuccess(res, { data: { file: await service.mediaLink(req.user, req.params.messageId) } });
});

router.get('/leads/:leadId', validate(schemas.chat), async (req, res) => {
  sendSuccess(res, { data: await service.getLeadChat(req.user, req.params.leadId, req.query) });
});
router.post('/leads/:leadId/read', validate(schemas.lead), async (req, res) => {
  sendSuccess(res, { data: await service.markChatRead(req.user, req.params.leadId) });
});
router.post('/leads/:leadId/messages', canWrite, validate(schemas.sendText), async (req, res) => {
  const message = await service.sendText(req.user, req.params.leadId, req.body);
  sendSuccess(res, { statusCode: 201, message: 'Sent', data: { message } });
});
router.post(
  '/leads/:leadId/messages/:messageId/reaction',
  canWrite,
  validate(schemas.react),
  async (req, res) => {
    const reactions = await service.sendReaction(req.user, req.params.leadId, req.params.messageId, req.body);
    sendSuccess(res, { data: { reactions } });
  },
);
router.post('/leads/:leadId/templates', canWrite, validate(schemas.sendTemplate), async (req, res) => {
  const message = await service.sendTemplate(req.user, req.params.leadId, req.body);
  sendSuccess(res, { statusCode: 201, message: 'Sent', data: { message } });
});
// A file: raw bytes with its own Content-Type. Caption and file name in X-Caption / X-Filename.
router.post(
  '/leads/:leadId/files',
  canWrite,
  validate(schemas.lead),
  express.raw({ type: service.SENDABLE_FILE_TYPES, limit: service.MAX_SEND_BYTES }),
  async (req, res) => {
    const message = await service.sendFile(req.user, req.params.leadId, req.body, {
      mimeType: String(req.get('content-type') ?? '')
        .split(';')[0]
        .trim()
        .toLowerCase(),
      filename: headerText(req, 'x-filename', 200),
      caption: headerText(req, 'x-caption', 1024),
    });
    sendSuccess(res, { statusCode: 201, message: 'Sent', data: { message } });
  },
);

export default router;
