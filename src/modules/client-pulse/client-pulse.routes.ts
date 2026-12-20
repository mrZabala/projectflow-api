import { Router } from 'express';
import { requireAuth,requireAccountTypes } from '../../middlewares/auth.middleware';
import { requireCompanyAccess } from '../../middlewares/tenant.middleware';
import { requireProjectPermission } from '../../middlewares/permission.middleware';
import { AccountType } from '../../constants/enums';
import { asyncHandler } from '../../utils/asyncHandler';
import { createPulseLink,listPulseLinks,revokePulseLink,renewPulseLinkToken } from './client-pulse.controller';
import { validateBody } from '../../middlewares/validate.middleware';
import { z } from 'zod';
const router=Router({mergeParams:true});
router.use(requireAuth,requireAccountTypes(AccountType.OWNER,AccountType.EMPLOYEE),requireCompanyAccess);
const createPulseLinkSchema=z.object({
 label:z.string().trim().min(1).max(120),
 expires_at:z.string().datetime().refine((value)=>Date.parse(value)>Date.now(),'La fecha de expiración debe ser futura.'),
});
router.post('/:projectId/pulse-links',requireProjectPermission('project.edit'),validateBody(createPulseLinkSchema),asyncHandler(createPulseLink));
router.get('/:projectId/pulse-links',requireProjectPermission('project.view'),asyncHandler(listPulseLinks));
router.post('/:projectId/pulse-links/:linkId/token',requireProjectPermission('project.edit'),asyncHandler(renewPulseLinkToken));
router.delete('/:projectId/pulse-links/:linkId',requireProjectPermission('project.edit'),asyncHandler(revokePulseLink));
export default router;
