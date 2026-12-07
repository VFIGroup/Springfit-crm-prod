import express, { Router } from 'express';
import * as metaController from './meta.controller.js';

// Meta batches notifications; a batch stays far below this.
const WEBHOOK_BODY_LIMIT = '1mb';

const router = Router();

router.get('/', metaController.verifyWebhook);
// Raw bytes, not parsed JSON: the signature is checked against the exact body Meta sent.
router.post('/', express.raw({ type: () => true, limit: WEBHOOK_BODY_LIMIT }), metaController.receiveWebhook);

export default router;
