import { z } from 'zod';

export const ceremonyTypeSchema = z.enum([
  'SPRINT_PLANNING',
  'DAILY_SCRUM',
  'SPRINT_REVIEW',
  'SPRINT_RETROSPECTIVE',
  'BACKLOG_REFINEMENT',
]);

export const ceremonyStatusSchema = z.enum([
  'SCHEDULED',
  'IN_PROGRESS',
  'COMPLETED',
  'CANCELLED',
]);

export const createCeremonySchema = z.object({
  sprint_id: z.string().uuid().nullable().optional(),
  ceremony_type: ceremonyTypeSchema,
  title: z.string().trim().min(2).max(200),
  facilitator_id: z.string().uuid().nullable().optional(),
  scheduled_at: z.string().datetime(),
  participants_ids: z.array(z.string().uuid()).optional().default([]),
  duration_minutes: z.number().int().min(5).max(480).optional(),
  notes: z.string().trim().max(5000).nullable().optional(),
  action_items: z.array(z.object({
    text: z.string().trim().min(1).max(500),
    assignee_id: z.string().uuid().nullable().optional(),
    done: z.boolean().optional().default(false),
  })).optional().default([]),
});

export const updateCeremonySchema = z.object({
  title: z.string().trim().min(2).max(200).optional(),
  sprint_id: z.string().uuid().nullable().optional(),
  ceremony_type: ceremonyTypeSchema.optional(),
  facilitator_id: z.string().uuid().nullable().optional(),
  scheduled_at: z.string().datetime().optional(),
  participants_ids: z.array(z.string().uuid()).optional(),
  duration_minutes: z.number().int().min(5).max(480).nullable().optional(),
  notes: z.string().trim().max(5000).nullable().optional(),
  action_items: z.array(z.object({
    text: z.string().trim().min(1).max(500),
    assignee_id: z.string().uuid().nullable().optional(),
    done: z.boolean().optional().default(false),
  })).optional(),
});

export const ceremonyStatusUpdateSchema = z.object({
  status: ceremonyStatusSchema,
});
