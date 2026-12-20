import { Router } from 'express';
import {
  listWorkItems,
  getWorkItemDetail,
  createWorkItem,
  updateWorkItem,
  updateWorkItemState,
  assignWorkItem,
  reorderBacklog,
  deleteWorkItem,
  addWorkItemComment,
  addWorkItemLink,
  removeWorkItemLink,
  updateWaitingClient,
  bulkCreateWorkItems,
  moveBacklogItemsToSprint,
} from './work-items.controller';
import { requireAuth, requireAccountTypes } from '../../middlewares/auth.middleware';
import { requireCompanyAccess } from '../../middlewares/tenant.middleware';
import { requireProjectPermission } from '../../middlewares/permission.middleware';
import { validateBody } from '../../middlewares/validate.middleware';
import { AccountType } from '../../constants/enums';
import { asyncHandler } from '../../utils/asyncHandler';
import {
  createWorkItemSchema,
  updateWorkItemSchema,
  updateWorkItemStateSchema,
  assignWorkItemSchema,
  reorderBacklogSchema,
  createCommentSchema,
  createLinkSchema,
  waitingClientSchema,
  bulkCreateWorkItemsSchema,
  moveBacklogToSprintSchema,
} from './work-items.schemas';

const router = Router({ mergeParams: true });
router.use(
  requireAuth,
  requireAccountTypes(AccountType.OWNER, AccountType.EMPLOYEE),
  requireCompanyAccess
);

router.get(
  '/:projectId/work-items',
  requireProjectPermission('project.view'),
  asyncHandler(listWorkItems)
);
router.get(
  '/:projectId/work-items/:itemId',
  requireProjectPermission('project.view'),
  asyncHandler(getWorkItemDetail)
);
router.post(
  '/:projectId/work-items/:itemId/comments',
  requireProjectPermission('project.view'),
  validateBody(createCommentSchema),
  asyncHandler(addWorkItemComment)
);
router.post(
  '/:projectId/work-items/:itemId/links',
  requireProjectPermission('workitem.edit'),
  validateBody(createLinkSchema),
  asyncHandler(addWorkItemLink)
);
router.delete(
  '/:projectId/work-items/:itemId/links/:linkId',
  requireProjectPermission('workitem.edit'),
  asyncHandler(removeWorkItemLink)
);
router.post(
  '/:projectId/work-items',
  requireProjectPermission('workitem.create'),
  validateBody(createWorkItemSchema),
  asyncHandler(createWorkItem)
);
router.post(
  '/:projectId/work-items/bulk',
  requireProjectPermission('workitem.create'),
  validateBody(bulkCreateWorkItemsSchema),
  asyncHandler(bulkCreateWorkItems)
);
router.post(
  '/:projectId/backlog/move-to-sprint',
  requireProjectPermission('sprint.manage'),
  validateBody(moveBacklogToSprintSchema),
  asyncHandler(moveBacklogItemsToSprint)
);
router.post(
  '/:projectId/backlogs/:backlogId/move-to-sprint',
  requireProjectPermission('sprint.manage'),
  validateBody(moveBacklogToSprintSchema),
  asyncHandler(moveBacklogItemsToSprint)
);
router.patch(
  '/:projectId/work-items/:itemId',
  requireProjectPermission('workitem.edit'),
  validateBody(updateWorkItemSchema),
  asyncHandler(updateWorkItem)
);
router.patch(
  '/:projectId/work-items/:itemId/state',
  requireProjectPermission('workitem.move_state'),
  validateBody(updateWorkItemStateSchema),
  asyncHandler(updateWorkItemState)
);
router.patch(
  '/:projectId/work-items/:itemId/assign',
  requireProjectPermission('workitem.edit'),
  validateBody(assignWorkItemSchema),
  asyncHandler(assignWorkItem)
);
router.patch(
  '/:projectId/work-items/:itemId/waiting-client',
  requireProjectPermission('workitem.edit'),
  validateBody(waitingClientSchema),
  asyncHandler(updateWaitingClient)
);
router.patch(
  '/:projectId/backlog/reorder',
  requireProjectPermission('backlog.reorder'),
  validateBody(reorderBacklogSchema),
  asyncHandler(reorderBacklog)
);
router.delete(
  '/:projectId/work-items/:itemId',
  requireProjectPermission('workitem.delete'),
  asyncHandler(deleteWorkItem)
);

export default router;
