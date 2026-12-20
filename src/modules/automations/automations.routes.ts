import { Router } from 'express';
import { AccountType } from '../../constants/enums';
import { requireAuth, requireAccountTypes } from '../../middlewares/auth.middleware';
import { requireCompanyAccess } from '../../middlewares/tenant.middleware';
import { requireProjectPermission } from '../../middlewares/permission.middleware';
import { validateBody } from '../../middlewares/validate.middleware';
import { asyncHandler } from '../../utils/asyncHandler';
import {
  createAutomationRule,
  deleteAutomationRule,
  listAutomationRules,
  runStaleWorkItemCheck,
  updateAutomationRule,
} from './automations.controller';
import { createAutomationRuleSchema, updateAutomationRuleSchema } from './automations.schemas';

const router = Router({ mergeParams: true });
router.use(
  requireAuth,
  requireAccountTypes(AccountType.OWNER, AccountType.EMPLOYEE),
  requireCompanyAccess
);
router.get('/:projectId/automations', requireProjectPermission('project.view'), asyncHandler(listAutomationRules));
router.post(
  '/:projectId/automations',
  requireProjectPermission('project.edit'),
  validateBody(createAutomationRuleSchema),
  asyncHandler(createAutomationRule)
);
router.post(
  '/:projectId/automations/check-stale',
  requireProjectPermission('project.edit'),
  asyncHandler(runStaleWorkItemCheck)
);
router.patch(
  '/:projectId/automations/:ruleId',
  requireProjectPermission('project.edit'),
  validateBody(updateAutomationRuleSchema),
  asyncHandler(updateAutomationRule)
);
router.delete(
  '/:projectId/automations/:ruleId',
  requireProjectPermission('project.edit'),
  asyncHandler(deleteAutomationRule)
);

export default router;
