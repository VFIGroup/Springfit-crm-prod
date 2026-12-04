import { z } from 'zod';
import { objectId, paginationQuery } from '#utils/validation.js';
import { AUDIT_ACTIONS } from './audit-log.model.js';

export const listAuditLogsSchema = {
  query: z.object({
    ...paginationQuery,
    action: z.enum(Object.values(AUDIT_ACTIONS)).optional(),
    actorId: objectId('Actor').optional(),
    targetId: objectId('Target').optional(),
    from: z.coerce.date().optional(),
    to: z.coerce.date().optional(),
  }),
};
