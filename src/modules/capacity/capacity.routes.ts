import { Router } from 'express';
import { requireAuth, requireAccountTypes } from '../../middlewares/auth.middleware';
import { requireCompanyAccess } from '../../middlewares/tenant.middleware';
import { requireProjectPermission } from '../../middlewares/permission.middleware';
import { AccountType } from '../../constants/enums';
import { asyncHandler } from '../../utils/asyncHandler';
import {
  bulkAssignWorkItems,
  createWorklog,
  getProjectCapacityUsers,
  getSprintCapacity,
} from './capacity.controller';

const router = Router({ mergeParams: true });
router.use(
  requireAuth,
  requireAccountTypes(AccountType.OWNER, AccountType.EMPLOYEE),
  requireCompanyAccess
);

router.get(
  '/:projectId/sprints/:sprintId/capacity',
  requireProjectPermission('project.view'),
  asyncHandler(getSprintCapacity)
);
router.get(
  '/:projectId/capacity/users',
  requireProjectPermission('project.view'),
  asyncHandler(getProjectCapacityUsers)
);
router.post(
  '/:projectId/work-items/:itemId/worklogs',
  requireProjectPermission('project.view'),
  asyncHandler(createWorklog)
);
router.patch(
  '/:projectId/work-items/bulk/assign',
  requireProjectPermission('workitem.edit'),
  asyncHandler(bulkAssignWorkItems)
);

export default router;
