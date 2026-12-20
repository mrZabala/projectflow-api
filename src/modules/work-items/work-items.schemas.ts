import { z } from 'zod';
import { WorkItemLinkType, WorkItemState, WorkItemType } from '../../constants/enums';

export const listWorkItemsQuerySchema = z.object({
  page: z.coerce.number().int().min(1).optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
  sprint_id: z.string().trim().refine(
    (value) => ['all', 'none', 'backlog'].includes(value) || z.string().uuid().safeParse(value).success,
    'Sprint inválido.'
  ).optional(),
  backlog_id: z.string().trim().optional(),
  area_path_id: z.string().uuid().optional(),
  type: z.nativeEnum(WorkItemType).optional(),
  state: z.nativeEnum(WorkItemState).optional(),
  assigned_to: z.string().trim().optional(),
  is_blocked: z.enum(['true', 'false']).transform((value) => value === 'true').optional(),
  search: z.string().trim().optional().default(''),
});

export const createWorkItemSchema = z.object({
  type: z.nativeEnum(WorkItemType),
  title: z.string().trim().min(1, 'El título es obligatorio.').max(255),
  description: z.string().trim().max(5000).optional().nullable(),
  state: z.nativeEnum(WorkItemState).default(WorkItemState.NEW),
  reason: z.string().trim().max(60).optional().nullable(),
  priority: z.coerce.number().int().min(1).max(4).default(2),
  parent_id: z.string().uuid().optional().nullable(),
  area_path_id: z.string().uuid().optional().nullable(),
  sprint_id: z.string().uuid().optional().nullable(),
  backlog_id: z.string().uuid().optional().nullable(),
  assigned_to: z.string().uuid().optional().nullable(),
  story_points: z.coerce.number().min(0).max(999.99).optional().nullable(),
  effort: z.coerce.number().min(0).max(9999.99).optional().nullable(),
  estimated_hours: z.coerce.number().min(0).max(9999.99).optional().nullable(),
  remaining_hours: z.coerce.number().min(0).max(9999.99).optional().nullable(),
  tags: z.array(z.string().trim().min(1).max(60)).optional().default([]),
});

export const updateWorkItemSchema = createWorkItemSchema.partial().extend({
  force: z.boolean().optional().default(false),
});

export const updateWorkItemStateSchema = z.object({
  state: z.nativeEnum(WorkItemState),
  reason: z.string().trim().max(60).optional(),
  force: z.boolean().optional().default(false),
});

export const createCommentSchema = z.object({
  content: z.string().trim().min(1, 'El comentario no puede estar vacío.').max(3000),
});

export const createLinkSchema = z.object({
  target_item_id: z.string().uuid('ID de tarea destino inválido.'),
  link_type: z.nativeEnum(WorkItemLinkType).default(WorkItemLinkType.RELATED),
});

export const assignWorkItemSchema = z.object({
  assigned_to: z.string().uuid('ID de usuario inválido.').nullable(),
});

export const waitingClientSchema = z.object({
  is_waiting_client: z.boolean(),
  reason: z.string().trim().max(1000).optional(),
});

export const reorderBacklogSchema = z.object({
  items: z
    .array(
      z.object({
        id: z.string().uuid(),
        backlog_order: z.coerce.number().int().min(0),
        sprint_id: z.string().uuid().nullable().optional(),
      })
    )
    .min(1),
});

export const bulkCreateWorkItemsSchema = z.object({
  backlog_id: z.string().uuid().nullable().optional(),
  sprint_id: z.string().uuid().nullable().optional(),
  area_path_id: z.string().uuid().nullable().optional(),
  default_type: z.nativeEnum(WorkItemType).default(WorkItemType.TASK),
  default_priority: z.coerce.number().int().min(1).max(4).default(2),
  items: z.array(z.object({
    title: z.string().trim().min(1).max(255),
    type: z.nativeEnum(WorkItemType).optional(),
    priority: z.coerce.number().int().min(1).max(4).optional(),
    story_points: z.coerce.number().min(0).max(999.99).nullable().optional(),
    estimated_hours: z.coerce.number().min(0).max(9999.99).nullable().optional(),
    assigned_to: z.string().uuid().nullable().optional(),
    description: z.string().trim().max(5000).optional(),
  })).min(1).max(200),
});

export const moveBacklogToSprintSchema = z.object({
  item_ids: z.array(z.string().uuid()).min(1).max(200).refine(
    (ids) => new Set(ids).size === ids.length,
    'No repitas los IDs de las tareas.'
  ),
  sprint_id: z.string().uuid().optional(),
  new_sprint: z.object({
    name: z.string().trim().min(2).max(100),
    goal: z.string().trim().max(500).optional(),
    start_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    end_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  }).optional(),
  participant_ids: z.array(z.string().uuid()).max(200).default([]),
  assignment_strategy: z.enum(['KEEP', 'UNASSIGNED', 'ROUND_ROBIN']).default('KEEP'),
}).refine((value) => Boolean(value.sprint_id) !== Boolean(value.new_sprint), {
  message: 'Selecciona un Sprint existente o define uno nuevo.',
});
