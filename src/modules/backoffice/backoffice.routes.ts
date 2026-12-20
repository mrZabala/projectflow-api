import { Router } from 'express';
import {
  listOwners,
  createOwner,
  updateOwner,
  toggleOwnerStatus,
  deleteOwner,
  createCompanyForOwner,
  listCompanies,
  listPasswordResets,
  resolvePasswordReset,
} from './backoffice.controller';
import { requireAuth, requireAccountTypes } from '../../middlewares/auth.middleware';
import { validateBody } from '../../middlewares/validate.middleware';
import { AccountType } from '../../constants/enums';
import { asyncHandler } from '../../utils/asyncHandler';
import { backofficeAuditRouter } from '../audit/audit.routes';
import {
  createOwnerSchema,
  updateOwnerSchema,
  ownerStatusSchema,
  createCompanySchema,
  resolveResetSchema,
} from './backoffice.schemas';

const router = Router();
router.use(requireAuth, requireAccountTypes(AccountType.SUPER_ADMIN));

router.get('/owners', asyncHandler(listOwners));
router.post('/owners', validateBody(createOwnerSchema), asyncHandler(createOwner));
router.patch('/owners/:ownerId', validateBody(updateOwnerSchema), asyncHandler(updateOwner));
router.patch('/owners/:ownerId/status', validateBody(ownerStatusSchema), asyncHandler(toggleOwnerStatus));
router.delete('/owners/:ownerId', asyncHandler(deleteOwner));
router.post('/owners/:ownerId/companies', validateBody(createCompanySchema), asyncHandler(createCompanyForOwner));

router.get('/companies', asyncHandler(listCompanies));
router.get('/password-resets', asyncHandler(listPasswordResets));
router.post('/password-resets/:requestId/resolve', validateBody(resolveResetSchema), asyncHandler(resolvePasswordReset));
router.use('/audit-logs', backofficeAuditRouter);

export default router;
