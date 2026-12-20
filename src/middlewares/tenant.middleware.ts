import { Request, Response, NextFunction } from 'express';
import { db } from '../config/db';
import { AccountType } from '../constants/enums';

export async function requireCompanyAccess(req: Request, res: Response, next: NextFunction) {
  const user = req.user;
  const targetCompanyId = req.params.companyId;

  if (!user) return res.status(401).json({ message: 'No autenticado.' });
  if (user.account_type === AccountType.SUPER_ADMIN) return next();

  if (user.account_type === AccountType.EMPLOYEE) {
    if (user.company_id !== targetCompanyId) {
      return res.status(403).json({ message: 'Acceso denegado: no perteneces a esta empresa.' });
    }
    return next();
  }

  if (user.account_type === AccountType.OWNER) {
    try {
      const { rows } = await db.query(
        'SELECT id FROM companies WHERE id = $1 AND owner_id = $2',
        [targetCompanyId, user.sub]
      );
      if (rows.length === 0) {
        return res.status(403).json({ message: 'Acceso denegado: esta empresa no te pertenece.' });
      }
      return next();
    } catch (err) {
      return next(err);
    }
  }

  return res.status(403).json({ message: 'Acceso denegado.' });
}
