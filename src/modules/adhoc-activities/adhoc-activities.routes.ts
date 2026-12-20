import { NextFunction, Request, Response, Router } from 'express';
import multer from 'multer';
import { requireAuth, requireAccountTypes } from '../../middlewares/auth.middleware';
import { requireCompanyAccess } from '../../middlewares/tenant.middleware';
import { AccountType } from '../../constants/enums';
import { asyncHandler } from '../../utils/asyncHandler';
import {
  convertAdhocActivityToTask,
  createAdhocActivity,
  downloadAdhocEvidence,
  listAdhocActivities,
  reviewAdhocActivity,
} from './adhoc-activities.controller';

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 15 * 1024 * 1024 } });

function handleEvidenceUpload(req: Request, res: Response, next: NextFunction) {
  upload.single('evidence')(req, res, (error: unknown) => {
    if (!error) return next();
    if (error instanceof multer.MulterError && error.code === 'LIMIT_FILE_SIZE') {
      return res.status(400).json({ message: 'La evidencia excede el máximo de 15 MB.' });
    }
    return res.status(400).json({ message: 'No se pudo procesar la evidencia adjunta.' });
  });
}

const router = Router({ mergeParams: true });
router.use(
  requireAuth,
  requireAccountTypes(AccountType.OWNER, AccountType.EMPLOYEE),
  requireCompanyAccess
);

router.get('/', asyncHandler(listAdhocActivities));
router.post('/', handleEvidenceUpload, asyncHandler(createAdhocActivity));
router.get('/:activityId/evidence', asyncHandler(downloadAdhocEvidence));
router.patch('/:activityId/review', asyncHandler(reviewAdhocActivity));
router.post('/:activityId/convert-to-task', asyncHandler(convertAdhocActivityToTask));

export default router;
