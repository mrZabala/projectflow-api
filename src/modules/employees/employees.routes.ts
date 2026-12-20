import { Router } from 'express';
import { listEmployees, createEmployee, updateEmployee } from './employees.controller';
import { requireAuth, requireAccountTypes } from '../../middlewares/auth.middleware';
import { requireCompanyAccess } from '../../middlewares/tenant.middleware';
import { validateBody } from '../../middlewares/validate.middleware';
import { AccountType } from '../../constants/enums';
import { asyncHandler } from '../../utils/asyncHandler';
import { createEmployeeSchema, updateEmployeeSchema } from './employees.schemas';

const router = Router({ mergeParams: true });
router.use(
  requireAuth,
  requireAccountTypes(AccountType.OWNER, AccountType.EMPLOYEE),
  requireCompanyAccess
);

router.get('/', asyncHandler(listEmployees));
router.post('/', validateBody(createEmployeeSchema), asyncHandler(createEmployee));
router.patch('/:employeeId', validateBody(updateEmployeeSchema), asyncHandler(updateEmployee));

export default router;
