import { Request, Response } from 'express';
import { db } from '../../config/db';
import { AccountType, AuditSeverity, RoleScope } from '../../constants/enums';
import { buildPaginatedResponse } from '../../utils/pagination';
import { userCanManageProjectMembers } from '../../utils/permissions';
import { invalidateProjectPermissionCache } from '../../middlewares/permission.middleware';
import { logAudit } from '../../utils/auditLogger';
import { listMembersQuerySchema } from './projects.schemas';

async function verifyProjectInCompany(projectId: string, companyId: string) {
  const { rows } = await db.query(
    `SELECT id, company_id, name, slug, description, process_template, methodology, visibility, status, created_at
     FROM projects
     WHERE id = $1 AND company_id = $2`,
    [projectId, companyId]
  );
  return rows[0] || null;
}

export async function listProjectRoles(_req: Request, res: Response) {
  const { rows } = await db.query(
    `SELECT id, name, scope FROM roles WHERE scope = $1 AND project_id IS NULL ORDER BY
       CASE name
         WHEN 'Project Admin' THEN 1
         WHEN 'Developer' THEN 2
         WHEN 'Reader' THEN 3
         WHEN 'Stakeholder' THEN 4
         ELSE 5
       END, name ASC`,
    [RoleScope.PROJECT]
  );
  return res.json({ data: rows });
}

export async function getProjectDetail(req: Request, res: Response) {
  const { companyId, projectId } = req.params;
  const project = await verifyProjectInCompany(projectId, companyId);
  if (!project) {
    return res.status(404).json({ message: 'Proyecto no encontrado en esta empresa.' });
  }
  const countRes = await db.query(
    `SELECT COUNT(DISTINCT member_id)::int AS members_count
     FROM (
       SELECT user_id AS member_id
       FROM user_role_assignments
       WHERE resource_type = 'PROJECT' AND resource_id = $1
       UNION
       SELECT tm.user_id AS member_id
       FROM team_members tm
       JOIN teams t ON t.id = tm.team_id
       WHERE t.project_id = $1
     ) effective_members`,
    [projectId]
  );
  return res.json({ data: { ...project, members_count: countRes.rows[0].members_count } });
}

