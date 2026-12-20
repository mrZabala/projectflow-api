import { z } from 'zod';

export const automationTriggerSchema = z.enum([
  'CRITICAL_BUG_CREATED',
  'STALE_ACTIVE_48H',
  'ALL_SUBTASKS_RESOLVED',
  'PR_MERGED_TO_DEFAULT',
]);

export const automationActionSchema = z.enum([
  'ASSIGN_TO_TEAM_LEADER',
  'NOTIFY_TEAM_LEADER',
  'RESOLVE_PARENT_STORY',
  'RESOLVE_WORK_ITEM',
]);

const ruleFields = {
  name: z.string().trim().min(2).max(150),
  trigger_type: automationTriggerSchema,
  action_type: automationActionSchema,
  is_enabled: z.boolean(),
};

export const createAutomationRuleSchema = z.object(ruleFields);
export const updateAutomationRuleSchema = z.object({
  name: ruleFields.name.optional(),
  trigger_type: ruleFields.trigger_type.optional(),
  action_type: ruleFields.action_type.optional(),
  is_enabled: ruleFields.is_enabled.optional(),
});

export function isValidAutomationPair(trigger: string, action: string) {
  if (trigger === 'CRITICAL_BUG_CREATED' || trigger === 'STALE_ACTIVE_48H') {
    return action === 'ASSIGN_TO_TEAM_LEADER' || action === 'NOTIFY_TEAM_LEADER';
  }
  if (trigger === 'ALL_SUBTASKS_RESOLVED') return action === 'RESOLVE_PARENT_STORY';
  if (trigger === 'PR_MERGED_TO_DEFAULT') return action === 'RESOLVE_WORK_ITEM';
  return false;
}
