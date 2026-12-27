import { Router } from 'express';
import {
  getProjectBudget,
  upsertProjectBudget,
  upsertMemberRate,
  getProjectRoadmap,
} from './budget.controller';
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

router.get('/:projectId/budget', requireProjectPermission('project.view'), asyncHandler(getProjectBudget));
router.put('/:projectId/budget', requireProjectPermission('project.manage'), asyncHandler(upsertProjectBudget));
router.put('/:projectId/budget/rates/:userId', requireProjectPermission('project.manage'), asyncHandler(upsertMemberRate));
router.get('/:projectId/roadmap', requireProjectPermission('project.view'), asyncHandler(getProjectRoadmap));

export default router;
