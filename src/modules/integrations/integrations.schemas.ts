import { z } from 'zod';
import {
  GitLinkType,
  GitProvider,
  GitPrCheckState,
  GitPrReviewState,
  GitPrStatus,
} from '../../constants/enums';

export const createRepositorySchema = z.object({
  provider: z.nativeEnum(GitProvider),
  name: z.string().trim().min(2, 'El nombre es obligatorio.').max(150),
  repo_url: z.string().trim().url('Ingresa una URL válida del repositorio.').max(500),
  default_branch: z.string().trim().min(1).max(100).default('main'),
  auto_transition_on_merge: z.boolean().default(true),
});

export const updateRepositorySchema = z
  .object({
    default_branch: z.string().trim().min(1).max(100).optional(),
    auto_transition_on_merge: z.boolean().optional(),
    smart_linking_enabled: z.boolean().optional(),
    status: z.enum(['ACTIVE', 'DISCONNECTED']).optional(),
    api_token: z.string().trim().min(1).max(2000).nullable().optional(),
  })
  .strict()
  .refine((value) => Object.values(value).some((entry) => entry !== undefined), {
    message: 'Debes especificar al menos un campo para actualizar.',
  });

export const createManualDevLinkSchema = z.object({
  repository_id: z.string().uuid().optional().nullable(),
  provider: z.nativeEnum(GitProvider).default(GitProvider.GITHUB),
  link_type: z.nativeEnum(GitLinkType),
  external_id: z.string().trim().min(1, 'El identificador es obligatorio.').max(150),
  title: z.string().trim().min(1, 'El título es obligatorio.').max(300),
  url: z.string().trim().url('Ingresa una URL válida.').max(500),
  pr_status: z.nativeEnum(GitPrStatus).optional().nullable(),
});

export const pullRequestListQuerySchema = z.object({
  scope: z.enum(['mine', 'all']).optional().default('all'),
  status: z.nativeEnum(GitPrStatus).optional(),
  provider: z.nativeEnum(GitProvider).optional(),
  project_id: z.string().uuid().optional(),
  repository_id: z.string().uuid().optional(),
  review_state: z.nativeEnum(GitPrReviewState).optional(),
  checks_state: z.nativeEnum(GitPrCheckState).optional(),
  author: z.string().trim().max(150).optional(),
  search: z.string().trim().max(200).optional(),
  has_work_item: z.enum(['true', 'false']).transform((value) => value === 'true').optional(),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});

export const createReviewCommentSchema = z.object({
  file_path: z.string().trim().max(500).optional(),
  line_number: z.number().int().positive().optional(),
  body: z.string().trim().min(1).max(4000),
}).refine((value) => Boolean(value.file_path) === Boolean(value.line_number), {
  message: 'La ruta y la línea deben enviarse juntas.',
});

export const submitReviewSchema = z.object({
  decision: z.enum(['APPROVED', 'CHANGES_REQUESTED', 'COMMENT']),
  summary: z.string().trim().max(4000).optional(),
});

export const commitListQuerySchema = z.object({
  repository_id: z.string().uuid().optional(),
  branch: z.string().trim().max(150).optional(),
  author: z.string().trim().max(150).optional(),
  search: z.string().trim().max(200).optional(),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});
