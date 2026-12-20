import { Router } from 'express';
import { requireAuth, requireAccountTypes } from '../../middlewares/auth.middleware';
import { requireCompanyAccess } from '../../middlewares/tenant.middleware';
import { requireProjectPermission } from '../../middlewares/permission.middleware';
import { AccountType } from '../../constants/enums';
import { asyncHandler } from '../../utils/asyncHandler';
import { createWikiPage, deleteWikiPage, listWikiPages, updateWikiPage } from './wiki.controller';

const router = Router({ mergeParams: true });
router.use(
  requireAuth,
  requireAccountTypes(AccountType.OWNER, AccountType.EMPLOYEE),
  requireCompanyAccess
);

router.get('/:projectId/wiki/pages', requireProjectPermission('project.view'), asyncHandler(listWikiPages));
router.post('/:projectId/wiki/pages', requireProjectPermission('workitem.edit'), asyncHandler(createWikiPage));
router.patch('/:projectId/wiki/pages/:pageId', requireProjectPermission('workitem.edit'), asyncHandler(updateWikiPage));
router.delete('/:projectId/wiki/pages/:pageId', requireProjectPermission('workitem.edit'), asyncHandler(deleteWikiPage));

export default router;
