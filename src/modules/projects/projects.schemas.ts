import { z } from 'zod';

export const listMembersQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(10),
  search: z.string().trim().optional().default(''),
  role_id: z.string().uuid().optional(),
});

export const addProjectMemberSchema = z.object({
  user_id: z.string().uuid('ID de usuario inválido'),
  role_id: z.string().uuid('ID de rol inválido'),
});

export const updateProjectMemberSchema = z.object({
  role_id: z.string().uuid('ID de rol inválido'),
});
