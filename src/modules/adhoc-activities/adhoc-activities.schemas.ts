import { z } from 'zod';

export const adhocCategorySchema = z.enum([
  'DATA_LOAD',
  'DB_MAINTENANCE',
  'URGENT_SUPPORT',
  'DEPLOYMENT',
  'CLIENT_REQUEST',
  'OTHER',
]);

export const adhocListSchema = z.object({
  project_id: z.string().uuid().optional(),
  user_id: z.string().uuid().optional(),
  status: z.enum(['PENDING_REVIEW', 'ACKNOWLEDGED', 'CONVERTED_TO_TASK', 'REJECTED']).optional(),
  category: adhocCategorySchema.optional(),
  from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});

export const createAdhocActivitySchema = z.object({
  project_id: z.string().uuid().nullable().optional(),
  title: z.string().trim().min(2).max(200),
  description: z.string().trim().min(3).max(10000),
  category: adhocCategorySchema,
  work_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  hours_spent: z.coerce.number().positive().max(24),
  evidence_url: z.string().trim().url().max(490)
    .refine((value) => value.startsWith('https://'), 'El enlace de evidencia debe usar HTTPS.')
    .optional(),
});

export const reviewAdhocActivitySchema = z.object({
  status: z.enum(['ACKNOWLEDGED', 'REJECTED']),
  review_note: z.string().trim().max(2000).optional(),
});

export const convertAdhocActivitySchema = z.object({
  project_id: z.string().uuid().optional(),
});
