import { Router } from 'express';
import { AccountType } from '../../constants/enums';
import { requireAuth, requireAccountTypes } from '../../middlewares/auth.middleware';
import { requireCompanyAccess } from '../../middlewares/tenant.middleware';
import { asyncHandler } from '../../utils/asyncHandler';
import { listCalendarEvents } from './calendar.controller';

const router = Router({ mergeParams: true });
router.use(
  requireAuth,
  requireAccountTypes(AccountType.OWNER, AccountType.EMPLOYEE),
  requireCompanyAccess
);
router.get('/', asyncHandler(listCalendarEvents));

export default router;
