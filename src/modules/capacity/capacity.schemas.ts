import { z } from 'zod';

export const createWorklogSchema = z.object({
  hours_logged: z.coerce.number().gt(0).max(24),
  note: z.string().trim().max(2000).optional(),
  work_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine((value) => {
    const date = new Date(`${value}T00:00:00.000Z`);
    return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
  }).optional(),
});

export const bulkAssignSchema = z.object({
  item_ids: z.array(z.string().uuid()).min(1).max(200).refine(
    (ids) => new Set(ids).size === ids.length,
    'No repitas los IDs de las tareas.'
  ),
  assigned_to: z.string().uuid().nullable(),
});
