import { z } from 'zod';
import { AutoAssignMode, CapacityType, WorkItemType } from '../../constants/enums';

export const updateCompanyAutoAssignSchema = z.object({
  mode: z.nativeEnum(AutoAssignMode),
  capacity_type: z.nativeEnum(CapacityType),
  max_active_tasks: z.coerce.number().int().min(1).max(50).default(2),
  daily_work_hours: z.coerce.number().min(0.5).max(24).default(8),
  allowed_types: z
    .array(z.nativeEnum(WorkItemType))
    .min(1, 'Debes seleccionar al menos un tipo de tarea.')
    .default([
      WorkItemType.TASK,
      WorkItemType.BUG,
      WorkItemType.ISSUE,
      WorkItemType.USER_STORY,
    ]),
  only_active_sprints: z.boolean().default(true),
});

export const updateUserCapacitySchema = z.object({
  mode: z.nativeEnum(AutoAssignMode).nullable().optional(),
  capacity_type: z.nativeEnum(CapacityType).nullable().optional(),
  max_active_tasks: z.coerce.number().int().min(1).max(50).nullable().optional(),
  daily_work_hours: z.coerce.number().min(0.5).max(24).nullable().optional(),
});

export const respondSuggestionSchema = z.object({
  action: z.enum(['ACCEPT', 'REJECT']),
});
