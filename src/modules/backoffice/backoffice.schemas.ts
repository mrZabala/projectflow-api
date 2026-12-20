import { z } from 'zod';
import { UserStatus } from '../../constants/enums';

export const createOwnerSchema = z.object({
  // Datos del Dueño
  full_name: z.string().trim().min(2, 'El nombre debe tener al menos 2 caracteres'),
  email: z.string().trim().email('Correo inválido'),
  password: z.string().min(8, 'La contraseña debe tener al menos 8 caracteres'),
  max_companies: z.coerce.number().int().min(1).default(1),
  max_projects_per_company: z.coerce.number().int().min(1).default(3),
  max_employees: z.coerce.number().int().min(1).default(10),
  // Datos de la Primera Empresa (Obligatoria)
  company_name: z.string().trim().min(2, 'El nombre de la empresa debe tener al menos 2 caracteres'),
  company_slug: z
    .string()
    .trim()
    .toLowerCase()
    .min(2, 'El slug debe tener al menos 2 caracteres')
    .regex(/^[a-z0-9-]+$/, 'Solo minúsculas, números y guiones'),
  email_domain: z.string().trim().toLowerCase().min(3, 'El dominio institucional es requerido'),
});

export const updateOwnerSchema = z.object({
  full_name: z.string().min(2).optional(),
  max_companies: z.coerce.number().int().min(1).optional(),
  max_projects_per_company: z.coerce.number().int().min(1).optional(),
  max_employees: z.coerce.number().int().min(1).optional(),
});

export const ownerStatusSchema = z.object({
  status: z.enum([UserStatus.ACTIVE, UserStatus.DISABLED]),
});

export const createCompanySchema = z.object({
  name: z.string().min(2),
  slug: z.string().min(2).regex(/^[a-z0-9-]+$/, 'Solo minúsculas, números y guiones'),
  email_domain: z.string().min(3),
  description: z.string().optional().default(''),
});

export const resolveResetSchema = z.object({
  temporary_password: z.string().min(8),
});
