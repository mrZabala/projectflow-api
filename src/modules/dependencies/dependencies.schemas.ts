import { z } from 'zod';

export const createDependencySchema = z.object({
  blocker_item_id: z.string().uuid('ID de la tarea predecesora inválido.'),
  blocked_item_id: z.string().uuid('ID de la tarea bloqueada inválido.'),
});

export const listDependenciesQuerySchema = z.object({
  status: z.enum(['BLOCKED', 'UNBLOCKED']).optional(),
  sprint_id: z.string().trim().optional(),
  assigned_to: z.string().trim().optional(),
  search: z.string().trim().optional().default(''),
});

export const nudgeBlockerSchema = z.object({
  blocker_item_id: z.string().uuid(),
  message: z.string().trim().max(300).optional(),
});
