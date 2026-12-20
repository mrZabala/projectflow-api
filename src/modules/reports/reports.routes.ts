import { Router } from 'express';
import {
  getUserPerformanceReport,
  getProjectOverviewReport,
  getSprintBurndownReport,
  exportProjectReport,
} from './reports.controller';
import { requireAuth, requireAccountTypes } from '../../middlewares/auth.middleware';
import { requireCompanyAccess } from '../../middlewares/tenant.middleware';
import { requireProjectPermission } from '../../middlewares/permission.middleware';
import { AccountType } from '../../constants/enums';
import { asyncHandler } from '../../utils/asyncHandler';

const router = Router({ mergeParams: true });
router.use(
  requireAuth,
  requireAccountTypes(AccountType.OWNER, AccountType.EMPLOYEE),
  requireCompanyAccess
);

router.get(
  '/:projectId/reports/user-performance',
  requireProjectPermission('project.view'),
  asyncHandler(getUserPerformanceReport)
);
router.get(
  '/:projectId/reports/overview',
  requireProjectPermission('project.view'),
  asyncHandler(getProjectOverviewReport)
);
router.get(
  '/:projectId/reports/burndown',
  requireProjectPermission('project.view'),
  asyncHandler(getSprintBurndownReport)
);
router.get(
  '/:projectId/reports/export',
  requireProjectPermission('project.view'),
  asyncHandler(exportProjectReport)
);

export default router;