export async function listProjectMembers(req: Request, res: Response) {
  const { companyId, projectId } = req.params;
  const user = req.user!;
  const project = await verifyProjectInCompany(projectId, companyId);
  if (!project) {
    return res.status(404).json({ message: 'Proyecto no encontrado en esta empresa.' });
  }

  if (user.account_type === AccountType.EMPLOYEE) {
    const memberCheck = await db.query(
      `SELECT 1 FROM user_role_assignments
       WHERE user_id = $1 AND resource_type = 'PROJECT' AND resource_id = $2
       UNION ALL
       SELECT 1 FROM team_members tm
       JOIN teams t ON t.id = tm.team_id
       WHERE tm.user_id = $1 AND t.project_id = $2
       LIMIT 1`,
      [user.sub, projectId]
    );
    if (memberCheck.rows.length === 0) {
      return res.status(403).json({
        message: 'Acceso denegado: no perteneces a este proyecto.',
      });
    }
  }

  const parsed = listMembersQuerySchema.safeParse(req.query);
  if (!parsed.success) {
    return res.status(400).json({
      message: 'Parámetros de consulta inválidos.',
      errors: parsed.error.flatten().fieldErrors,
    });
  }

  const { page, limit, search, role_id } = parsed.data;
  const offset = (page - 1) * limit;

  const conditions: string[] = [];
  const values: unknown[] = [projectId, companyId];
  let idx = values.length + 1;

  if (search) {
    conditions.push(`(effective_members.full_name ILIKE $${idx} OR effective_members.email ILIKE $${idx})`);
    values.push(`%${search}%`);
    idx++;
  }
  if (role_id) {
    conditions.push(`effective_members.role_id = $${idx}`);
    values.push(role_id);
    idx++;
  }

  const whereClause = conditions.join(' AND ');
  const effectiveMembersCte = `
    WITH direct_roles AS (
      SELECT DISTINCT ON (ura.user_id)
             ura.user_id, ura.role_id, r.name AS role_name, ura.created_at
      FROM user_role_assignments ura
      JOIN roles r ON r.id = ura.role_id
      WHERE ura.resource_type = 'PROJECT' AND ura.resource_id = $1
      ORDER BY ura.user_id, ura.created_at DESC
    ),
    team_roles AS (
      SELECT DISTINCT ON (tm.user_id)
             tm.user_id, t.id AS team_id, t.name AS team_name,
             COALESCE(member_role.role_id, t.role_id) AS role_id,
             r.name AS role_name, tm.created_at
      FROM team_members tm
      JOIN teams t ON t.id = tm.team_id AND t.project_id = $1
      LEFT JOIN LATERAL (
        SELECT tmra.role_id
        FROM team_member_role_assignments tmra
        WHERE tmra.team_id = tm.team_id AND tmra.user_id = tm.user_id
        ORDER BY tmra.created_at DESC
        LIMIT 1
      ) member_role ON TRUE
      LEFT JOIN roles r ON r.id = COALESCE(member_role.role_id, t.role_id)
      ORDER BY tm.user_id, tm.is_admin DESC, tm.created_at DESC, t.name
    ),
    effective_members AS (
      SELECT u.id, u.id AS user_id, u.full_name, u.email, u.access_level, u.status,
             COALESCE(direct.role_id, team.role_id) AS role_id,
             COALESCE(direct.role_name, team.role_name, 'Team member') AS role_name,
             CASE WHEN team.team_id IS NOT NULL THEN 'TEAM' ELSE 'INDIVIDUAL' END AS access_source,
             team.team_id, team.team_name,
             CASE WHEN team.team_id IS NOT NULL THEN team.created_at ELSE direct.created_at END AS assigned_at
      FROM users u
      LEFT JOIN direct_roles direct ON direct.user_id = u.id
      LEFT JOIN team_roles team ON team.user_id = u.id
      WHERE (direct.user_id IS NOT NULL OR team.user_id IS NOT NULL)
        AND (u.company_id = $2 OR u.id = (SELECT owner_id FROM companies WHERE id = $2))
    )
  `;

  const [countRes, membersRes] = await Promise.all([
    db.query(
      `${effectiveMembersCte}
       SELECT COUNT(*)::int AS total
       FROM effective_members
       ${whereClause ? `WHERE ${whereClause}` : ''}`,
      values
    ),
    db.query(
      `${effectiveMembersCte}
       SELECT user_id, full_name, email, access_level, status, role_id, role_name,
              access_source, team_id, team_name, assigned_at
       FROM effective_members
       ${whereClause ? `WHERE ${whereClause}` : ''}
       ORDER BY assigned_at DESC, full_name ASC
       LIMIT $${idx} OFFSET $${idx + 1}`,
      [...values, limit, offset]
    ),
  ]);

  return res.json(
    buildPaginatedResponse(membersRes.rows, countRes.rows[0].total, page, limit)
  );
}

export async function addProjectMember(req: Request, res: Response) {
  const { companyId, projectId } = req.params;
  const user = req.user!;

  const project = await verifyProjectInCompany(projectId, companyId);
  if (!project) {
    return res.status(404).json({ message: 'Proyecto no encontrado en esta empresa.' });
  }

  const allowed = await userCanManageProjectMembers(
    user.sub,
    user.account_type,
    companyId,
    projectId
  );
  if (!allowed) {
    return res.status(403).json({ message: 'No tienes permiso para gestionar miembros de este proyecto.' });
  }

  const { user_id, role_id } = req.body;

  // Validate tenant isolation: target user must belong to this company (or be its owner)
  const targetUserRes = await db.query(
    `SELECT u.id
     FROM users u
     WHERE u.id = $1
       AND (
         (u.account_type = $2 AND u.company_id = $3)
         OR (u.account_type = $4 AND u.id = (SELECT owner_id FROM companies WHERE id = $3))
       )`,
    [user_id, AccountType.EMPLOYEE, companyId, AccountType.OWNER]
  );

  if (targetUserRes.rows.length === 0) {
    return res.status(404).json({
      message: 'El usuario seleccionado no pertenece a esta empresa.',
    });
  }

  const teamMembership = await db.query(
    `SELECT t.name
     FROM team_members tm
     JOIN teams t ON t.id = tm.team_id
     WHERE tm.user_id = $1 AND t.project_id = $2
     ORDER BY tm.is_admin DESC, t.name
     LIMIT 1`,
    [user_id, projectId]
  );
  if (teamMembership.rows[0]) {
    return res.status(409).json({
      message: `Este usuario ya pertenece a este proyecto a través del equipo "${teamMembership.rows[0].name}". No puede agregarse individualmente.`,
    });
  }

  const roleCheck = await db.query(
    `SELECT id, name FROM roles WHERE id = $1 AND scope = $2`,
    [role_id, RoleScope.PROJECT]
  );
  if (roleCheck.rows.length === 0) {
    return res.status(400).json({ message: 'El rol seleccionado no es válido para proyectos.' });
  }

  const dupCheck = await db.query(
    `SELECT id FROM user_role_assignments
     WHERE user_id = $1 AND resource_type = 'PROJECT' AND resource_id = $2`,
    [user_id, projectId]
  );
  if (dupCheck.rows.length > 0) {
    return res.status(409).json({
      message: 'Este usuario ya es miembro del proyecto.',
    });
  }

  const { rows } = await db.query(
    `INSERT INTO user_role_assignments (user_id, role_id, resource_type, resource_id)
     VALUES ($1, $2, 'PROJECT', $3)
     RETURNING id, user_id, role_id, resource_type, resource_id, created_at`,
    [user_id, role_id, projectId]
  );

  invalidateProjectPermissionCache(projectId, user_id);
  return res.status(201).json({
    message: 'Miembro asignado al proyecto correctamente.',
    data: { ...rows[0], role_name: roleCheck.rows[0].name },
  });
}

