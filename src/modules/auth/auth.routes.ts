import { Router } from 'express';
import rateLimit from 'express-rate-limit';
import {
  login,
  adminLogin,
  logout,
  me,
  refresh,
  requestPasswordReset,
  changeMyPassword,
} from './auth.controller';
import { requireAuth } from '../../middlewares/auth.middleware';
import { validateBody } from '../../middlewares/validate.middleware';
import { asyncHandler } from '../../utils/asyncHandler';
import {
  loginSchema,
  adminLoginSchema,
  requestPasswordResetSchema,
  changePasswordSchema,
} from './auth.schemas';

const adminLoginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 10,
  message: { message: 'Demasiados intentos en acceso administrativo. Intenta en 15 minutos.' },
});

const router = Router();
router.post('/login', validateBody(loginSchema), asyncHandler(login));
router.post('/admin/login', adminLoginLimiter, validateBody(adminLoginSchema), asyncHandler(adminLogin));
router.post('/refresh', asyncHandler(refresh));
router.post('/logout', asyncHandler(logout));
router.post('/request-password-reset', validateBody(requestPasswordResetSchema), asyncHandler(requestPasswordReset));
router.get('/me', requireAuth, asyncHandler(me));
router.post('/change-password', requireAuth, validateBody(changePasswordSchema), asyncHandler(changeMyPassword));
export default router;
