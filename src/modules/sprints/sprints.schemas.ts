import { z } from 'zod';
import { SprintStatus } from '../../constants/enums';

const dateStr = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Usa el formato YYYY-MM-DD');

export const createSprintSchema = z.object({
  name: z.string().trim().min(2, 'El nombre del sprint es obligatorio.').max(100),
  goal: z.string().trim().max(500).optional().default(''),
  start_date: dateStr,
  end_date: dateStr,
});

export const updateSprintSchema = z.object({
  name: z.string().trim().min(2).max(100).optional(),
  goal: z.string().trim().max(500).optional().nullable(),
  start_date: dateStr.optional(),
  end_date: dateStr.optional(),
  status: z.nativeEnum(SprintStatus).optional(),
  capacity_points: z.coerce.number().min(0).max(9999.99).nullable().optional(),
  capacity_hours: z.coerce.number().min(0).max(9999.99).nullable().optional(),
  wip_limits: z.record(z.string(), z.coerce.number().int().min(0).max(10000)).optional(),
  auto_rollover_incomplete: z.boolean().optional(),
});

export const addSprintItemsSchema = z.union([
  z.object({
    item_ids: z.array(z.string().uuid()).min(1).max(200).refine(
      (ids) => new Set(ids).size === ids.length,
      'No repitas los IDs de las tareas.'
    ),
  }),
  z.object({
    create_item: z.object({
      type: z.enum(['EPIC', 'USER_STORY', 'ISSUE', 'TASK', 'BUG']),
      title: z.string().trim().min(1).max(255),
      description: z.string().trim().max(5000).optional(),
      priority: z.coerce.number().int().min(1).max(4).optional(),
      story_points: z.coerce.number().min(0).max(999.99).nullable().optional(),
      estimated_hours: z.coerce.number().min(0).max(9999.99).nullable().optional(),
      assigned_to: z.string().uuid().nullable().optional(),
    }),
  }),
]);

export const completeSprintSchema = z.object({
  incomplete_action: z.enum(['MOVE_TO_BACKLOG', 'MOVE_TO_NEXT_SPRINT']),
  target_sprint_id: z.string().uuid().optional(),
}).refine(
  (value) => value.incomplete_action !== 'MOVE_TO_NEXT_SPRINT' || !!value.target_sprint_id,
  { message: 'Selecciona el Sprint destino para mover las tareas incompletas.' }
);

export const updateSprintParticipantsSchema = z.object({
  user_ids: z.array(z.string().uuid()).max(200),
});
