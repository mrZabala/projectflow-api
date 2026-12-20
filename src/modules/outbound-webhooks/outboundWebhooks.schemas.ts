import { z } from 'zod';

export const outboundWebhookProviderSchema = z.enum(['SLACK', 'DISCORD', 'TEAMS', 'GENERIC']);
export const outboundWebhookEventSchema = z.enum([
  'CRITICAL_BLOCKER',
  'PR_MERGED',
  'CEREMONY_STARTED',
  'SPRINT_AT_RISK',
  'BLOCKER_NUDGE',
]);

const webhookFields = {
  name: z.string().trim().min(2).max(120),
  provider: outboundWebhookProviderSchema,
  target_url: z.string().trim().url().max(500),
  events: z.array(outboundWebhookEventSchema).min(1).max(4).default([
    'CRITICAL_BLOCKER',
    'PR_MERGED',
    'CEREMONY_STARTED',
    'SPRINT_AT_RISK',
    'BLOCKER_NUDGE',
  ]),
  is_enabled: z.boolean().default(true),
  project_id: z.string().uuid().nullable().optional(),
};

export const createOutboundWebhookSchema = z.object(webhookFields);
export const updateOutboundWebhookSchema = z.object({
  name: webhookFields.name.optional(),
  provider: webhookFields.provider.optional(),
  target_url: webhookFields.target_url.optional(),
  events: webhookFields.events.optional(),
  is_enabled: webhookFields.is_enabled.optional(),
});
