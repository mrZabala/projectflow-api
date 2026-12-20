import { Router } from 'express';
import {
  listCompanyAuditLogs,
  exportCompanyAuditLogs,
  listBackofficeAuditLogs,
  exportBackofficeAuditLogs,
} from './audit.controller';
import { requireAuth, requireAccountTypes } from '../../middlewares/auth.middleware';
import { requireCompanyAccess } from '../../middlewares/tenant.middleware';
import { AccountType } from '../../constants/enums';
import { asyncHandler } from '../../utils/asyncHandler';

export const companyAuditRouter = Router({ mergeParams: true });
companyAuditRouter.use(
  requireAuth,
  requireAccountTypes(AccountType.OWNER, AccountType.EMPLOYEE),
  requireCompanyAccess
);
companyAuditRouter.get('/', asyncHandler(listCompanyAuditLogs));
companyAuditRouter.get('/export', asyncHandler(exportCompanyAuditLogs));

export const backofficeAuditRouter = Router();
backofficeAuditRouter.use(requireAuth, requireAccountTypes(AccountType.SUPER_ADMIN));
backofficeAuditRouter.get('/', asyncHandler(listBackofficeAuditLogs));
backofficeAuditRouter.get('/export', asyncHandler(exportBackofficeAuditLogs));
