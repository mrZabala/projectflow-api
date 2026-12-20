import { z } from 'zod';
import { AccessLevel, UserStatus } from '../../constants/enums';

export const listEmployeesQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(10),
  search: z.string().trim().optional().default(''),
  access_level: z.nativeEnum(AccessLevel).optional(),
  status: z.nativeEnum(UserStatus).optional(),
});

export const createEmployeeSchema = z.object({
  full_name: z.string().trim().min(2, 'El nombre debe tener al menos 2 caracteres').max(150),
  email: z.string().trim().min(2, 'El correo o usuario es requerido').max(150),
  password: z.string().min(8, 'La contraseña debe tener al menos 8 caracteres'),
  access_level: z.nativeEnum(AccessLevel).default(AccessLevel.BASIC),
  project_ids: z
    .array(
      z.object({
        project_id: z.string().uuid('ID de proyecto inválido'),
        role_id: z.string().uuid('ID de rol inválido'),
      })
    )
    .optional()
    .default([]),
});

export const updateEmployeeSchema = z.object({
  full_name: z.string().trim().min(2).max(150).optional(),
  email: z.string().trim().email().max(150).optional(),
  access_level: z.nativeEnum(AccessLevel).optional(),
  status: z.enum([UserStatus.ACTIVE, UserStatus.DISABLED]).optional(),
  phone: z.string().trim().max(50).nullable().optional(),
  job_title: z.string().trim().max(150).nullable().optional(),
  reset_password: z.boolean().optional(),
  project_ids: z
    .array(z.object({
      project_id: z.string().uuid(),
      role_id: z.string().uuid(),
    }))
    .optional(),
});
