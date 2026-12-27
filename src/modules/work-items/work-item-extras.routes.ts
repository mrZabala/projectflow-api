import { Router } from 'express';
import multer from 'multer';
import {
  listWorkItemTimeLogs,
  startWorkItemTimer,
  stopWorkItemTimer,
  addManualTimeLog,
  deleteTimeLog,
  updateWorkItemPlanning,
  listWorkItemChecklists,
  createChecklistItem,
  updateChecklistItem,
  deleteChecklistItem,
  listWorkItemAttachments,
  uploadWorkItemAttachment,
  downloadWorkItemAttachment,
  deleteWorkItemAttachment,
} from './work-item-extras.controller';
import { requireAuth, requireAccountTypes } from '../../middlewares/auth.middleware';
import { requireCompanyAccess } from '../../middlewares/tenant.middleware';
import { requireProjectPermission } from '../../middlewares/permission.middleware';
import { AccountType } from '../../constants/enums';
import { asyncHandler } from '../../utils/asyncHandler';

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 15 * 1024 * 1024 } });

const router = Router({ mergeParams: true });
router.use(
  requireAuth,
  requireAccountTypes(AccountType.OWNER, AccountType.EMPLOYEE),
  requireCompanyAccess
);

// Time tracking
router.get('/:projectId/work-items/:itemId/time-logs', requireProjectPermission('project.view'), asyncHandler(listWorkItemTimeLogs));
router.post('/:projectId/work-items/:itemId/time-logs/start', requireProjectPermission('project.view'), asyncHandler(startWorkItemTimer));
router.post('/:projectId/work-items/:itemId/time-logs/stop', requireProjectPermission('project.view'), asyncHandler(stopWorkItemTimer));
router.post('/:projectId/work-items/:itemId/time-logs', requireProjectPermission('project.view'), asyncHandler(addManualTimeLog));
router.delete('/:projectId/work-items/:itemId/time-logs/:logId', requireProjectPermission('project.view'), asyncHandler(deleteTimeLog));
router.patch('/:projectId/work-items/:itemId/planning', requireProjectPermission('workitem.edit'), asyncHandler(updateWorkItemPlanning));

// Checklists
router.get('/:projectId/work-items/:itemId/checklists', requireProjectPermission('project.view'), asyncHandler(listWorkItemChecklists));
router.post('/:projectId/work-items/:itemId/checklists', requireProjectPermission('project.view'), asyncHandler(createChecklistItem));
router.patch('/:projectId/work-items/:itemId/checklists/:checkId', requireProjectPermission('project.view'), asyncHandler(updateChecklistItem));
router.delete('/:projectId/work-items/:itemId/checklists/:checkId', requireProjectPermission('project.view'), asyncHandler(deleteChecklistItem));

// Direct Attachments
router.get('/:projectId/work-items/:itemId/attachments', requireProjectPermission('project.view'), asyncHandler(listWorkItemAttachments));
router.post('/:projectId/work-items/:itemId/attachments', requireProjectPermission('project.view'), upload.single('file'), asyncHandler(uploadWorkItemAttachment));
router.get('/:projectId/work-items/:itemId/attachments/:attachmentId/download', requireProjectPermission('project.view'), asyncHandler(downloadWorkItemAttachment));
router.delete('/:projectId/work-items/:itemId/attachments/:attachmentId', requireProjectPermission('workitem.edit'), asyncHandler(deleteWorkItemAttachment));

export default router;
