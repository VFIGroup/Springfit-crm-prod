import { z } from 'zod';
import { idParams, paginationQuery } from '#utils/validation.js';

export const listNotificationsSchema = {
  query: z.object({
    ...paginationQuery,
    unread: z
      .enum(['true', 'false'])
      .optional()
      .transform((value) => value === 'true'),
  }),
};

export const notificationIdSchema = { params: idParams('Notification id') };
