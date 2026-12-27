import { Request, Response, NextFunction } from 'express';
import { AuthPayload, verifyAccessToken } from '../utils/jwt';
import { AccountType } from '../constants/enums';

declare global {
  namespace Express {
    interface Request {
      user?: AuthPayload;
    }
  }
}

const ALLOWED_WHEN_PASSWORD_EXPIRED = [
  '/api/auth/change-password',
  '/api/auth/me',
  '/api/auth/logout',
  '/api/auth/refresh',
];

export function requireAuth(req: Request, res: Response, next: NextFunction) {
  const authHeader = req.headers.authorization;
  if (!authHeader?.startsWith('Bearer ')) {
    return res.status(401).json({ message: 'No autenticado. Token faltante.' });
  }

  try {
    const token = authHeader.split(' ')[1];
    req.user = verifyAccessToken(token);

    if (
      req.user.must_change_password &&
      !ALLOWED_WHEN_PASSWORD_EXPIRED.some((p) => req.originalUrl.startsWith(p))
    ) {
      return res.status(403).json({
        code: 'PASSWORD_CHANGE_REQUIRED',
        message: 'Debes actualizar tu contraseña antes de acceder al sistema.',
      });
    }

    next();
  } catch {
    return res.status(401).json({ message: 'Sesión expirada o token inválido.' });
  }
}

export function requireAccountTypes(...allowed: AccountType[]) {
  return (req: Request, res: Response, next: NextFunction) => {
    if (!req.user || !allowed.includes(req.user.account_type)) {
      return res.status(403).json({ message: 'No tienes permiso para acceder a este recurso.' });
    }
    next();
  };
}
