/**
 * /api/v1/whatsapp/history: importing old chats (WhatsApp → Settings). Super Admin and Developer
 * only: whatsapp.history.import can't be given to any other role (BUILT_IN_PERMISSIONS).
 */
import express, { Router } from 'express';
import { z } from 'zod';
import { LEAD_BRAND_KEYS } from '#constants/leads.js';
import { PERMISSIONS } from '#constants/permissions.js';
import { authenticate } from '#middlewares/authenticate.js';
import { requirePermission } from '#middlewares/authorize.js';
import { validate } from '#middlewares/validate.js';
import { sendSuccess } from '#utils/api-response.js';
import { getRequestInfo as info } from '#utils/request.js';
import { idParams, objectId, paginationQuery } from '#utils/validation.js';
import { REVIEW_REASONS } from './history.model.js';
import { DATE_ORDERS, TIMEZONES } from './history.rows.js';
import { reviewFile } from './history.media.js';
import * as history from './history.service.js';

const brand = z.enum(LEAD_BRAND_KEYS);
const reason = z.enum(Object.keys(REVIEW_REASONS));
const params = idParams('Import');
const schemas = {
  list: { query: z.object({ ...paginationQuery, brand: brand.optional() }) },
  create: {
    body: z
      .object({
        brand,
        fileName: z.string().trim().min(1).max(200),
        size: z
          .number()
          .int()
          .min(1, 'The file is empty')
          .max(history.MAX_FILE_BYTES, 'The file is too big. Split it into smaller ones.'),
        timezone: z.enum(TIMEZONES).default('Asia/Kolkata'),
        dateOrder: z.enum(DATE_ORDERS).default('auto'),
      })
      .strict(),
  },
  one: { params },
  part: { params: params.extend({ part: z.coerce.number().int().min(0).max(1000) }) },
  check: {
    params,
    body: z
      .object({ timezone: z.enum(TIMEZONES).optional(), dateOrder: z.enum(DATE_ORDERS).optional() })
      .strict(),
  },
  start: { params, body: z.object({ confirmWarnings: z.boolean().optional() }).strict() },
  review: { params, query: z.object({ ...paginationQuery, reason: reason.optional() }) },
  decide: {
    params,
    body: z
      .object({
        ids: z.array(objectId('Message')).min(1).max(200).optional(),
        reason: reason.optional(),
        all: z.literal(true).optional(),
        decision: z.enum(['import', 'skip']),
      })
      .strict()
      .refine(
        (body) => [body.ids, body.reason, body.all].filter(Boolean).length === 1,
        'Say which messages: ids, a reason or all',
      ),
  },
  reviewFile: { params: idParams('Message').extend({ index: z.coerce.number().int().min(0).max(50) }) },
  chats: {
    query: z.object({ ...paginationQuery, brand: brand.optional(), q: z.string().trim().max(32).optional() }),
  },
  chat: { params: idParams('Chat'), query: z.object({ before: objectId('Message').optional() }) },
};

const router = Router();
router.use(authenticate, requirePermission(PERMISSIONS.WHATSAPP_HISTORY_IMPORT));
router.use((_req, res, next) => {
  res.set('Cache-Control', 'no-store');
  next();
});

router.get('/imports', validate(schemas.list), async (req, res) => {
  sendSuccess(res, { data: await history.listImports(req.query) });
});
router.post('/imports', validate(schemas.create), async (req, res) => {
  sendSuccess(res, { statusCode: 201, data: await history.createImport(req.user, req.body, info(req)) });
});
router.get('/imports/:id', validate(schemas.one), async (req, res) => {
  sendSuccess(res, { data: await history.getImport(req.params.id) });
});
// A part of the file as raw bytes.
router.put(
  '/imports/:id/parts/:part',
  validate(schemas.part),
  express.raw({ type: 'application/octet-stream', limit: history.PART_BYTES }),
  async (req, res) => {
    sendSuccess(res, { data: await history.addPart(req.params.id, req.params.part, req.body) });
  },
);
router.post('/imports/:id/check', validate(schemas.check), async (req, res) => {
  sendSuccess(res, { data: await history.checkImport(req.params.id, req.body) });
});
router.post('/imports/:id/start', validate(schemas.start), async (req, res) => {
  sendSuccess(res, { data: await history.startImport(req.user, req.params.id, req.body, info(req)) });
});
router.post('/imports/:id/stop', validate(schemas.one), async (req, res) => {
  sendSuccess(res, { data: await history.stopImport(req.user, req.params.id, info(req)) });
});
router.post('/imports/:id/cancel', validate(schemas.one), async (req, res) => {
  sendSuccess(res, { data: await history.cancelImport(req.user, req.params.id, info(req)) });
});
router.post('/imports/:id/rollback', validate(schemas.one), async (req, res) => {
  sendSuccess(res, { data: await history.rollBackImport(req.user, req.params.id, info(req)) });
});
router.get('/imports/:id/report.csv', validate(schemas.one), async (req, res) => {
  const { fileName, csv } = await history.importReport(req.params.id);
  res.set({
    'Content-Type': 'text/csv; charset=utf-8',
    'Content-Disposition': `attachment; filename="${fileName}"`,
  });
  res.send(csv);
});
router.get('/imports/:id/review', validate(schemas.review), async (req, res) => {
  sendSuccess(res, { data: await history.listReview(req.params.id, req.query) });
});
router.post('/imports/:id/review', validate(schemas.decide), async (req, res) => {
  sendSuccess(res, { data: await history.decideReview(req.user, req.params.id, req.body, info(req)) });
});
router.get('/review/:id/files/:index', validate(schemas.reviewFile), async (req, res) => {
  sendSuccess(res, { data: { file: await reviewFile(req.params.id, req.params.index) } });
});
router.get('/chats', validate(schemas.chats), async (req, res) => {
  sendSuccess(res, { data: await history.listChats(req.user, req.query) });
});
router.get('/chats/:id', validate(schemas.chat), async (req, res) => {
  sendSuccess(res, { data: await history.getChat(req.user, req.params.id, req.query, info(req)) });
});

export default router;
