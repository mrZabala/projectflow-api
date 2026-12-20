import { z } from 'zod';

const slugSchema = z
  .string()
  .trim()
  .toLowerCase()
  .min(2)
  .max(100)
  .regex(/^[a-z0-9-]+$/);

export const createBlueprintSchema = z.object({
  name: z.string().trim().min(2).max(150),
  description: z.string().trim().max(1000).optional().default(''),
});

export const instantiateBlueprintSchema = z.object({
  name: z.string().trim().min(2).max(150),
  key: slugSchema,
  description: z.string().trim().max(500).optional().default(''),
  visibility: z.enum(['PRIVATE', 'PUBLIC']).default('PRIVATE'),
});
