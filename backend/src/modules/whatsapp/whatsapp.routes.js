/**
 * WhatsApp chats in the CRM, mounted at /api/v1/whatsapp. Chats are reached through their lead,
 * so the lead's scope rules decide who sees them: reading needs lead.view, writing lead.update.
 */
import express, { Router } from 'express';
import { z } from 'zod';
import { LEAD_BRAND_KEYS } from '#constants/leads.js';
import { PERMISSIONS } from '#constants/permissions.js';
import { authenticate } from '#middlewares/authenticate.js';
import { requireAnyPermission, requirePermission } from '#middlewares/authorize.js';
import * as consentPrompts from '#modules/audience/consent-prompt.service.js';
import * as sending from './send-status.js';
import { getRequestInfo as requestInfo } from '#utils/request.js';
import { validate } from '#middlewares/validate.js';
import { LEAD_SCOPE_FIELDS } from '#modules/lead/lead.access.js';
import { canUseIvrDesk } from '#modules/ivr/ivr-desk.js';
import { subscribeTopic, topicListenerCount } from '#modules/notification/notification.bus.js';
import { isInScope } from '#utils/access-control.js';
import { ApiError } from '#utils/api-error.js';
import { openEventStream } from '#utils/sse.js';
import { sendSuccess } from '#utils/api-response.js';
import { objectId, paginationQuery } from '#utils/validation.js';
import { AI_LIMITS, AI_MODE_INFO, AI_MODEL_KEYS, CREDIT_PROVIDERS } from '#constants/ai.js';
import * as credit from './ai/ai.credit.js';
import { historyFile } from './history/history.media.js';
import historyRoutes from './history/history.routes.js';
import * as assistant from './ai/ai.service.js';
import { usageReport } from './ai/ai.usage.js';
import * as service from './whatsapp.service.js';
import * as templates from './template-library.js';
import templateRoutes from './template.routes.js';
import { TEMPLATE_CATEGORIES, TEMPLATE_QUALITIES, TEMPLATE_STATUS_GROUPS } from './template.model.js';

const leadParams = z.object({ leadId: objectId('Lead') });
const numberParams = z.object({ phoneNumberId: z.string().regex(/^\d{1,32}$/, 'Not a phone number id') });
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
  consentRequest: {
    params: leadParams,
    body: z.object({ resubscribeRequest: z.boolean().default(false) }).strict(),
  },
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
  templateLibrary: {
    query: z.object({
      brand: z.enum(LEAD_BRAND_KEYS).optional(),
      status: z.enum([...Object.keys(TEMPLATE_STATUS_GROUPS), 'other']).optional(),
      category: z.enum(TEMPLATE_CATEGORIES).optional(),
      quality: z.enum(TEMPLATE_QUALITIES).optional(),
      sendable: flag,
      q: z.string().trim().max(100).optional(),
    }),
  },
  templateRefresh: { body: z.object({ brand: z.enum(LEAD_BRAND_KEYS) }).strict() },
  brandSending: {
    params: z.object({ brand: z.enum(LEAD_BRAND_KEYS) }),
    body: z
      .object({
        enabled: z.boolean({ error: 'Say whether sending is on' }),
        note: z.string().trim().max(300).optional(),
      })
      .strict(),
  },
  number: { params: numberParams },
  releaseIndependent: {
    params: z.object({ brand: z.enum(LEAD_BRAND_KEYS) }),
    body: z.object({ confirmPartnerBilling: z.boolean().optional() }).strict(),
  },
  activateAi: {
    params: numberParams,
    body: z.object({ confirmNoOtherBot: z.boolean().optional() }).strict(),
  },
  media: { params: z.object({ messageId: objectId('Message') }) },
  historyFile: {
    params: z.object({ messageId: objectId('Message'), index: z.coerce.number().int().min(0).max(50) }),
  },
  // AI assistant
  aiSettings: {
    body: z
      .object({
        model: z.enum(AI_MODEL_KEYS).optional(),
        instructions: z.string().max(AI_LIMITS.instructions).optional(),
        humanWaitMinutes: z.coerce.number().int().min(1).max(1440).optional(),
        maxRepliesPerDay: z.coerce.number().int().min(1).max(100).optional(),
        // Email Developers and Super Admins when estimated AI credit falls to this many US dollars.
        lowBalanceUsd: z.coerce.number().min(0.5, 'At least $0.50').max(100000).optional(),
        // Orbi, the helper on every page.
        orbiEnabled: z.boolean().optional(),
        orbiDailyLimit: z.coerce.number().int().min(1).max(2000).optional(),
        orbiOffRoles: z
          .array(z.string().regex(/^[a-f\d]{24}$/i, 'Not a role'))
          .max(200)
          .optional(),
        brands: z
          .array(
            z
              .object({
                brand: z.enum(LEAD_BRAND_KEYS),
                mode: z.enum(AI_MODE_INFO.map((mode) => mode.key)).optional(),
                model: z.enum(AI_MODEL_KEYS).nullable().optional(),
                knowledge: z.string().max(AI_LIMITS.knowledge).optional(),
              })
              .strict(),
          )
          .max(LEAD_BRAND_KEYS.length)
          .optional(),
      })
      .strict(),
  },
  aiTest: {
    body: z
      .object({
        brand: z.enum(LEAD_BRAND_KEYS),
        model: z.enum(AI_MODEL_KEYS),
        customerName: z.string().trim().max(100).optional(),
        knowledge: z.string().max(AI_LIMITS.knowledge).optional(),
        messages: z
          .array(
            z
              .object({ from: z.enum(['customer', 'business']), text: z.string().trim().min(1).max(2000) })
              .strict(),
          )
          .min(1, 'Write a customer message')
          .max(40),
      })
      .strict(),
  },
  aiStats: { query: z.object({ days: z.coerce.number().int().min(1).max(365).default(30) }) },
  aiUsage: { query: z.object({ days: z.coerce.number().int().min(1).max(90).default(30) }) },
  // Credit bought from a provider: a top-up (money added) or a sync (what its console shows now).
  aiCredit: {
    body: z
      .object({
        provider: z.enum(CREDIT_PROVIDERS),
        type: z.enum(['topup', 'sync']),
        amountUsd: z.coerce.number({ error: 'Enter an amount in US dollars' }).min(0).max(1_000_000),
        at: z.coerce.date().optional(),
        note: z.string().trim().max(200).optional(),
      })
      .strict()
      .refine((body) => body.type === 'sync' || body.amountUsd > 0, {
        path: ['amountUsd'],
        message: 'Enter the amount you added, more than $0',
      }),
  },
  aiCreditId: { params: z.object({ id: objectId('Credit entry') }) },
  rate: {
    params: z.object({ messageId: objectId('Message') }),
    body: z.object({ value: z.union([z.literal(1), z.literal(-1), z.literal(0)]) }).strict(),
  },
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
const aiManager = requirePermission(PERMISSIONS.AI_MANAGE);

