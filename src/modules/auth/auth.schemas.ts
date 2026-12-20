import { z } from 'zod';

export const loginSchema = z.object({
  email: z.string().email('Correo inválido'),
  password: z.string().min(1, 'La contraseña es requerida'),
  company_slug: z.string().trim().optional().nullable(),
});

export const adminLoginSchema = z.object({
  email: z.string().email('Correo inválido'),
  password: z.string().min(1, 'La contraseña es requerida'),
  remember_me: z.boolean().optional().default(true),
});

export const requestPasswordResetSchema = z.object({
  email: z.string().email('Correo inválido'),
  reason: z.string().max(300).optional().default(''),
});

export const changePasswordSchema = z.object({
  new_password: z.string().min(8, 'La contraseña debe tener al menos 8 caracteres'),
});
