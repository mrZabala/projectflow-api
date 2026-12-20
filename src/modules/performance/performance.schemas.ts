import { z } from 'zod';

const dateSchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'La fecha debe tener formato YYYY-MM-DD.')
  .refine((value) => {
    const date = new Date(`${value}T00:00:00.000Z`);
    return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
  }, 'La fecha no es válida.')
  .optional();

const periodShape = {
  sprint_id: z.string().uuid().optional(),
  from: dateSchema,
  to: dateSchema,
};

function validatePeriod<T extends z.ZodRawShape>(schema: z.ZodObject<T>) {
  return schema.superRefine((value, context) => {
    const period = value as { from?: string; to?: string };
    if (period.from && period.to && period.from > period.to) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['from'],
        message: 'La fecha inicial debe ser anterior o igual a la fecha final.',
      });
    }
  });
}

export const performanceUsersQuerySchema = validatePeriod(z.object({
  ...periodShape,
  team_id: z.string().uuid().optional(),
  role: z.string().trim().min(1).max(80).optional(),
  search: z.string().trim().max(120).optional(),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
}));

export const performanceDetailQuerySchema = validatePeriod(z.object({
  ...periodShape,
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
}));

export type PerformanceUsersQuery = z.infer<typeof performanceUsersQuerySchema>;
export type PerformanceDetailQuery = z.infer<typeof performanceDetailQuerySchema>;
