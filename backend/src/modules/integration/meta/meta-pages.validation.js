import { z } from 'zod';
import { LEAD_BRAND_KEYS } from '#constants/leads.js';
import { objectId, requiredString } from '#utils/validation.js';

const pageId = requiredString('Page id').regex(/^\d{1,32}$/, 'Page id must be numeric');

export const pageParamsSchema = { params: z.object({ pageId }) };

export const loginCallbackSchema = {
  body: z.object({
    code: requiredString('Code').min(1).max(2048),
    state: requiredString('State').min(16).max(256),
  }),
};

export const loginSessionSchema = { params: z.object({ id: objectId('Sign-in') }) };

export const connectPagesSchema = {
  body: z.object({
    sessionId: objectId('Sign-in'),
    pages: z
      .array(z.object({ pageId, brand: z.enum(LEAD_BRAND_KEYS, { error: 'Choose a brand' }) }))
      .min(1, 'Choose at least one page')
      .max(50)
      .refine(
        (pages) => new Set(pages.map((page) => page.pageId)).size === pages.length,
        'A page is listed twice',
      ),
  }),
};

export const importSchema = {
  ...pageParamsSchema,
  body: z.object({ since: z.coerce.date().optional() }),
};
