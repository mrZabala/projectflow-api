import { Router } from 'express';
import {
  listProjectRoles,
  getProjectDetail,
  listProjectMembers,
  addProjectMember,
  updateProjectMember,
  removeProjectMember,
} from './projects.controller';
import { requireAuth, requireAccountTypes } from '../../middlewares/auth.middleware';
import { requireCompanyAccess } from '../../middlewares/tenant.middleware';
import { validateBody } from '../../middlewares/validate.middleware';
import { AccountType } from '../../constants/enums';
import { asyncHandler } from '../../utils/asyncHandler';
import { addProjectMemberSchema, updateProjectMemberSchema } from './projects.schemas';
import { privateCatalogCache } from '../../middlewares/catalog-cache.middleware';

const router = Router({ mergeParams: true });
router.use(
  requireAuth,
  requireAccountTypes(AccountType.OWNER, AccountType.EMPLOYEE),
  requireCompanyAccess
);

router.get('/roles', privateCatalogCache, asyncHandler(listProjectRoles));
router.get('/:projectId', privateCatalogCache, asyncHandler(getProjectDetail));
router.get('/:projectId/members', asyncHandler(listProjectMembers));
router.post(
  '/:projectId/members',
  validateBody(addProjectMemberSchema),
  asyncHandler(addProjectMember)
);
router.patch(
  '/:projectId/members/:userId',
  validateBody(updateProjectMemberSchema),
  asyncHandler(updateProjectMember)
);
router.delete('/:projectId/members/:userId', asyncHandler(removeProjectMember));

export default router;
