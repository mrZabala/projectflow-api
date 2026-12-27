import { Router } from 'express';
import {
  listMyCompanies,
  createMyCompany,
  updateCompany,
  listProjects,
  createProject,
  updateProject,
  deleteProject,
} from './companies.controller';
import employeesRoutes from '../employees/employees.routes';
import projectsRoutes from '../projects/projects.routes';
import projectSettingsRoutes from '../project-settings/project-settings.routes';
import backlogImportRoutes from '../backlog-import/backlog-import.routes';
import areaPathsRoutes from '../area-paths/area-paths.routes';
import sprintsRoutes from '../sprints/sprints.routes';
import workItemsRoutes from '../work-items/work-items.routes';
import workItemExtrasRoutes from '../work-items/work-item-extras.routes';
import { getCompanyTimesheet } from '../work-items/work-item-extras.controller';
import budgetRoutes from '../budget/budget.routes';
import backlogsRoutes from '../backlogs/backlogs.routes';
import reportsRoutes from '../reports/reports.routes';
import dependenciesRoutes from '../dependencies/dependencies.routes';
import autoAssignRoutes from '../auto-assign/auto-assign.routes';
import { companyAuditRouter } from '../audit/audit.routes';
import { projectIntegrationsRouter } from '../integrations/integrations.routes';
import { listCompanyRepositories } from '../integrations/integrations.controller';
import { listCompanyPullRequests } from '../integrations/pull-requests.controller';
import notificationsRoutes from '../notifications/notifications.routes';
import inboxRoutes from '../inbox/inbox.routes';
import autopilotRoutes from '../autopilot/autopilot.routes';
import clientPulseRoutes from '../client-pulse/client-pulse.routes';
import { ceremoniesRouter } from '../ceremonies/ceremonies.routes';
import attendanceRoutes from '../attendance/attendance.routes';
import requestsRoutes from '../requests/requests.routes';
import adhocActivitiesRoutes from '../adhoc-activities/adhoc-activities.routes';
import overtimeRoutes from '../overtime/overtime.routes';
import supervisorInboxRoutes from '../supervisor-inbox/supervisor-inbox.routes';
import capacityRoutes from '../capacity/capacity.routes';
import wikiRoutes from '../wiki/wiki.routes';
import documentsRoutes from '../documents/documents.routes';
import searchRoutes from '../search/search.routes';
import calendarRoutes from '../calendar/calendar.routes';
import blueprintsRoutes from '../blueprints/blueprints.routes';
import automationRoutes from '../automations/automations.routes';
import outboundWebhooksRoutes from '../outbound-webhooks/outboundWebhooks.routes';
import performanceRoutes from '../performance/performance.routes';
import { getMyCapacity } from '../capacity/capacity.controller';
import { requireAuth, requireAccountTypes } from '../../middlewares/auth.middleware';
import { requireCompanyAccess } from '../../middlewares/tenant.middleware';
import { validateBody } from '../../middlewares/validate.middleware';
import { AccountType } from '../../constants/enums';
import { asyncHandler } from '../../utils/asyncHandler';
import {
  createCompanySelfSchema,
  updateCompanySchema,
  createProjectSchema,
  updateProjectSchema,
} from './companies.schemas';

const router = Router();
router.use(requireAuth, requireAccountTypes(AccountType.OWNER, AccountType.EMPLOYEE));

// Empresas / Organizaciones
router.get('/', asyncHandler(listMyCompanies));
router.post(
  '/',
  requireAccountTypes(AccountType.OWNER),
  validateBody(createCompanySelfSchema),
  asyncHandler(createMyCompany)
);
router.patch(
  '/:companyId',
  requireAccountTypes(AccountType.OWNER),
  requireCompanyAccess,
  validateBody(updateCompanySchema),
  asyncHandler(updateCompany)
);
router.get(
  '/:companyId/pull-requests',
  requireCompanyAccess,
  asyncHandler(listCompanyPullRequests)
);
router.get(
  '/:companyId/repositories',
  requireCompanyAccess,
  asyncHandler(listCompanyRepositories)
);

// Empleados de una empresa
router.use('/:companyId/employees', employeesRoutes);
router.use('/:companyId/attendance', attendanceRoutes);
router.use('/:companyId/requests', requestsRoutes);
router.use('/:companyId/adhoc-activities', adhocActivitiesRoutes);
router.use('/:companyId/overtime', overtimeRoutes);
router.use('/:companyId/supervisor', supervisorInboxRoutes);
router.use('/:companyId/search', searchRoutes);
router.use('/:companyId/calendar', calendarRoutes);
router.use('/:companyId/blueprints', blueprintsRoutes);
router.use('/:companyId/outbound-webhooks', outboundWebhooksRoutes);
router.get('/:companyId/my-capacity', requireCompanyAccess, asyncHandler(getMyCapacity));
router.get('/:companyId/timesheet', requireCompanyAccess, asyncHandler(getCompanyTimesheet));
router.use('/:companyId/auto-assign', autoAssignRoutes);
router.use('/:companyId/audit-logs', companyAuditRouter);
router.use('/:companyId/notifications', notificationsRoutes);
router.use('/:companyId/inbox', inboxRoutes);
router.use('/:companyId/projects', autopilotRoutes);
router.use('/:companyId/projects', clientPulseRoutes);

// Proyectos dentro de una empresa (roles, detalle y miembros delegados a projectsRoutes)
router.get('/:companyId/projects', requireCompanyAccess, asyncHandler(listProjects));
router.post(
  '/:companyId/projects',
  requireCompanyAccess,
  validateBody(createProjectSchema),
  asyncHandler(createProject)
);
router.patch(
  '/:companyId/projects/:projectId',
  requireCompanyAccess,
  validateBody(updateProjectSchema),
  asyncHandler(updateProject)
);
router.delete('/:companyId/projects/:projectId', requireCompanyAccess, asyncHandler(deleteProject));
router.use('/:companyId/projects', projectsRoutes);
router.use('/:companyId/projects', projectSettingsRoutes);
router.use('/:companyId/projects', automationRoutes);
router.use('/:companyId/projects', backlogImportRoutes);
router.use('/:companyId/projects', areaPathsRoutes);
router.use('/:companyId/projects', sprintsRoutes);
router.use('/:companyId/projects', capacityRoutes);
router.use('/:companyId/projects', wikiRoutes);
router.use('/:companyId/projects', documentsRoutes);
router.use('/:companyId/projects', workItemsRoutes);
router.use('/:companyId/projects', workItemExtrasRoutes);
router.use('/:companyId/projects', budgetRoutes);
router.use('/:companyId/projects', backlogsRoutes);
router.use('/:companyId/projects', reportsRoutes);
router.use('/:companyId/projects', performanceRoutes);
router.use('/:companyId/projects', dependenciesRoutes);
router.use('/:companyId/projects', projectIntegrationsRouter);
router.use('/:companyId/projects', ceremoniesRouter);

export default router;
