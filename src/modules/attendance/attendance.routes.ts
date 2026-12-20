import { Router } from 'express';
import { requireAuth, requireAccountTypes } from '../../middlewares/auth.middleware';
import { requireCompanyAccess } from '../../middlewares/tenant.middleware';
import { AccountType } from '../../constants/enums';
import { asyncHandler } from '../../utils/asyncHandler';
import {
  clockIn,
  clockOut,
  getAttendanceSettings,
  getAttendanceToday,
  listAttendanceHistory,
  recordAttendanceEvent,
  updateAttendanceSettings,
} from './attendance.controller';

const router = Router({ mergeParams: true });
router.use(
  requireAuth,
  requireAccountTypes(AccountType.OWNER, AccountType.EMPLOYEE),
  requireCompanyAccess
);

router.get('/settings', asyncHandler(getAttendanceSettings));
router.put('/settings', asyncHandler(updateAttendanceSettings));
router.get('/today', asyncHandler(getAttendanceToday));
router.get('/history', asyncHandler(listAttendanceHistory));
router.post('/clock-in', asyncHandler(clockIn));
router.post('/event', asyncHandler(recordAttendanceEvent));
router.post('/clock-out', asyncHandler(clockOut));

export default router;
