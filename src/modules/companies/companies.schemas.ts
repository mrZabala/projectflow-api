import { z } from 'zod';
import { ProcessTemplate, ProjectStatus, ProjectVisibility } from '../../constants/enums';

const domainRegex = /^(?!-)[a-zA-Z0-9-]{1,63}(?<!-)(\.[a-zA-Z0-9-]{1,63})+$/;
const slugRegex = /^[a-z0-9-]+$/;

export const createCompanySelfSchema = z.object({
  name: z.string().trim().min(2, 'El nombre debe tener al menos 2 caracteres').max(150),
  slug: z
    .string()
    .trim()
    .toLowerCase()
    .min(2, 'El slug debe tener al menos 2 caracteres')
    .max(100)
    .regex(slugRegex, 'Solo minúsculas, números y guiones'),
  email_domain: z
    .string()
    .trim()
    .toLowerCase()
    .regex(domainRegex, 'Dominio de correo inválido (ej: empresa.com)'),
  description: z.string().trim().max(500).optional().default(''),
});

export const updateCompanySchema = z.object({
  name: z.string().trim().min(2, 'El nombre debe tener al menos 2 caracteres').max(150).optional(),
  description: z.string().trim().max(500).optional().nullable(),
  email_domain: z
    .string()
    .trim()
    .toLowerCase()
    .regex(domainRegex, 'Dominio de correo inválido (ej: empresa.com)')
    .optional(),
});

export const listProjectsQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(9),
  search: z.string().trim().optional().default(''),
  visibility: z.nativeEnum(ProjectVisibility).optional(),
  process_template: z.nativeEnum(ProcessTemplate).optional(),
  status: z.nativeEnum(ProjectStatus).optional(),
});

export const createProjectSchema = z.object({
  name: z.string().trim().min(2, 'El nombre debe tener al menos 2 caracteres').max(150),
  slug: z
    .string()
    .trim()
    .toLowerCase()
    .min(2, 'El slug debe tener al menos 2 caracteres')
    .max(100)
    .regex(slugRegex, 'Solo minúsculas, números y guiones'),
  description: z.string().trim().max(500).optional().default(''),
  process_template: z.nativeEnum(ProcessTemplate).default(ProcessTemplate.SCRUM),
  visibility: z.nativeEnum(ProjectVisibility).default(ProjectVisibility.PRIVATE),
  methodology: z.enum(['SCRUM', 'KANBAN', 'SIMPLE', 'HYBRID']).default('SCRUM'),
  members: z
    .array(
      z.object({
        user_id: z.string().uuid('ID de usuario inválido'),
        role_id: z.string().uuid('El rol es obligatorio para cada miembro'),
      })
    )
    .optional()
    .default([]),
});

export const updateProjectSchema = z.object({
  name: z.string().trim().min(2).max(150).optional(),
  description: z.string().trim().max(500).optional().nullable(),
  visibility: z.nativeEnum(ProjectVisibility).optional(),
  status: z.nativeEnum(ProjectStatus).optional(),
  methodology: z.enum(['SCRUM', 'KANBAN', 'SIMPLE', 'HYBRID']).optional(),
});
