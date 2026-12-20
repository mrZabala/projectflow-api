import { Router, Request, Response, NextFunction } from 'express';
import multer from 'multer';
import {
  previewBacklogImport,
  confirmBacklogImport,
  downloadBacklogTemplate,
} from './backlog-import.controller';
import { requireAuth, requireAccountTypes } from '../../middlewares/auth.middleware';
import { requireCompanyAccess } from '../../middlewares/tenant.middleware';
import { requireProjectPermission } from '../../middlewares/permission.middleware';
import { validateBody } from '../../middlewares/validate.middleware';
import { AccountType } from '../../constants/enums';
import { asyncHandler } from '../../utils/asyncHandler';
import { confirmImportSchema } from './backlog-import.schemas';

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 5 * 1024 * 1024 }, // 5 MB
});

function handleSingleUpload(req: Request, res: Response, next: NextFunction) {
  upload.single('file')(req, res, (err: any) => {
    if (!err) return next();
    if (err instanceof multer.MulterError && err.code === 'LIMIT_FILE_SIZE') {
      return res.status(400).json({ message: 'El archivo excede el tamaño máximo de 5 MB.' });
    }
    return res.status(400).json({ message: err?.message || 'Error al subir el archivo.' });
  });
}

const router = Router({ mergeParams: true });
router.use(
  requireAuth,
  requireAccountTypes(AccountType.OWNER, AccountType.EMPLOYEE),
  requireCompanyAccess
);

router.post(
  '/:projectId/backlog/import/preview',
  requireProjectPermission('workitem.create'),
  handleSingleUpload,
  asyncHandler(previewBacklogImport)
);

router.post(
  '/:projectId/backlog/import/confirm',
  requireProjectPermission('workitem.create'),
  validateBody(confirmImportSchema),
  asyncHandler(confirmBacklogImport)
);

router.get(
  '/:projectId/backlog/import/template',
  requireProjectPermission('workitem.create'),
  asyncHandler(downloadBacklogTemplate)
);

export default router;
