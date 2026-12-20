import { Router } from 'express';
import { AccountType } from '../../constants/enums';
import { requireAuth, requireAccountTypes } from '../../middlewares/auth.middleware';
import { requireCompanyAccess } from '../../middlewares/tenant.middleware';
import { validateBody } from '../../middlewares/validate.middleware';
import { asyncHandler } from '../../utils/asyncHandler';
import {
  createOutboundWebhook,
  deleteOutboundWebhook,
  listOutboundWebhooks,
  testOutboundWebhook,
  updateOutboundWebhook,
} from './outboundWebhooks.controller';
import {
  createOutboundWebhookSchema,
  updateOutboundWebhookSchema,
} from './outboundWebhooks.schemas';

const router = Router({ mergeParams: true });
router.use(
  requireAuth,
  requireAccountTypes(AccountType.OWNER, AccountType.EMPLOYEE),
  requireCompanyAccess
);
router.get('/', asyncHandler(listOutboundWebhooks));
router.post('/', validateBody(createOutboundWebhookSchema), asyncHandler(createOutboundWebhook));
router.post('/:webhookId/test', asyncHandler(testOutboundWebhook));
router.patch(
  '/:webhookId',
  validateBody(updateOutboundWebhookSchema),
  asyncHandler(updateOutboundWebhook)
);
router.delete('/:webhookId', asyncHandler(deleteOutboundWebhook));

export default router;
