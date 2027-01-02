/**
 * Mounts every module's router. Add new modules (leads, reports…) here.
 */
import { Router } from 'express';
import auditRoutes from '#modules/audit/audit.routes.js';
import activityRoutes from '#modules/audit/activity.routes.js';
import authRoutes from '#modules/auth/auth.routes.js';
import backupRoutes from '#modules/backup/backup.routes.js';
import chatRoutes from '#modules/chat/chat.routes.js';
import { customerRouter, productRouter, warrantyRouter } from '#modules/customer/customer.routes.js';
import shopifyAdminRoutes from '#modules/integration/shopify/shopify-admin.routes.js';
import aiCallRoutes from '#modules/ai-call/ai-call.routes.js';
import distributionRoutes from '#modules/distribution/distribution.routes.js';
import integrationRoutes from '#modules/integration/integration.routes.js';
import ivrRoutes from '#modules/ivr/ivr.routes.js';
import transferRoutes from '#modules/lead/lead-transfer.routes.js';
import leadRoutes from '#modules/lead/lead.routes.js';
import notificationRoutes from '#modules/notification/notification.routes.js';
import orbiRoutes from '#modules/orbi/orbi.routes.js';
import helpRoutes from '#modules/help/help.routes.js';
import orgRoutes from '#modules/org/org.routes.js';
import roleRoutes from '#modules/role/role.routes.js';
import { customerEmailsRouter, serviceRouter } from '#modules/service/service.routes.js';
import { ticketRouter } from '#modules/service/ticket.routes.js';
import userRoutes from '#modules/user/user.routes.js';
import { beatPlanRouter, dealerRouter, visitRouter } from '#modules/visit/visit.routes.js';
import audienceRoutes from '#modules/audience/audience.routes.js';
import whatsappRoutes from '#modules/whatsapp/whatsapp.routes.js';
import campaignRoutes from '#modules/whatsapp/campaign/campaign.routes.js';
import automationRoutes from '#modules/whatsapp/automation/automation.routes.js';
import { sendDiskFile } from '#services/file-storage.js';

const router = Router();

router.use('/auth', authRoutes);
router.use('/users', userRoutes);
router.use('/roles', roleRoutes);
router.use('/org', orgRoutes);
router.use('/audit-logs', auditRoutes);
router.use('/activity', activityRoutes);
router.use('/leads', leadRoutes);
router.use('/integrations', integrationRoutes);
router.use('/backups', backupRoutes);
router.use('/notifications', notificationRoutes);
router.use('/transfers', transferRoutes);
router.use('/distribution', distributionRoutes);
router.use('/ivr', ivrRoutes);
router.use('/ai-calls', aiCallRoutes);
// WhatsApp → Audience & Segments (before /whatsapp, whose router requires lead access for everything).
router.use('/whatsapp/audience', audienceRoutes);
// WhatsApp → Campaigns (before /whatsapp, whose routes all need lead.view).
router.use('/whatsapp/campaigns', campaignRoutes);
// WhatsApp → Automations (before /whatsapp, for the same reason).
router.use('/whatsapp/automations', automationRoutes);
router.use('/whatsapp', whatsappRoutes);
router.use('/chat', chatRoutes);
router.use('/orbi', orbiRoutes);
router.use('/help', helpRoutes);
router.use('/visits', visitRouter);
router.use('/dealers', dealerRouter);
router.use('/beat-plans', beatPlanRouter);
router.use('/service', serviceRouter);
router.use('/customers', customerRouter);
router.use('/products', productRouter);
router.use('/shopify', shopifyAdminRoutes);
router.use('/warranties', warrantyRouter);
router.use('/tickets', ticketRouter);
router.use('/customer-emails', customerEmailsRouter);
// Short-lived signed links to uploaded files (disk storage only; S3 links go straight to S3).
router.get('/files', sendDiskFile);

export default router;
