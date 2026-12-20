import { Router } from 'express';
import {
  listRepositories,
  listCompanyRepositories,
  createRepository,
  deleteRepository,
  listWorkItemDevLinks,
  createManualDevLink,
  deleteManualDevLink,
  handleGitWebhook,
  updateRepository,
  diagnoseRepositoryWebhook,
} from './integrations.controller';
import { listProjectPullRequests } from './pull-requests.controller';
import { listProjectCommits } from './commit-history.controller';
import {
  createPullRequestReviewComment,
  listPullRequestFiles,
  listPullRequestReviewComments,
  submitPullRequestReview,
} from './code-review.controller';
import { requireAuth, requireAccountTypes } from '../../middlewares/auth.middleware';
import { requireCompanyAccess } from '../../middlewares/tenant.middleware';
import { requireProjectPermission } from '../../middlewares/permission.middleware';
import { validateBody } from '../../middlewares/validate.middleware';
import { AccountType } from '../../constants/enums';
import { asyncHandler } from '../../utils/asyncHandler';
import {
  createManualDevLinkSchema,
  createRepositorySchema,
  updateRepositorySchema,
  createReviewCommentSchema,
  submitReviewSchema,
} from './integrations.schemas';

// Authenticated project-scoped router
export const projectIntegrationsRouter = Router({ mergeParams: true });
projectIntegrationsRouter.use(
  requireAuth,
  requireAccountTypes(AccountType.OWNER, AccountType.EMPLOYEE),
  requireCompanyAccess
);

projectIntegrationsRouter.get(
  '/:projectId/repositories',
  requireProjectPermission('project.view'),
  asyncHandler(listRepositories)
);
projectIntegrationsRouter.post(
  '/:projectId/repositories',
  requireProjectPermission('project.edit'),
  validateBody(createRepositorySchema),
  asyncHandler(createRepository)
);
projectIntegrationsRouter.delete(
  '/:projectId/repositories/:repoId',
  requireProjectPermission('project.edit'),
  asyncHandler(deleteRepository)
);
projectIntegrationsRouter.patch(
  '/:projectId/repositories/:repoId',
  requireProjectPermission('project.edit'),
  validateBody(updateRepositorySchema),
  asyncHandler(updateRepository)
);
projectIntegrationsRouter.post(
  '/:projectId/repositories/:repoId/test-webhook',
  requireProjectPermission('project.edit'),
  asyncHandler(diagnoseRepositoryWebhook)
);
projectIntegrationsRouter.get(
  '/:projectId/pull-requests',
  requireProjectPermission('project.view'),
  asyncHandler(listProjectPullRequests)
);
projectIntegrationsRouter.get(
  '/:projectId/pull-requests/:prId/files',
  requireProjectPermission('project.view'),
  asyncHandler(listPullRequestFiles)
);
projectIntegrationsRouter.get(
  '/:projectId/pull-requests/:prId/comments',
  requireProjectPermission('project.view'),
  asyncHandler(listPullRequestReviewComments)
);
projectIntegrationsRouter.post(
  '/:projectId/pull-requests/:prId/comments',
  requireProjectPermission('workitem.edit'),
  validateBody(createReviewCommentSchema),
  asyncHandler(createPullRequestReviewComment)
);
projectIntegrationsRouter.post(
  '/:projectId/pull-requests/:prId/review',
  requireProjectPermission('workitem.edit'),
  validateBody(submitReviewSchema),
  asyncHandler(submitPullRequestReview)
);
projectIntegrationsRouter.get(
  '/:projectId/commits',
  requireProjectPermission('project.view'),
  asyncHandler(listProjectCommits)
);

projectIntegrationsRouter.get(
  '/:projectId/work-items/:itemId/dev-links',
  requireProjectPermission('project.view'),
  asyncHandler(listWorkItemDevLinks)
);
projectIntegrationsRouter.post(
  '/:projectId/work-items/:itemId/dev-links',
  requireProjectPermission('workitem.edit'),
  validateBody(createManualDevLinkSchema),
  asyncHandler(createManualDevLink)
);
projectIntegrationsRouter.delete(
  '/:projectId/work-items/:itemId/dev-links/:linkId',
  requireProjectPermission('workitem.edit'),
  asyncHandler(deleteManualDevLink)
);

// Public webhook receiver (verified strictly by HMAC/token signature)
export const gitWebhookRouter = Router();
gitWebhookRouter.post('/:provider/:repoId', asyncHandler(handleGitWebhook));
