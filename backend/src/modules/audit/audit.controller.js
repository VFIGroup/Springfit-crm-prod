import { sendSuccess } from '#utils/api-response.js';
import * as auditService from './audit.service.js';

export async function listAuditLogs(req, res) {
  const result = await auditService.listAuditLogs(req.query);
  sendSuccess(res, { data: result });
}
