import { z } from 'zod';

const timeSchema = z.string().regex(/^\d{2}:\d{2}$/);
const dateSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

export const overtimeSettingsSchema = z.object({
  standard_monthly_hours: z.number().positive().max(744),
  weekday_multiplier: z.number().positive().max(10),
  weekend_multiplier: z.number().positive().max(10),
  night_multiplier: z.number().positive().max(10),
  currency: z.string().trim().min(1).max(10),
});

export const overtimeListSchema = z.object({
  project_id: z.string().uuid().optional(),
  team_id: z.string().uuid().optional(),
  user_id: z.string().uuid().optional(),
  status: z.enum(['ASSIGNED', 'ACCEPTED', 'DECLINED', 'COMPLETED', 'CANCELLED']).optional(),
  from: dateSchema.optional(),
  to: dateSchema.optional(),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});

export const createOvertimeAssignmentSchema = z.object({
  project_id: z.string().uuid().nullable().optional(),
  team_id: z.string().uuid().nullable().optional(),
  user_ids: z.array(z.string().uuid()).max(100).optional(),
  work_date: dateSchema,
  start_time: timeSchema.optional(),
  end_time: timeSchema.optional(),
  planned_hours: z.number().positive().max(16),
  overtime_type: z.enum(['WEEKDAY', 'NIGHT', 'WEEKEND_HOLIDAY']).default('WEEKDAY'),
  reason: z.string().trim().min(3).max(2000),
}).refine(
  (value) => Boolean(value.team_id) || Boolean(value.user_ids?.length),
  { message: 'Selecciona un equipo o al menos un usuario.' }
).refine(
  (value) => !value.team_id || Boolean(value.project_id),
  { message: 'El equipo requiere un proyecto.' }
).refine(
  (value) => !value.start_time || !value.end_time || value.end_time > value.start_time,
  { message: 'La hora final debe ser posterior a la inicial.' }
);

export const overtimeResponseSchema = z.object({
  status: z.enum(['ACCEPTED', 'DECLINED', 'COMPLETED']),
  employee_response_note: z.string().trim().max(2000).optional(),
});

export const overtimeCalculateSchema = z.object({
  input_mode: z.enum(['MONTHLY_SALARY', 'HOURLY_RATE']),
  amount: z.number().positive().max(100000000),
  standard_monthly_hours: z.number().positive().max(744).optional(),
  weekday_hours: z.number().min(0).max(744).default(0),
  night_hours: z.number().min(0).max(744).default(0),
  weekend_holiday_hours: z.number().min(0).max(744).default(0),
});

export const supervisorInboxSchema = z.object({
  status: z.enum(['PENDING', 'ALL']).default('PENDING'),
  type: z.enum(['ALL', 'ADHOC', 'REQUESTS', 'OVERTIME']).default('ALL'),
  project_id: z.string().uuid().optional(),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});
