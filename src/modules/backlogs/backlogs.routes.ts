import { Router } from 'express';
import {
  listBacklogs,
  createBacklog,
  updateBacklogStatus,
  assignBacklogToSprint,
} from './backlogs.controller';
import { requireAuth, requireAccountTypes } from '../../middlewares/auth.middleware';
import { requireCompanyAccess } from '../../middlewares/tenant.middleware';
import { requireProjectPermission } from '../../middlewares/permission.middleware';
import { validateBody } from '../../middlewares/validate.middleware';
import { AccountType } from '../../constants/enums';
import { asyncHandler } from '../../utils/asyncHandler';
import {
  createBacklogSchema,
  updateBacklogStatusSchema,
  assignBacklogToSprintSchema,
} from './backlogs.schemas';

const router = Router({ mergeParams: true });
router.use(
  requireAuth,
  requireAccountTypes(AccountType.OWNER, AccountType.EMPLOYEE),
  requireCompanyAccess
);

router.get(
  '/:projectId/backlogs',
  requireProjectPermission('project.view'),
  asyncHandler(listBacklogs)
);
router.post(
  '/:projectId/backlogs',
  requireProjectPermission('workitem.create'),
  validateBody(createBacklogSchema),
  asyncHandler(createBacklog)
);
router.patch(
  '/:projectId/backlogs/:backlogId/status',
  requireProjectPermission('backlog.reorder'),
  validateBody(updateBacklogStatusSchema),
  asyncHandler(updateBacklogStatus)
);
router.post(
  '/:projectId/backlogs/:backlogId/assign-to-sprint',
  requireProjectPermission('sprint.manage'),
  validateBody(assignBacklogToSprintSchema),
  asyncHandler(assignBacklogToSprint)
);

export default router;
