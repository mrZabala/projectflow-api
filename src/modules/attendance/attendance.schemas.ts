import { z } from 'zod';

const dateSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

export const attendanceSettingsSchema = z.object({
  daily_work_hours: z.coerce.number().gt(0).max(24),
  allowed_break_minutes: z.coerce.number().int().min(0).max(600),
  allow_multiple_breaks: z.boolean(),
  require_work_mode: z.boolean(),
});

export const clockInSchema = z.object({
  work_mode: z.enum(['REMOTE', 'ON_SITE']).optional(),
});

export const attendanceEventSchema = z.object({
  event_type: z.enum(['BREAK_START', 'BREAK_END', 'RESTROOM_START', 'RESTROOM_END']),
  note: z.string().trim().max(500).optional(),
});

export const attendanceHistorySchema = z.object({
  user_id: z.string().uuid().optional(),
  from: dateSchema.optional(),
  to: dateSchema.optional(),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});
