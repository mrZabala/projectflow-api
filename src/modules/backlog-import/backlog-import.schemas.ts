import { z } from 'zod';
import { WorkItemState, WorkItemType } from '../../constants/enums';

export const importItemSchema = z.object({
  temp_id: z.string().trim().max(80).optional().nullable(),
  parent_temp_id: z.string().trim().max(80).optional().nullable(),
  type: z.nativeEnum(WorkItemType, {
    errorMap: () => ({ message: 'Tipo inválido. Usa EPIC, USER_STORY, ISSUE, TASK o BUG.' }),
  }),
  title: z
    .string()
    .trim()
    .min(1, 'El título es obligatorio.')
    .max(255, 'El título no puede superar 255 caracteres.'),
  description: z.string().trim().max(5000).optional().nullable(),
  priority: z.coerce
    .number()
    .int('La prioridad debe ser un entero entre 1 y 4.')
    .min(1, 'La prioridad mínima es 1.')
    .max(4, 'La prioridad máxima es 4.')
    .default(2),
  state: z
    .nativeEnum(WorkItemState, {
      errorMap: () => ({ message: 'Estado inválido. Usa NEW, TO_DO, ACTIVE, RESOLVED o CLOSED.' }),
    })
    .default(WorkItemState.NEW),
  area_path: z.string().trim().max(255).optional().nullable(),
  backlog_name: z.string().trim().max(150).optional().nullable(),
  sprint_name: z.string().trim().max(100).optional().nullable(),
  assigned_to_email: z.string().trim().max(150).optional().nullable(),
  project_slug: z.string().trim().max(100).optional().nullable(),
  story_points: z.coerce
    .number()
    .min(0, 'Los story points no pueden ser negativos.')
    .max(999.99)
    .optional()
    .nullable(),
  estimated_hours: z.coerce
    .number()
    .min(0, 'Las horas estimadas no pueden ser negativas.')
    .max(9999.99)
    .optional()
    .nullable(),
  tags: z.array(z.string().trim().min(1).max(60)).optional().default([]),
});

export const confirmImportSchema = z.object({
  backlog_id: z.string().uuid().optional().nullable(),
  sprint_id: z.string().uuid().optional().nullable(),
  items: z
    .array(importItemSchema)
    .min(1, 'Debes enviar al menos un ítem para importar.')
    .max(1000, 'Máximo 1000 ítems por importación.'),
});

export type ImportItemInput = z.infer<typeof importItemSchema>;

export function normalizeType(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  const cleaned = raw.trim().toUpperCase().replace(/[\s-]+/g, '_');
  if (cleaned === 'EPICA' || cleaned === 'ÉPICA') return WorkItemType.EPIC;
  if (cleaned === 'US' || cleaned === 'STORY' || cleaned === 'HISTORIA' || cleaned === 'HISTORIA_DE_USUARIO') {
    return WorkItemType.USER_STORY;
  }
  if (cleaned === 'TAREA') return WorkItemType.TASK;
  if (cleaned === 'PROBLEMA' || cleaned === 'INCIDENCIA' || cleaned === 'ISSUE') return WorkItemType.ISSUE;
  if (cleaned === 'ERROR' || cleaned === 'DEFECT' || cleaned === 'DEFECTO') return WorkItemType.BUG;
  return cleaned;
}

export function normalizeState(raw: unknown): string {
  if (raw === undefined || raw === null || String(raw).trim() === '') return WorkItemState.NEW;
  const cleaned = String(raw).trim().toUpperCase().replace(/[\s-]+/g, '_');
  if (cleaned === 'NUEVO') return WorkItemState.NEW;
  if (cleaned === 'TO_DO' || cleaned === 'TODO' || cleaned === 'POR_HACER') return WorkItemState.TO_DO;
  if (cleaned === 'ACTIVO' || cleaned === 'IN_PROGRESS' || cleaned === 'DOING') return WorkItemState.ACTIVE;
  if (cleaned === 'RESUELTO' || cleaned === 'REVIEW') return WorkItemState.RESOLVED;
  if (cleaned === 'CERRADO' || cleaned === 'DONE') return WorkItemState.CLOSED;
  return cleaned;
}

export function normalizeTags(raw: unknown): string[] {
  if (Array.isArray(raw)) {
    return raw.map((t) => String(t).trim()).filter(Boolean);
  }
  if (typeof raw === 'string' && raw.trim()) {
    return raw
      .split(/[,;|]/)
      .map((t) => t.trim())
      .filter(Boolean);
  }
  return [];
}

export function normalizeOptionalNumber(raw: unknown): number | null {
  if (raw === undefined || raw === null || String(raw).trim() === '') return null;
  const num = Number(raw);
  return Number.isNaN(num) ? (raw as number) : num;
}

export function flattenJsonItems(
  rawItems: any[],
  parentTempId?: string
): Record<string, unknown>[] {
  const out: Record<string, unknown>[] = [];
  for (const item of rawItems) {
    if (!item || typeof item !== 'object') {
      out.push({ title: '', type: '' });
      continue;
    }
    const { children, ...rest } = item;
    const tempId = rest.temp_id ? String(rest.temp_id).trim() : undefined;
    out.push({
      ...rest,
      parent_temp_id: rest.parent_temp_id ?? parentTempId ?? null,
    });
    if (Array.isArray(children) && children.length > 0) {
      out.push(...flattenJsonItems(children, tempId));
    }
  }
  return out;
}