// The AI assistant's settings, tests and results: developers (and Super Admin), who need no lead
// access, so these come before the lead check below.
const ai = [
  authenticate,
  aiManager,
  (_req, res, next) => {
    res.set('Cache-Control', 'no-store');
    next();
  },
];
// Developers: each brand's sending profile and numbers (send-status.js; never a token or secret),
// "Check health now" (Meta's health status, read-only), the emergency switch, AI activation and reset.
const overview = async () => sending.sendingOverview({ aiModes: await assistant.brandModes() });
router.get('/ai/sending', ...ai, async (_req, res) => {
  sendSuccess(res, { data: await overview() });
});
router.post('/ai/sending/check', ...ai, async (_req, res) => {
  await sending.checkAllHealth();
  sendSuccess(res, { data: await overview() });
});
router.patch('/ai/sending/brands/:brand', ...ai, validate(schemas.brandSending), async (req, res) => {
  await sending.setBrandSending(req.user, req.params.brand, req.body, requestInfo(req));
  sendSuccess(res, {
    message: req.body.enabled ? 'Sending is on' : 'Sending is off',
    data: await overview(),
  });
});
router.post(
  '/ai/sending/brands/:brand/release-independent',
  ...ai,
  validate(schemas.releaseIndependent),
  async (req, res) => {
    await sending.releaseIndependentLock(req.user, req.params.brand, req.body, requestInfo(req));
    sendSuccess(res, { message: 'Legacy sending allowed again', data: await overview() });
  },
);
router.post(
  '/ai/sending/numbers/:phoneNumberId/ai',
  ...ai,
  validate(schemas.activateAi),
  async (req, res) => {
    await sending.activateAi(req.user, req.params.phoneNumberId, req.body, requestInfo(req));
    sendSuccess(res, { message: 'AI replies allowed', data: await overview() });
  },
);
router.delete('/ai/sending/numbers/:phoneNumberId/ai', ...ai, validate(schemas.number), async (req, res) => {
  await sending.deactivateAi(req.user, req.params.phoneNumberId, requestInfo(req));
  sendSuccess(res, { message: 'AI replies stopped', data: await overview() });
});
router.post('/ai/sending/numbers/:phoneNumberId/reset', ...ai, validate(schemas.number), async (req, res) => {
  await sending.resetNumberStatus(req.user, req.params.phoneNumberId, requestInfo(req));
  sendSuccess(res, { message: 'Set back to unverified', data: await overview() });
});
// Developers: settings, the test screen and the model comparison.
router.get('/ai/settings', ...ai, async (_req, res) => {
  sendSuccess(res, { data: await assistant.getSettingsView() });
});
router.patch('/ai/settings', ...ai, validate(schemas.aiSettings), async (req, res) => {
  sendSuccess(res, { message: 'Saved', data: await assistant.updateSettings(req.user, req.body) });
});
router.post('/ai/test', ...ai, validate(schemas.aiTest), async (req, res) => {
  sendSuccess(res, { data: await assistant.testAssistant(req.user, req.body) });
});
router.get('/ai/stats', ...ai, validate(schemas.aiStats), async (req, res) => {
  sendSuccess(res, { data: await assistant.aiStats(req.query) });
});
// Usage and credit: tokens and cost, the estimated credit left, and what's been added.
router.get('/ai/usage', ...ai, validate(schemas.aiUsage), async (req, res) => {
  sendSuccess(res, { data: await usageReport(req.query) });
});
router.get('/ai/credit', ...ai, async (_req, res) => {
  sendSuccess(res, { data: await credit.creditOverview() });
});
router.post('/ai/credit', ...ai, validate(schemas.aiCredit), async (req, res) => {
  sendSuccess(res, { statusCode: 201, message: 'Saved', data: await credit.addCredit(req.user, req.body) });
});
router.delete('/ai/credit/:id', ...ai, validate(schemas.aiCreditId), async (req, res) => {
  sendSuccess(res, { message: 'Removed', data: await credit.removeCredit(req.user, req.params.id) });
});

