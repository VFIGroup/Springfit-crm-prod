/**
 * Webhooks from lead sources and online stores (Shopify), mounted at /api/v1/webhooks.
 *
 * They are called by Meta's and Google's servers, not by signed-in users, so each source
 * checks its own signature or key instead of a login. app.js mounts them before the JSON
 * body parser (signatures need the raw body) and outside the per-IP API rate limit (every
 * delivery comes from the same few Meta addresses).
 */
import { Router } from 'express';
import bolnaRoutes from './bolna/bolna.routes.js';
import googleWebhookRoutes from './google/google.routes.js';
import metaWebhookRoutes from './meta/meta.routes.js';
import myOperatorRoutes from './myoperator/myoperator.routes.js';
import shopifyRoutes from './shopify/shopify.routes.js';
import storefrontRoutes from './storefront/storefront.routes.js';
import websiteRoutes from './website/website.routes.js';
import whatsappRoutes from './whatsapp/whatsapp.routes.js';

const router = Router();

router.use('/meta', metaWebhookRoutes);
router.use('/google', googleWebhookRoutes);
router.use('/website', websiteRoutes);
router.use('/myoperator', myOperatorRoutes);
router.use('/bolna', bolnaRoutes);
router.use('/shopify', shopifyRoutes);
router.use('/storefront', storefrontRoutes);
router.use('/whatsapp', whatsappRoutes);

export default router;
