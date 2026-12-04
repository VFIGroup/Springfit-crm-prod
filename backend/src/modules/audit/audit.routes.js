import { Router } from 'express';
import { PERMISSIONS } from '#constants/permissions.js';
import { authenticate } from '#middlewares/authenticate.js';
import { requirePermission } from '#middlewares/authorize.js';
import { validate } from '#middlewares/validate.js';
import * as auditController from './audit.controller.js';
import { listAuditLogsSchema } from './audit.validation.js';

const router = Router();

router.use(authenticate, requirePermission(PERMISSIONS.AUDIT_VIEW));

router.get('/', validate(listAuditLogsSchema), auditController.listAuditLogs);

export default router;
