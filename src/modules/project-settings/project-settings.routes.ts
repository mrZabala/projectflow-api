import { Router } from 'express';
import {
  getMyProjectPermissions,
  listProjectAdmins,
  addProjectAdmin,
  removeProjectAdmin,
  listTeams,
  createTeam,
  updateTeam,
  deleteTeam,
  listProjectGroups,
  getGroupPermissions,
  updateGroupPermissions,
  getGroupMembers,
} from './project-settings.controller';
import { requireAuth, requireAccountTypes } from '../../middlewares/auth.middleware';
import { requireCompanyAccess } from '../../middlewares/tenant.middleware';
import { requireProjectPermission } from '../../middlewares/permission.middleware';
import { validateBody } from '../../middlewares/validate.middleware';
import { AccountType } from '../../constants/enums';
import { asyncHandler } from '../../utils/asyncHandler';
import {
  addProjectAdminSchema,
  createTeamSchema,
  updateTeamSchema,
  updateGroupPermissionsSchema,
} from './project-settings.schemas';

const router = Router({ mergeParams: true });
router.use(
  requireAuth,
  requireAccountTypes(AccountType.OWNER, AccountType.EMPLOYEE),
  requireCompanyAccess
);

// Effective permissions for the current user in this project
router.get('/:projectId/my-permissions', asyncHandler(getMyProjectPermissions));

// Project Administrators
router.get(
  '/:projectId/admins',
  requireProjectPermission('project.view'),
  asyncHandler(listProjectAdmins)
);
router.post(
  '/:projectId/admins',
  requireProjectPermission('project.manage_permissions'),
  validateBody(addProjectAdminSchema),
  asyncHandler(addProjectAdmin)
);
router.delete(
  '/:projectId/admins/:userId',
  requireProjectPermission('project.manage_permissions'),
  asyncHandler(removeProjectAdmin)
);

// Teams
router.get(
  '/:projectId/teams',
  requireProjectPermission('project.view'),
  asyncHandler(listTeams)
);
router.post(
  '/:projectId/teams',
  requireProjectPermission('project.manage_teams'),
  validateBody(createTeamSchema),
  asyncHandler(createTeam)
);
router.patch(
  '/:projectId/teams/:teamId',
  requireProjectPermission('project.manage_teams'),
  validateBody(updateTeamSchema),
  asyncHandler(updateTeam)
);
router.delete(
  '/:projectId/teams/:teamId',
  requireProjectPermission('project.manage_teams'),
  asyncHandler(deleteTeam)
);

// Groups & Permissions Matrix
router.get(
  '/:projectId/groups',
  requireProjectPermission('project.view'),
  asyncHandler(listProjectGroups)
);
router.get(
  '/:projectId/groups/:roleId/permissions',
  requireProjectPermission('project.view'),
  asyncHandler(getGroupPermissions)
);
router.put(
  '/:projectId/groups/:roleId/permissions',
  requireProjectPermission('project.manage_permissions'),
  validateBody(updateGroupPermissionsSchema),
  asyncHandler(updateGroupPermissions)
);
router.get(
  '/:projectId/groups/:roleId/members',
  requireProjectPermission('project.view'),
  asyncHandler(getGroupMembers)
);

export default router;
