import { z } from 'zod';
import { PermissionState } from '../../constants/enums';

export const addProjectAdminSchema = z.object({
  user_id: z.string().uuid('ID de usuario inválido'),
});

export const createTeamSchema = z.object({
  name: z.string().trim().min(2, 'El nombre del equipo debe tener al menos 2 caracteres').max(150),
  description: z.string().trim().max(500).optional().default(''),
  member_ids: z.array(z.string().uuid()).optional().default([]),
  admin_ids: z.array(z.string().uuid()).optional().default([]),
  add_admins_as_members: z.boolean().optional().default(true),
  role_id: z.string().uuid('ID de grupo de permisos inválido').optional().nullable(),
  work_mode: z.enum(['SCRUM', 'KANBAN', 'SIMPLE', 'HYBRID']).optional().nullable(),
  consolidate_duplicates: z.boolean().optional().default(false),
});

export const updateTeamSchema = z.object({
  name: z.string().trim().min(2).max(150).optional(),
  description: z.string().trim().max(500).optional().nullable(),
  role_id: z.string().uuid().optional().nullable(),
  work_mode: z.enum(['SCRUM', 'KANBAN', 'SIMPLE', 'HYBRID']).optional().nullable(),
});

export const updateGroupPermissionsSchema = z.object({
  permissions: z.array(
    z.object({
      permission_id: z.string().uuid('ID de permiso inválido'),
      effect: z.nativeEnum(PermissionState),
    })
  ),
});
