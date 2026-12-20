import { Router } from 'express';
import { AccountType } from '../../constants/enums';
import { requireAuth, requireAccountTypes } from '../../middlewares/auth.middleware';
import { requireCompanyAccess } from '../../middlewares/tenant.middleware';
import { requireProjectPermission } from '../../middlewares/permission.middleware';
import { validateBody } from '../../middlewares/validate.middleware';
import { asyncHandler } from '../../utils/asyncHandler';
import {
  createBlueprintFromProject,
  deleteBlueprint,
  instantiateBlueprint,
  listBlueprints,
} from './blueprints.controller';
import { createBlueprintSchema, instantiateBlueprintSchema } from './blueprints.schemas';

const router = Router({ mergeParams: true });
router.use(
  requireAuth,
  requireAccountTypes(AccountType.OWNER, AccountType.EMPLOYEE),
  requireCompanyAccess
);
router.get('/', asyncHandler(listBlueprints));
router.post(
  '/from-project/:projectId',
  requireProjectPermission('project.view'),
  validateBody(createBlueprintSchema),
  asyncHandler(createBlueprintFromProject)
);
router.post(
  '/:blueprintId/instantiate',
  validateBody(instantiateBlueprintSchema),
  asyncHandler(instantiateBlueprint)
);
router.delete('/:blueprintId', asyncHandler(deleteBlueprint));

export default router;
