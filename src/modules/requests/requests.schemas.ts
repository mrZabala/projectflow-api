import { z } from 'zod';

const dateSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

export const createEmployeeRequestSchema = z.object({
  request_type: z.enum(['EXCUSE', 'CLAIM', 'SCHEDULE_ADJUSTMENT', 'OTHER']),
  subject: z.string().trim().min(3).max(200),
  description: z.string().trim().min(3).max(10000),
  incident_date: dateSchema.optional().nullable(),
});

export const listEmployeeRequestsSchema = z.object({
  status: z.enum(['PENDING', 'IN_REVIEW', 'APPROVED', 'REJECTED']).optional(),
  type: z.enum(['EXCUSE', 'CLAIM', 'SCHEDULE_ADJUSTMENT', 'OTHER']).optional(),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});

export const reviewEmployeeRequestSchema = z.object({
  status: z.enum(['IN_REVIEW', 'APPROVED', 'REJECTED']),
  resolution_note: z.string().trim().max(5000).optional().default(''),
});
