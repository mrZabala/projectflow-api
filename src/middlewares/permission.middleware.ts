import { Request, Response, NextFunction } from 'express';
import { db } from '../config/db';
import { AccessLevel, AccountType, PermissionEffect } from '../constants/enums';

export const BASIC_ONLY_PERMISSIONS = new Set<string>([
  'board.configure',
  'sprint.manage',
  'backlog.reorder',
  'project.edit',
  'project.delete',
  'project.manage_visibility',
  'project.manage_teams',
  'project.manage_permissions',
  'workitem.move_state',
  'workitem.delete',
]);

const PROJECT_PERMISSION_CACHE_TTL_MS = 45_000;
const MAX_PROJECT_PERMISSION_CACHE_ENTRIES = 10_000;
const projectPermissionCache = new Map<string, { allowed: boolean; expiresAt: number }>();

export function invalidateProjectPermissionCache(projectId: string, userId?: string) {
  for (const key of projectPermissionCache.keys()) {
    const [cachedProjectId, cachedUserId] = key.split(':', 2);
    if (cachedProjectId === projectId && (!userId || cachedUserId === userId)) {
      projectPermissionCache.delete(key);
    }
  }
}

export async function evaluateProjectPermission(
  userId: string,
  accountType: AccountType,
  accessLevel: AccessLevel,
  companyId: string,
  projectId: string,
  permissionCode: string
): Promise<boolean> {
  // 1. OWNER (already verified to own companyId via requireCompanyAccess) -> allow always
  if (accountType === AccountType.SUPER_ADMIN) return true;
  if (accountType === AccountType.OWNER) {
    const { rows } = await db.query(
      `SELECT 1 FROM companies WHERE id = $1 AND owner_id = $2`,
      [companyId, userId]
    );
    return rows.length > 0;
  }

  // 2. STAKEHOLDER cannot exercise BASIC-only permissions
  if (accessLevel === AccessLevel.STAKEHOLDER && BASIC_ONLY_PERMISSIONS.has(permissionCode)) {
    return false;
  }

  const cacheKey = `${projectId}:${userId}:${companyId}:${permissionCode}`;
  const cached = projectPermissionCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) return cached.allowed;
  if (cached) projectPermissionCache.delete(cacheKey);

  // 3. Collect all ALLOW / DENY effects for this user in this project:
  //    - Direct assignments in user_role_assignments (preferring project-scoped role override of same name if present)
  //    - Team memberships in team_members -> teams.role_id (where team belongs to projectId)
  const { rows } = await db.query(
    `WITH user_roles AS (
       SELECT COALESCE(pr.id, r.id) AS effective_role_id
       FROM user_role_assignments ura
       JOIN roles r ON r.id = ura.role_id
       LEFT JOIN roles pr
         ON pr.project_id = $2
        AND LOWER(pr.name) = LOWER(r.name)
       WHERE ura.user_id = $1
         AND ura.resource_type = 'PROJECT'
         AND ura.resource_id = $2

       UNION

       SELECT COALESCE(pr.id, r.id) AS effective_role_id
       FROM team_members tm
       JOIN teams t ON t.id = tm.team_id
       JOIN roles r ON r.id = t.role_id
       LEFT JOIN roles pr
         ON pr.project_id = $2
        AND LOWER(pr.name) = LOWER(r.name)
       WHERE tm.user_id = $1
         AND t.project_id = $2

       UNION

       SELECT COALESCE(pr.id, r.id) AS effective_role_id
       FROM team_member_role_assignments tmra
       JOIN team_members tm ON tm.team_id = tmra.team_id AND tm.user_id = tmra.user_id
       JOIN teams t ON t.id = tm.team_id
       JOIN roles r ON r.id = tmra.role_id
       LEFT JOIN roles pr
         ON pr.project_id = $2
        AND LOWER(pr.name) = LOWER(r.name)
       WHERE tm.user_id = $1
         AND t.project_id = $2
     )
     SELECT DISTINCT rp.effect
     FROM user_roles ur
     JOIN role_permissions rp ON rp.role_id = ur.effective_role_id
     JOIN permissions p ON p.id = rp.permission_id
     WHERE p.code = $3`,
    [userId, projectId, permissionCode]
  );

  // 4. Golden rule: any DENY -> deny; no ALLOW (Not set) -> deny; otherwise allow
  const allowed =
    rows.length > 0 &&
    !rows.some((r) => r.effect === PermissionEffect.DENY) &&
    rows.some((r) => r.effect === PermissionEffect.ALLOW);

  if (projectPermissionCache.size >= MAX_PROJECT_PERMISSION_CACHE_ENTRIES) {
    const oldestKey = projectPermissionCache.keys().next().value;
    if (oldestKey) projectPermissionCache.delete(oldestKey);
  }
  projectPermissionCache.set(cacheKey, {
    allowed,
    expiresAt: Date.now() + PROJECT_PERMISSION_CACHE_TTL_MS,
  });
  return allowed;
}

export function requireProjectPermission(permissionCode: string) {
  return async (req: Request, res: Response, next: NextFunction) => {
    try {
      const user = req.user;
      const { companyId, projectId } = req.params;

      if (!user) return res.status(401).json({ message: 'No autenticado.' });
      if (!companyId || !projectId) {
        return res.status(400).json({ message: 'Faltan identificadores de empresa o proyecto.' });
      }

      const projCheck = await db.query(
        `SELECT 1 FROM projects WHERE id = $1 AND company_id = $2`,
        [projectId, companyId]
      );
      if (projCheck.rows.length === 0) {
        return res.status(404).json({ message: 'Proyecto no encontrado en esta empresa.' });
      }

      const allowed = await evaluateProjectPermission(
        user.sub,
        user.account_type,
        user.access_level,
        companyId,
        projectId,
        permissionCode
      );

      if (!allowed) {
        return res.status(403).json({
          message: `Acceso denegado: no cuentas con el permiso "${permissionCode}" en este proyecto.`,
        });
      }

      return next();
    } catch (err) {
      return next(err);
    }
  };
}
