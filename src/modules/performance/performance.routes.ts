import { Router } from 'express';
import { AccountType } from '../../constants/enums';
import { requireAuth, requireAccountTypes } from '../../middlewares/auth.middleware';
import { requireCompanyAccess } from '../../middlewares/tenant.middleware';
import { asyncHandler } from '../../utils/asyncHandler';
import {
  getMyPerformance,
  getTeamPerformance,
  getUserPerformance,
  getUserPerformanceDetail,
} from './performance.controller';

const router = Router({ mergeParams: true });

router.use(
  requireAuth,
  requireAccountTypes(AccountType.OWNER, AccountType.EMPLOYEE),
  requireCompanyAccess
);

router.get('/:projectId/performance/teams', asyncHandler(getTeamPerformance));
router.get('/:projectId/performance/users', asyncHandler(getUserPerformance));
router.get('/:projectId/performance/users/:userId', asyncHandler(getUserPerformanceDetail));
router.get('/:projectId/performance/me', asyncHandler(getMyPerformance));

export default router;
