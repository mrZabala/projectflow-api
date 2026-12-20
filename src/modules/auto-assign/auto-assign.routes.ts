import { Router } from 'express';
import {
  getCompanyAutoAssignSettings,
  updateCompanyAutoAssignSettings,
  updateUserCapacityOverride,
  listAutoAssignSuggestions,
  respondToSuggestion,
  listAutoAssignLogs,
} from './auto-assign.controller';
import { requireAuth, requireAccountTypes } from '../../middlewares/auth.middleware';
import { requireCompanyAccess } from '../../middlewares/tenant.middleware';
import { validateBody } from '../../middlewares/validate.middleware';
import { AccountType } from '../../constants/enums';
import { asyncHandler } from '../../utils/asyncHandler';
import {
  updateCompanyAutoAssignSchema,
  updateUserCapacitySchema,
  respondSuggestionSchema,
} from './auto-assign.schemas';

const router = Router({ mergeParams: true });
router.use(
  requireAuth,
  requireAccountTypes(AccountType.OWNER, AccountType.EMPLOYEE),
  requireCompanyAccess
);

router.get('/settings', asyncHandler(getCompanyAutoAssignSettings));
router.put(
  '/settings',
  validateBody(updateCompanyAutoAssignSchema),
  asyncHandler(updateCompanyAutoAssignSettings)
);
router.put(
  '/users/:userId',
  validateBody(updateUserCapacitySchema),
  asyncHandler(updateUserCapacityOverride)
);
router.get('/suggestions', asyncHandler(listAutoAssignSuggestions));
router.post(
  '/suggestions/:logId/respond',
  validateBody(respondSuggestionSchema),
  asyncHandler(respondToSuggestion)
);
router.get('/logs', asyncHandler(listAutoAssignLogs));

export default router;
