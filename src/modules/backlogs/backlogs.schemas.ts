import { z } from 'zod';
import { BacklogStatus } from '../../constants/enums';

export const createBacklogSchema = z.object({
  name: z.string().trim().min(2, 'El nombre del backlog es obligatorio.').max(150),
  description: z.string().trim().max(500).optional().default(''),
});

export const updateBacklogStatusSchema = z.object({
  status: z.nativeEnum(BacklogStatus),
});

export const assignBacklogToSprintSchema = z.object({
  sprint_id: z.string().uuid('ID de sprint inválido.'),
  item_ids: z.array(z.string().uuid()).optional(),
});