// ---- Templates (WhatsApp → Templates) ----
// People who run WhatsApp (whatsapp.manage: Admin, Super Admin, Developer): every brand's template
// library, read from Meta by polling, and "Refresh now". Read-only towards Meta. Staff without it
// keep the chat's "Send a template" below (lead access), which lists the lead's brand's approved ones.
const templateManager = [
  authenticate,
  // People who run WhatsApp, or who write templates (whatsapp.templates).
  requireAnyPermission(PERMISSIONS.WHATSAPP_MANAGE, PERMISSIONS.WHATSAPP_TEMPLATES),
  (_req, res, next) => {
    res.set('Cache-Control', 'no-store');
    next();
  },
];
router.get('/templates/library', ...templateManager, validate(schemas.templateLibrary), async (req, res) => {
  sendSuccess(res, { data: await templates.templateLibrary(req.query) });
});
router.post(
  '/templates/library/refresh',
  ...templateManager,
  validate(schemas.templateRefresh),
  async (req, res) => {
    const result = await templates.refreshBrandTemplates(req.body.brand);
    sendSuccess(res, { message: result.ok ? 'Templates refreshed' : 'Refresh failed', data: { result } });
  },
);

// Importing old chats from ConvertWay (WhatsApp → Settings): Super Admin and Developer only.
router.use('/history', historyRoutes);

// Sending templates (lead access), header files, editor, analytics: each route has its own gate.
router.use(templateRoutes);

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

// A file of an imported message (from before the CRM): the same rule, another storage folder.
router.get('/messages/:messageId/history-files/:index', validate(schemas.historyFile), async (req, res) => {
  sendSuccess(res, { data: { file: await historyFile(req.user, req.params.messageId, req.params.index) } });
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
// WhatsApp marketing consent in the chat (modules/audience/consent-prompt.service.js): the person's
// status, and asking them with two reply buttons. Same permission as replying.
router.get('/leads/:leadId/consent', validate(schemas.lead), async (req, res) => {
  sendSuccess(res, { data: await consentPrompts.chatConsent(req.user, req.params.leadId) });
});
router.post('/leads/:leadId/consent', canWrite, validate(schemas.consentRequest), async (req, res) => {
  const data = await consentPrompts.sendConsentRequest(
    req.user,
    req.params.leadId,
    req.body,
    requestInfo(req),
  );
  sendSuccess(res, { statusCode: 201, message: 'Consent request sent', data });
});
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

// ---- AI assistant ----
// Staff: a suggested reply for a chat, and 👍 / 👎 on the assistant's messages.
router.post('/leads/:leadId/ai/suggest', canWrite, validate(schemas.lead), async (req, res) => {
  sendSuccess(res, { data: { suggestion: await assistant.suggestForLead(req.user, req.params.leadId) } });
});
router.post('/leads/:leadId/ai/take-over', canWrite, validate(schemas.lead), async (req, res) => {
  sendSuccess(res, {
    message: 'You took over this chat',
    data: { ai: await assistant.takeOverChat(req.user, req.params.leadId) },
  });
});
router.post('/leads/:leadId/ai/summary', canWrite, validate(schemas.lead), async (req, res) => {
  sendSuccess(res, { data: await assistant.summariseChat(req.user, req.params.leadId) });
});
router.post('/messages/:messageId/rating', canWrite, validate(schemas.rate), async (req, res) => {
  sendSuccess(res, { data: await assistant.rateMessage(req.user, req.params.messageId, req.body.value) });
});
export default router;
