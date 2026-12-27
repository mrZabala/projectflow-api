import { Router } from 'express';
import {
  listNotifications,
  markNotificationRead,
  markAllNotificationsRead,
  streamNotifications,
  getNotificationChannels,
  upsertNotificationChannels,
} from './notifications.controller';
import { requireAuth, requireAccountTypes } from '../../middlewares/auth.middleware';
import { requireCompanyAccess } from '../../middlewares/tenant.middleware';
import { AccountType } from '../../constants/enums';
import { asyncHandler } from '../../utils/asyncHandler';

const router = Router({ mergeParams: true });
router.use(
  requireAuth,
  requireAccountTypes(AccountType.OWNER, AccountType.EMPLOYEE),
  requireCompanyAccess
);

router.get('/stream', streamNotifications);
router.get('/channels', asyncHandler(getNotificationChannels));
router.put('/channels', requireAccountTypes(AccountType.OWNER), asyncHandler(upsertNotificationChannels));
router.get('/', asyncHandler(listNotifications));
router.post('/read-all', asyncHandler(markAllNotificationsRead));
router.patch('/:notificationId/read', asyncHandler(markNotificationRead));

export default router;
