import { Router } from 'express';
import { listAreaPaths, createAreaPath, deleteAreaPath } from './area-paths.controller';
import { requireAuth, requireAccountTypes } from '../../middlewares/auth.middleware';
import { requireCompanyAccess } from '../../middlewares/tenant.middleware';
import { requireProjectPermission } from '../../middlewares/permission.middleware';
import { validateBody } from '../../middlewares/validate.middleware';
import { AccountType } from '../../constants/enums';
import { asyncHandler } from '../../utils/asyncHandler';
import { createAreaPathSchema } from './area-paths.schemas';
import { privateCatalogCache } from '../../middlewares/catalog-cache.middleware';

const router = Router({ mergeParams: true });
router.use(
  requireAuth,
  requireAccountTypes(AccountType.OWNER, AccountType.EMPLOYEE),
  requireCompanyAccess
);

router.get(
  '/:projectId/area-paths',
  requireProjectPermission('project.view'),
  privateCatalogCache,
  asyncHandler(listAreaPaths)
);
router.post(
  '/:projectId/area-paths',
  requireProjectPermission('board.configure'),
  validateBody(createAreaPathSchema),
  asyncHandler(createAreaPath)
);
router.delete(
  '/:projectId/area-paths/:areaPathId',
  requireProjectPermission('board.configure'),
  asyncHandler(deleteAreaPath)
);

export default router;
