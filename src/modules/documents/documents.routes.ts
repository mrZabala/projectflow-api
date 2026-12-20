import { Router, Request, Response, NextFunction } from 'express';
import multer from 'multer';
import { requireAuth, requireAccountTypes } from '../../middlewares/auth.middleware';
import { requireCompanyAccess } from '../../middlewares/tenant.middleware';
import { requireProjectPermission } from '../../middlewares/permission.middleware';
import { AccountType } from '../../constants/enums';
import { asyncHandler } from '../../utils/asyncHandler';
import {
  deleteProjectDocument,
  downloadProjectDocument,
  listProjectDocuments,
  uploadProjectDocument,
} from './documents.controller';

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 15 * 1024 * 1024 } });

function handleDocumentUpload(req: Request, res: Response, next: NextFunction) {
  upload.single('file')(req, res, (error: unknown) => {
    if (!error) return next();
    if (error instanceof multer.MulterError && error.code === 'LIMIT_FILE_SIZE') {
      return res.status(400).json({ message: 'El archivo excede el máximo de 15 MB.' });
    }
    return next(error);
  });
}

const router = Router({ mergeParams: true });
router.use(
  requireAuth,
  requireAccountTypes(AccountType.OWNER, AccountType.EMPLOYEE),
  requireCompanyAccess
);

router.get('/:projectId/documents', requireProjectPermission('project.view'), asyncHandler(listProjectDocuments));
router.post(
  '/:projectId/documents',
  requireProjectPermission('workitem.edit'),
  handleDocumentUpload,
  asyncHandler(uploadProjectDocument)
);
router.get('/:projectId/documents/:documentId/download', requireProjectPermission('project.view'), asyncHandler(downloadProjectDocument));
router.delete('/:projectId/documents/:documentId', requireProjectPermission('workitem.edit'), asyncHandler(deleteProjectDocument));

export default router;