export async function updateProjectMember(req: Request, res: Response) {
  const { companyId, projectId, userId } = req.params;
  const user = req.user!;

  const project = await verifyProjectInCompany(projectId, companyId);
  if (!project) {
    return res.status(404).json({ message: 'Proyecto no encontrado en esta empresa.' });
  }

  const allowed = await userCanManageProjectMembers(
    user.sub,
    user.account_type,
    companyId,
    projectId
  );
  if (!allowed) {
    return res.status(403).json({ message: 'No tienes permiso para cambiar roles en este proyecto.' });
  }

  const { role_id } = req.body;
  const roleCheck = await db.query(
    `SELECT id, name FROM roles WHERE id = $1 AND scope = $2`,
    [role_id, RoleScope.PROJECT]
  );
  if (roleCheck.rows.length === 0) {
    return res.status(400).json({ message: 'El rol seleccionado no es válido para proyectos.' });
  }

  const { rows } = await db.query(
    `UPDATE user_role_assignments
     SET role_id = $1
     WHERE user_id = $2 AND resource_type = 'PROJECT' AND resource_id = $3
     RETURNING id, user_id, role_id`,
    [role_id, userId, projectId]
  );

  if (rows.length === 0) {
    return res.status(404).json({ message: 'El miembro no está asignado a este proyecto.' });
  }

  await logAudit(db, req, {
    action: 'MEMBER_ROLE_CHANGED',
    entityType: 'USER',
    entityId: userId,
    severity: AuditSeverity.WARNING,
    after: { role_id, role_name: roleCheck.rows[0].name },
    metadata: { entity_label: `Miembro → ${roleCheck.rows[0].name}` },
  });

  invalidateProjectPermissionCache(projectId, userId);
  return res.json({
    message: 'Rol del miembro actualizado correctamente.',
    data: { ...rows[0], role_name: roleCheck.rows[0].name },
  });
}

export async function removeProjectMember(req: Request, res: Response) {
  const { companyId, projectId, userId } = req.params;
  const user = req.user!;

  const project = await verifyProjectInCompany(projectId, companyId);
  if (!project) {
    return res.status(404).json({ message: 'Proyecto no encontrado en esta empresa.' });
  }

  const allowed = await userCanManageProjectMembers(
    user.sub,
    user.account_type,
    companyId,
    projectId
  );
  if (!allowed) {
    return res.status(403).json({ message: 'No tienes permiso para quitar miembros de este proyecto.' });
  }

  const { rowCount } = await db.query(
    `DELETE FROM user_role_assignments
     WHERE user_id = $1 AND resource_type = 'PROJECT' AND resource_id = $2`,
    [userId, projectId]
  );

  if (!rowCount) {
    return res.status(404).json({ message: 'El miembro no está asignado a este proyecto.' });
  }

  invalidateProjectPermissionCache(projectId, userId);
  return res.json({ message: 'Miembro removido del proyecto correctamente.' });
}
