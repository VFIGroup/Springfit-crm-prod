import { z } from 'zod';
import { objectId } from '#utils/validation.js';
import { ACTIVITY_ACTION_KEYS, ACTIVITY_CATEGORY_KEYS } from './activity.catalog.js';

const filters = {
  userId: objectId('Person').optional(),
  category: z.enum(ACTIVITY_CATEGORY_KEYS).optional(),
  action: z.enum(ACTIVITY_ACTION_KEYS).optional(),
  ip: z.string().trim().max(64).optional(),
  from: z.coerce.date().optional(),
  to: z.coerce.date().optional(),
};

const emptyToUndefined = (value) => (value === '' ? undefined : value);
const cleaned = (shape) =>
  z.preprocess(
    (input) =>
      input && typeof input === 'object'
        ? Object.fromEntries(Object.entries(input).map(([key, value]) => [key, emptyToUndefined(value)]))
        : input,
    z.object(shape),
  );

export const listActivitySchema = {
  query: cleaned({
    ...filters,
    limit: z.coerce.number().int().min(1).max(100).default(50),
    cursor: z
      .string()
      .regex(/^\d{1,15}_[a-f0-9]{24}$/, 'Invalid cursor')
      .optional(),
  }),
};

export const summarySchema = {
  query: cleaned({ userId: filters.userId, from: filters.from, to: filters.to }),
};

export const exportActivitySchema = { body: cleaned(filters) };

export const userParamSchema = { params: z.object({ userId: objectId('User') }) };
export const sessionParamSchema = { params: z.object({ sessionId: objectId('Session') }) };
