import { z } from 'zod';

export const rebalanceSchema = z.object({
  work_item_id: z.string().uuid(),
  from_user_id: z.string().uuid().nullable(),
  to_user_id: z.string().uuid(),
  reason: z.string().trim().min(1).max(500),
});
