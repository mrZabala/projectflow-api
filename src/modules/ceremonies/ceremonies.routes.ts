import { Router } from 'express';
import { requireAuth, requireAccountTypes } from '../../middlewares/auth.middleware';
import { requireCompanyAccess } from '../../middlewares/tenant.middleware';
import { requireProjectPermission } from '../../middlewares/permission.middleware';
import { AccountType } from '../../constants/enums';
import { asyncHandler } from '../../utils/asyncHandler';
import {
  listCeremonies,
  createCeremony,
  updateCeremony,
  updateCeremonyStatus,
  deleteCeremony,
} from './ceremonies.controller';

export const ceremoniesRouter = Router({ mergeParams: true });
ceremoniesRouter.use(
  requireAuth,
  requireAccountTypes(AccountType.OWNER, AccountType.EMPLOYEE),
  requireCompanyAccess
);

ceremoniesRouter.get('/:projectId/ceremonies', requireProjectPermission('ceremony.view'), asyncHandler(listCeremonies));
ceremoniesRouter.post('/:projectId/ceremonies', requireProjectPermission('ceremony.manage'), asyncHandler(createCeremony));
ceremoniesRouter.patch('/:projectId/ceremonies/:ceremonyId', requireProjectPermission('ceremony.manage'), asyncHandler(updateCeremony));
ceremoniesRouter.patch('/:projectId/ceremonies/:ceremonyId/status', requireProjectPermission('ceremony.manage'), asyncHandler(updateCeremonyStatus));
ceremoniesRouter.delete('/:projectId/ceremonies/:ceremonyId', requireProjectPermission('ceremony.manage'), asyncHandler(deleteCeremony));
