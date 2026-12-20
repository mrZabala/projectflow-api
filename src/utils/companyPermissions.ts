import { AccountType } from '../constants/enums';
import { userHasCompanyPermission } from './permissions';

export async function canManageCompanyPeople(
  userId: string,
  accountType: AccountType,
  companyId: string
): Promise<boolean> {
  const permissions = await Promise.all([
    userHasCompanyPermission(userId, accountType, companyId, 'company.edit'),
    userHasCompanyPermission(userId, accountType, companyId, 'employee.manage'),
    userHasCompanyPermission(userId, accountType, companyId, 'project.manage_members'),
  ]);
  return permissions.some(Boolean);
}
