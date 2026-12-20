import { z } from 'zod';

export const createAreaPathSchema = z.object({
  name: z
    .string()
    .trim()
    .min(1, 'El nombre del área es obligatorio.')
    .max(100)
    .refine((v) => !v.includes('/'), 'El nombre no puede contener "/".'),
  parent_id: z.string().uuid('ID de área padre inválido.').optional().nullable(),
});
