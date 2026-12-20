import { z } from 'zod';

export const documentCategorySchema = z.enum(['SPEC', 'CONTRACT', 'DIAGRAM', 'MANUAL', 'GENERAL']);

export const listDocumentsSchema = z.object({
  category: documentCategorySchema.optional(),
  search: z.string().trim().max(200).optional().default(''),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});

export const createDocumentMetadataSchema = z.object({
  title: z.string().trim().min(1).max(200),
  category: documentCategorySchema.default('GENERAL'),
});
