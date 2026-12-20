import { Router } from 'express';
import {
  listSprints, createSprint, updateSprint, deleteSprint, getSprintDetail,
  addSprintItems, removeSprintItem, completeSprint, updateSprintParticipants,
} from './sprints.controller';
import { requireAuth, requireAccountTypes } from '../../middlewares/auth.middleware';
import { requireCompanyAccess } from '../../middlewares/tenant.middleware';
import { requireProjectPermission } from '../../middlewares/permission.middleware';
import { validateBody } from '../../middlewares/validate.middleware';
import { AccountType } from '../../constants/enums';
import { asyncHandler } from '../../utils/asyncHandler';
import {
  addSprintItemsSchema, completeSprintSchema, createSprintSchema, updateSprintSchema,
  updateSprintParticipantsSchema,
} from './sprints.schemas';
import { evaluateProjectPermission } from '../../middlewares/permission.middleware';

const router = Router({ mergeParams: true });
router.use(
  requireAuth,
  requireAccountTypes(AccountType.OWNER, AccountType.EMPLOYEE),
  requireCompanyAccess
);

router.get(
  '/:projectId/sprints',
  requireProjectPermission('project.view'),
  asyncHandler(listSprints)
);
router.post(
  '/:projectId/sprints',
  requireProjectPermission('sprint.manage'),
  validateBody(createSprintSchema),
  asyncHandler(createSprint)
);
router.patch(
  '/:projectId/sprints/:sprintId',
  requireProjectPermission('sprint.manage'),
  validateBody(updateSprintSchema),
  asyncHandler(updateSprint)
);
router.get(
  '/:projectId/sprints/:sprintId/detail',
  requireProjectPermission('project.view'),
  asyncHandler(getSprintDetail)
);
router.post(
  '/:projectId/sprints/:sprintId/items',
  asyncHandler(async (req, res, next) => {
    const user = req.user!;
    const companyId = req.params.companyId;
    const projectId = req.params.projectId;
    const [canManage, canEdit] = await Promise.all([
      evaluateProjectPermission(user.sub, user.account_type, user.access_level, companyId, projectId, 'sprint.manage'),
      evaluateProjectPermission(user.sub, user.account_type, user.access_level, companyId, projectId, 'workitem.edit'),
    ]);
    if (!canManage && !canEdit) {
      return res.status(403).json({ message: 'No tienes permiso para agregar tareas al Sprint.' });
    }
    return next();
  }),
  validateBody(addSprintItemsSchema),
  asyncHandler(addSprintItems)
);
router.delete(
  '/:projectId/sprints/:sprintId/items/:itemId',
  asyncHandler(async (req, res, next) => {
    const user = req.user!;
    const companyId = req.params.companyId;
    const projectId = req.params.projectId;
    const [canManage, canEdit] = await Promise.all([
      evaluateProjectPermission(user.sub, user.account_type, user.access_level, companyId, projectId, 'sprint.manage'),
      evaluateProjectPermission(user.sub, user.account_type, user.access_level, companyId, projectId, 'workitem.edit'),
    ]);
    if (!canManage && !canEdit) return res.status(403).json({ message: 'No tienes permiso para sacar tareas del Sprint.' });
    return removeSprintItem(req, res);
  })
);
router.post(
  '/:projectId/sprints/:sprintId/complete',
  requireProjectPermission('sprint.manage'),
  validateBody(completeSprintSchema),
  asyncHandler(completeSprint)
);
router.put(
  '/:projectId/sprints/:sprintId/participants',
  requireProjectPermission('sprint.manage'),
  validateBody(updateSprintParticipantsSchema),
  asyncHandler(updateSprintParticipants)
);
router.delete(
  '/:projectId/sprints/:sprintId',
  requireProjectPermission('sprint.manage'),
  asyncHandler(deleteSprint)
);

export default router;
