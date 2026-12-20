import { db } from '../config/db';
import { AccountType, PermissionEffect } from '../constants/enums';

export async function userHasCompanyPermission(
  userId: string,
  accountType: AccountType,
  companyId: string,
  permissionCode: string
): Promise<boolean> {
  if (accountType === AccountType.OWNER || accountType === AccountType.SUPER_ADMIN) {
    return true;
  }

  const { rows } = await db.query(
    `SELECT rp.effect
     FROM user_role_assignments ura
     JOIN role_permissions rp ON rp.role_id = ura.role_id
     JOIN permissions p ON p.id = rp.permission_id
     WHERE ura.user_id = $1
       AND ura.resource_type = 'COMPANY'
       AND ura.resource_id = $2
       AND p.code = $3`,
    [userId, companyId, permissionCode]
  );

  if (rows.length === 0) return false;
  if (rows.some((r) => r.effect === PermissionEffect.DENY)) return false;
  return rows.some((r) => r.effect === PermissionEffect.ALLOW);
}

export async function userCanManageProjectMembers(
  userId: string,
  accountType: AccountType,
  companyId: string,
  projectId: string
): Promise<boolean> {
  if (accountType === AccountType.OWNER || accountType === AccountType.SUPER_ADMIN) {
    return true;
  }

  const hasPerm = await userHasCompanyPermission(
    userId,
    accountType,
    companyId,
    'project.manage_members'
  );
  if (hasPerm) return true;

  const { rows } = await db.query(
    `WITH project_roles AS (
       SELECT ura.role_id
       FROM user_role_assignments ura
       WHERE ura.user_id = $1 AND ura.resource_type = 'PROJECT' AND ura.resource_id = $2
       UNION
       SELECT t.role_id
       FROM team_members tm
       JOIN teams t ON t.id = tm.team_id
       WHERE tm.user_id = $1 AND t.project_id = $2 AND t.role_id IS NOT NULL
       UNION
       SELECT tmra.role_id
       FROM team_member_role_assignments tmra
       JOIN teams t ON t.id = tmra.team_id
       WHERE tmra.user_id = $1 AND t.project_id = $2
     )
     SELECT 1 FROM project_roles pr
     JOIN roles r ON r.id = pr.role_id
     WHERE LOWER(r.name) = 'project admin'
     LIMIT 1`,
    [userId, projectId]
  );

  return rows.length > 0;
}
