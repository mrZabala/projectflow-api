import { Router } from 'express';
import { requireAuth, requireAccountTypes } from '../../middlewares/auth.middleware';
import { requireCompanyAccess } from '../../middlewares/tenant.middleware';
import { validateBody } from '../../middlewares/validate.middleware';
import { AccountType } from '../../constants/enums';
import { asyncHandler } from '../../utils/asyncHandler';
import {
  calculateOvertime,
  createOvertimeAssignments,
  getOvertimeSettings,
  listOvertimeAssignments,
  respondToOvertimeAssignment,
  updateOvertimeSettings,
} from './overtime.controller';
import {
  createOvertimeAssignmentSchema,
  overtimeCalculateSchema,
  overtimeResponseSchema,
  overtimeSettingsSchema,
} from './overtime.schemas';

const router = Router({ mergeParams: true });
router.use(
  requireAuth,
  requireAccountTypes(AccountType.OWNER, AccountType.EMPLOYEE),
  requireCompanyAccess
);

router.get('/settings', asyncHandler(getOvertimeSettings));
router.put('/settings', validateBody(overtimeSettingsSchema), asyncHandler(updateOvertimeSettings));
router.get('/assignments', asyncHandler(listOvertimeAssignments));
router.post(
  '/assignments',
  validateBody(createOvertimeAssignmentSchema),
  asyncHandler(createOvertimeAssignments)
);
router.patch(
  '/assignments/:assignmentId/respond',
  validateBody(overtimeResponseSchema),
  asyncHandler(respondToOvertimeAssignment)
);
router.post(
  '/calculate',
  validateBody(overtimeCalculateSchema),
  asyncHandler(calculateOvertime)
);

export default router;
