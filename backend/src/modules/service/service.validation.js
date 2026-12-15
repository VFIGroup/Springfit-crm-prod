import { z } from 'zod';
import { SERVICE_FILE_KINDS } from '#constants/service.js';
import { idParams } from '#utils/validation.js';

export const fileIdSchema = { params: idParams('File id') };

export const uploadFileSchema = {
  query: z.object({
    kind: z.enum(SERVICE_FILE_KINDS).default('photo'),
    name: z.string().trim().max(200).optional(),
  }),
};

export const shopSearchSchema = { query: z.object({ q: z.string().trim().max(80).default('') }) };
