import { Router } from 'express';
import {
  listDependencies,
  createDependency,
  deleteDependency,
  nudgeBlocker,
} from './dependencies.controller';
import { requireAuth, requireAccountTypes } from '../../middlewares/auth.middleware';
import { requireCompanyAccess } from '../../middlewares/tenant.middleware';
import { requireProjectPermission } from '../../middlewares/permission.middleware';
import { validateBody } from '../../middlewares/validate.middleware';
import { AccountType } from '../../constants/enums';
import { asyncHandler } from '../../utils/asyncHandler';
import { createDependencySchema, nudgeBlockerSchema } from './dependencies.schemas';

const router = Router({ mergeParams: true });
router.use(
  requireAuth,
  requireAccountTypes(AccountType.OWNER, AccountType.EMPLOYEE),
  requireCompanyAccess
);

router.get(
  '/:projectId/dependencies',
  requireProjectPermission('project.view'),
  asyncHandler(listDependencies)
);
router.post(
  '/:projectId/dependencies',
  requireProjectPermission('workitem.edit'),
  validateBody(createDependencySchema),
  asyncHandler(createDependency)
);
router.delete(
  '/:projectId/dependencies/:linkId',
  requireProjectPermission('workitem.edit'),
  asyncHandler(deleteDependency)
);
router.post(
  '/:projectId/work-items/:itemId/nudge-blocker',
  validateBody(nudgeBlockerSchema),
  asyncHandler(nudgeBlocker)
);

export default router;
