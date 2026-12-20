import { Request, Response } from 'express';
import { db } from '../../config/db';
import {
  AccessLevel,
  AccountType,
  AuditSeverity,
  PermissionEffect,
  PermissionState,
  RoleScope,
} from '../../constants/enums';
import { buildPaginatedResponse, paginationQuerySchema } from '../../utils/pagination';
import {
  BASIC_ONLY_PERMISSIONS,
  invalidateProjectPermissionCache,
} from '../../middlewares/permission.middleware';
import { logAudit } from '../../utils/auditLogger';

const DISPLAY_GROUP_NAMES: Record<string, string> = {
  'project admin': 'Project Administrators',
  contributor: 'Contributors',
  reader: 'Readers',
  stakeholder: 'Stakeholders',
};

const GROUP_DESCRIPTIONS: Record<string, string> = {
  'project admin': 'Administradores con control completo sobre la configuración, equipos y permisos del proyecto.',
  contributor: 'Miembros que crean, editan y gestionan Work Items y backlog del proyecto.',
  reader: 'Miembros con acceso de solo lectura a la información del proyecto.',
  stakeholder: 'Colaboradores externos o de negocio con capacidades limitadas por licencia.',
};

const GRANULAR_CODES = [
  'project.view',
  'project.edit',
  'project.delete',
  'project.manage_visibility',
  'project.manage_teams',
  'project.manage_permissions',
  'report.view_performance',
  'workitem.create',
  'workitem.edit',
  'workitem.delete',
  'workitem.move_state',
  'backlog.reorder',
  'sprint.manage',
  'board.configure',
];

/**
 * Lazily ensures a project has its own isolated copy of the 4 system PROJECT roles
 * so editing permissions inside one project never leaks into other projects or tenants.
 */
async function ensureProjectGroups(projectId: string) {
  await db.query(
    `WITH inserted_roles AS (
       INSERT INTO roles (name, scope, is_system, project_id, description)
       SELECT template.name, template.scope, TRUE, $1,
              CASE LOWER(template.name)
                WHEN 'project admin' THEN $2
                WHEN 'contributor' THEN $3
                WHEN 'reader' THEN $4
                WHEN 'stakeholder' THEN $5
                ELSE NULL
              END
       FROM roles template
       WHERE template.project_id IS NULL AND template.scope = $6
       ON CONFLICT (project_id, LOWER(name)) WHERE project_id IS NOT NULL DO NOTHING
       RETURNING id, name
     )
     INSERT INTO role_permissions (role_id, permission_id, effect)
     SELECT inserted.id, template_permissions.permission_id, template_permissions.effect
     FROM inserted_roles inserted
     JOIN roles template
       ON template.project_id IS NULL
      AND template.scope = $6
      AND LOWER(template.name) = LOWER(inserted.name)
     JOIN role_permissions template_permissions ON template_permissions.role_id = template.id
     ON CONFLICT (role_id, permission_id) DO NOTHING`,
    [
      projectId,
      GROUP_DESCRIPTIONS['project admin'],
      GROUP_DESCRIPTIONS.contributor,
      GROUP_DESCRIPTIONS.reader,
      GROUP_DESCRIPTIONS.stakeholder,
      RoleScope.PROJECT,
    ]
  );
}

async function getProjectAdminRoleId(projectId: string): Promise<string> {
  await ensureProjectGroups(projectId);
  const { rows } = await db.query(
    `SELECT id FROM roles
     WHERE project_id = $1 AND LOWER(name) = 'project admin'
     LIMIT 1`,
    [projectId]
  );
  if (rows[0]?.id) return rows[0].id;
  const fallback = await db.query(
    `SELECT id FROM roles WHERE project_id IS NULL AND LOWER(name) = 'project admin' LIMIT 1`
  );
  return fallback.rows[0].id;
}

// ---------- EFFECTIVE MY PERMISSIONS (single-query evaluation) ----------
export async function getMyProjectPermissions(req: Request, res: Response) {
  const { companyId, projectId } = req.params;
  const user = req.user!;
  const map: Record<string, boolean> = {};
  const list: string[] = [];

  if (user.account_type === AccountType.OWNER || user.account_type === AccountType.SUPER_ADMIN) {
    let ownsCompany = user.account_type === AccountType.SUPER_ADMIN;
    if (!ownsCompany) {
      const ownRes = await db.query(
        `SELECT 1 FROM companies WHERE id = $1 AND owner_id = $2 LIMIT 1`,
        [companyId, user.sub]
      );
      ownsCompany = ownRes.rows.length > 0;
    }
    for (const code of GRANULAR_CODES) {
      map[code] = ownsCompany;
      if (ownsCompany) list.push(code);
    }
    return res.json({
      role_name: user.account_type,
      access_level: user.access_level,
      permissions: list,
      data: map,
    });
  }

  // Single SQL query returning effective DENY/ALLOW aggregates + primary project role name
  const { rows } = await db.query<{
    code: string;
    has_deny: boolean;
    has_allow: boolean;
    role_name: string | null;
  }>(
    `WITH user_roles AS (
       SELECT COALESCE(pr.id, r.id) AS effective_role_id, r.name AS base_name, ura.created_at
       FROM user_role_assignments ura
       JOIN roles r ON r.id = ura.role_id
       LEFT JOIN roles pr
         ON pr.project_id = $2
        AND LOWER(pr.name) = LOWER(r.name)
       WHERE ura.user_id = $1
         AND ura.resource_type = 'PROJECT'
         AND ura.resource_id = $2

       UNION ALL

       SELECT COALESCE(pr.id, r.id) AS effective_role_id, r.name AS base_name, tm.created_at
       FROM team_members tm
       JOIN teams t ON t.id = tm.team_id
       JOIN roles r ON r.id = t.role_id
       LEFT JOIN roles pr
         ON pr.project_id = $2
        AND LOWER(pr.name) = LOWER(r.name)
       WHERE tm.user_id = $1
         AND t.project_id = $2

       UNION ALL

       SELECT COALESCE(pr.id, r.id) AS effective_role_id, r.name AS base_name, tmra.created_at
       FROM team_member_role_assignments tmra
       JOIN team_members tm ON tm.team_id = tmra.team_id AND tm.user_id = tmra.user_id
       JOIN teams t ON t.id = tm.team_id
       JOIN roles r ON r.id = tmra.role_id
       LEFT JOIN roles pr
         ON pr.project_id = $2
        AND LOWER(pr.name) = LOWER(r.name)
       WHERE tm.user_id = $1
         AND t.project_id = $2
     ),
     primary_role AS (
       SELECT base_name FROM user_roles ORDER BY created_at DESC LIMIT 1
     )
     SELECT p.code,
            COALESCE(BOOL_OR(rp.effect = $4), FALSE) AS has_deny,
            COALESCE(BOOL_OR(rp.effect = $5), FALSE) AS has_allow,
            (SELECT base_name FROM primary_role) AS role_name
     FROM unnest($3::text[]) AS target(code)
     JOIN permissions p ON p.code = target.code
     LEFT JOIN user_roles ur ON TRUE
     LEFT JOIN role_permissions rp
       ON rp.role_id = ur.effective_role_id
      AND rp.permission_id = p.id
     GROUP BY p.code`,
    [user.sub, projectId, GRANULAR_CODES, PermissionEffect.DENY, PermissionEffect.ALLOW]
  );

  const byCode = new Map(rows.map((r) => [r.code, r]));
  const isStakeholder = user.access_level === AccessLevel.STAKEHOLDER;
  const roleName = rows[0]?.role_name || null;

  for (const code of GRANULAR_CODES) {
    const rec = byCode.get(code);
    const allowed =
      !(isStakeholder && BASIC_ONLY_PERMISSIONS.has(code)) &&
      Boolean(rec && !rec.has_deny && rec.has_allow);
    map[code] = allowed;
    if (allowed) list.push(code);
  }

  return res.json({
    role_name: roleName,
    access_level: user.access_level,
    permissions: list,
    data: map,
  });
}

// ---------- PROJECT ADMINISTRATORS ----------
export async function listProjectAdmins(req: Request, res: Response) {
  const { companyId, projectId } = req.params;
  const { rows } = await db.query(
    `WITH admin_assignments AS (
       SELECT ura.user_id, ura.created_at, ura.role_id
       FROM user_role_assignments ura
       WHERE ura.resource_type = 'PROJECT' AND ura.resource_id = $1
       UNION ALL
       SELECT tmra.user_id, tmra.created_at, tmra.role_id
       FROM team_member_role_assignments tmra
       JOIN teams t ON t.id = tmra.team_id
       WHERE t.project_id = $1
     )
     SELECT DISTINCT ON (u.id)
            u.id, u.full_name, u.email, u.access_level, u.status,
            admin_assignments.created_at AS assigned_at
     FROM admin_assignments
     JOIN roles r ON r.id = admin_assignments.role_id
     JOIN users u ON u.id = admin_assignments.user_id
     WHERE LOWER(r.name) = 'project admin'
       AND (u.company_id = $2 OR u.id = (SELECT owner_id FROM companies WHERE id = $2))
     ORDER BY u.id, admin_assignments.created_at DESC`,
    [projectId, companyId]
  );
  return res.json({ data: rows });
}

export async function addProjectAdmin(req: Request, res: Response) {
  const { companyId, projectId } = req.params;
  const { user_id } = req.body;

  const targetRes = await db.query(
    `SELECT id, full_name, email FROM users
     WHERE id = $1
       AND (
         (account_type = $2 AND company_id = $3)
         OR (account_type = $4 AND id = (SELECT owner_id FROM companies WHERE id = $3))
       )`,
    [user_id, AccountType.EMPLOYEE, companyId, AccountType.OWNER]
  );
  if (targetRes.rows.length === 0) {
    return res.status(404).json({ message: 'El usuario no pertenece a esta empresa.' });
  }

  const adminRoleId = await getProjectAdminRoleId(projectId);

  const client = await db.connect();
  try {
    await client.query('BEGIN');
    // Check if already a member of the project
    const existing = await client.query(
      `SELECT ura.id, ura.role_id, LOWER(r.name) AS role_name, NULL::uuid AS team_id
       FROM user_role_assignments ura
       JOIN roles r ON r.id = ura.role_id
       WHERE ura.user_id = $1 AND ura.resource_type = 'PROJECT' AND ura.resource_id = $2
       UNION ALL
       SELECT NULL::uuid AS id, tmra.role_id, LOWER(r.name) AS role_name, tmra.team_id
       FROM team_member_role_assignments tmra
       JOIN teams t ON t.id = tmra.team_id
       JOIN roles r ON r.id = tmra.role_id
       WHERE tmra.user_id = $1 AND t.project_id = $2`,
      [user_id, projectId]
    );

    if (existing.rows.some((r) => r.role_name === 'project admin')) {
      await client.query('ROLLBACK');
      return res.status(409).json({ message: 'Este usuario ya es administrador del proyecto.' });
    }

    const teamMembership = await client.query(
      `SELECT team_id FROM team_members tm
       JOIN teams t ON t.id = tm.team_id
       WHERE tm.user_id = $1 AND t.project_id = $2`,
      [user_id, projectId]
    );
    if (teamMembership.rows.length > 0) {
      await client.query(
        `INSERT INTO team_member_role_assignments (team_id, user_id, role_id)
         SELECT tm.team_id, tm.user_id, $1
         FROM team_members tm
         JOIN teams t ON t.id = tm.team_id
         WHERE tm.user_id = $2 AND t.project_id = $3
         ON CONFLICT (team_id, user_id, role_id) DO NOTHING`,
        [adminRoleId, user_id, projectId]
      );
    } else if (existing.rows.length > 0) {
      await client.query(
        `UPDATE user_role_assignments SET role_id = $1 WHERE id = $2`,
        [adminRoleId, existing.rows[0].id]
      );
    } else {
      await client.query(
        `INSERT INTO user_role_assignments (user_id, role_id, resource_type, resource_id)
         VALUES ($1, $2, 'PROJECT', $3)`,
        [user_id, adminRoleId, projectId]
      );
    }

    await client.query('COMMIT');
    invalidateProjectPermissionCache(projectId, user_id);
    await logAudit(db, req, {
      action: 'PROJECT_ADMIN_ADDED',
      entityType: 'USER',
      entityId: user_id,
      severity: AuditSeverity.WARNING,
      after: { role: 'Project Admin', user_id },
      metadata: { entity_label: targetRes.rows[0]?.full_name || user_id },
    });
    return res.status(201).json({
      message: 'Administrador asignado al proyecto correctamente.',
      data: targetRes.rows[0],
    });
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

export async function removeProjectAdmin(req: Request, res: Response) {
  const { projectId, userId } = req.params;
  const [directResult, teamResult] = await Promise.all([
    db.query(
    `DELETE FROM user_role_assignments ura
     USING roles r
     WHERE ura.role_id = r.id
       AND ura.user_id = $1
       AND ura.resource_type = 'PROJECT'
       AND ura.resource_id = $2
       AND LOWER(r.name) = 'project admin'`,
      [userId, projectId]
    ),
    db.query(
      `DELETE FROM team_member_role_assignments tmra
       USING teams t, roles r
       WHERE tmra.team_id = t.id AND tmra.role_id = r.id
         AND tmra.user_id = $1 AND t.project_id = $2
         AND LOWER(r.name) = 'project admin'`,
      [userId, projectId]
    ),
  ]);

  if (!directResult.rowCount && !teamResult.rowCount) {
    return res.status(404).json({ message: 'Este usuario no es administrador del proyecto.' });
  }
  invalidateProjectPermissionCache(projectId, userId);
  return res.json({ message: 'Administrador removido del proyecto correctamente.' });
}

// ---------- TEAMS ----------
export async function listTeams(req: Request, res: Response) {
  const { projectId } = req.params;
  const { page, limit, search } = paginationQuerySchema.parse(req.query);
  const offset = (page - 1) * limit;
  const pattern = `%${search}%`;

  const countRes = await db.query(
    `SELECT COUNT(*)::int AS total FROM teams
     WHERE project_id = $1 AND (name ILIKE $2 OR COALESCE(description, '') ILIKE $2)`,
    [projectId, pattern]
  );

  const { rows } = await db.query(
    `SELECT t.id, t.project_id, t.name, t.description, t.is_default, t.role_id, t.work_mode, t.created_at,
            r.name AS role_name,
            (SELECT COUNT(*)::int FROM team_members tm WHERE tm.team_id = t.id) AS members_count,
            (SELECT COUNT(*)::int FROM team_members tm WHERE tm.team_id = t.id AND tm.is_admin = TRUE) AS admins_count,
            COALESCE(
              (
                SELECT json_agg(
                  json_build_object(
                    'id', u.id,
                    'full_name', u.full_name,
                    'email', u.email,
                    'is_admin', tm.is_admin
                  )
                  ORDER BY tm.is_admin DESC, u.full_name ASC
                )
                FROM team_members tm
                JOIN users u ON u.id = tm.user_id
                WHERE tm.team_id = t.id
              ),
              '[]'::json
            ) AS members
     FROM teams t
     LEFT JOIN roles r ON r.id = t.role_id
     WHERE t.project_id = $1 AND (t.name ILIKE $2 OR COALESCE(t.description, '') ILIKE $2)
     ORDER BY t.is_default DESC, t.created_at DESC
     LIMIT $3 OFFSET $4`,
    [projectId, pattern, limit, offset]
  );

  return res.json(buildPaginatedResponse(rows, countRes.rows[0].total, page, limit));
}

export async function createTeam(req: Request, res: Response) {
  const { companyId, projectId } = req.params;
  const {
    name,
    description,
    member_ids,
    admin_ids,
    add_admins_as_members,
    role_id,
    work_mode,
    consolidate_duplicates,
  } = req.body;
  if (
    new Set<string>(member_ids || []).size !== (member_ids || []).length ||
    new Set<string>(admin_ids || []).size !== (admin_ids || []).length
  ) {
    return res.status(409).json({ message: 'No repitas un usuario dentro del equipo.' });
  }

  const client = await db.connect();
  try {
    await client.query('BEGIN');

    let resolvedRoleId: string | null = role_id || null;
    if (resolvedRoleId) {
      const roleCheck = await client.query(
        `SELECT id FROM roles
         WHERE id = $1 AND scope IN ('PROJECT', 'TEAM')
           AND (project_id IS NULL OR project_id = $2)`,
        [resolvedRoleId, projectId]
      );
      if (roleCheck.rows.length === 0) {
        await client.query('ROLLBACK');
        return res.status(400).json({ message: 'El grupo de permisos seleccionado no es válido.' });
      }
    }

    const teamRes = await client.query(
      `INSERT INTO teams (project_id, name, description, role_id, work_mode)
       VALUES ($1, $2, $3, $4, $5)
       RETURNING id, project_id, name, description, is_default, role_id, work_mode, created_at`,
      [projectId, name, description || null, resolvedRoleId, work_mode || null]
    );
    const team = teamRes.rows[0];

    const adminSet = new Set<string>(admin_ids || []);
    const allUserIds = new Set<string>([...(member_ids || [])]);
    if (add_admins_as_members) {
      for (const aid of adminSet) allUserIds.add(aid);
    }

    if (allUserIds.size > 0) {
      const idList = Array.from(allUserIds);
      const validUsersRes = await client.query(
        `SELECT id FROM users
         WHERE id = ANY($1::uuid[])
           AND (
             (account_type = $2 AND company_id = $3)
             OR (account_type = $4 AND id = (SELECT owner_id FROM companies WHERE id = $3))
           )`,
        [idList, AccountType.EMPLOYEE, companyId, AccountType.OWNER]
      );

      if (validUsersRes.rows.length !== idList.length) {
        await client.query('ROLLBACK');
        return res.status(400).json({
          message: 'Uno o más usuarios seleccionados no pertenecen a esta empresa.',
        });
      }

      const individualMembers = await client.query(
        `SELECT DISTINCT u.id AS user_id, u.full_name AS name, u.email
         FROM user_role_assignments ura
         JOIN users u ON u.id = ura.user_id
         WHERE ura.resource_type = 'PROJECT' AND ura.resource_id = $1
           AND ura.user_id = ANY($2::uuid[])
         ORDER BY u.full_name`,
        [projectId, idList]
      );
      if (individualMembers.rows.length > 0 && !consolidate_duplicates) {
        await client.query('ROLLBACK');
        return res.status(409).json({
          message: 'Confirma la consolidación de los miembros individuales dentro de este equipo.',
          conflicts: individualMembers.rows.map((row) => ({
            ...row,
            source: 'INDIVIDUAL',
          })),
        });
      }

      await client.query(
        `INSERT INTO team_members (team_id, user_id, is_admin)
         SELECT $1, member.user_id, member.user_id = ANY($3::uuid[])
         FROM unnest($2::uuid[]) AS member(user_id)
         ON CONFLICT (team_id, user_id) DO UPDATE SET is_admin = EXCLUDED.is_admin`,
        [team.id, idList, Array.from(adminSet)]
      );
      if (consolidate_duplicates && individualMembers.rows.length > 0) {
        const individualIds = individualMembers.rows.map((member) => member.user_id);
        await client.query(
          `INSERT INTO team_member_role_assignments (team_id, user_id, role_id, created_at)
           SELECT $1, ura.user_id, ura.role_id, ura.created_at
           FROM user_role_assignments ura
           WHERE ura.resource_type = 'PROJECT' AND ura.resource_id = $2
             AND ura.user_id = ANY($3::uuid[])
           ON CONFLICT (team_id, user_id, role_id) DO NOTHING`,
          [team.id, projectId, individualIds]
        );
        await client.query(
          `DELETE FROM user_role_assignments
           WHERE resource_type = 'PROJECT' AND resource_id = $1
             AND user_id = ANY($2::uuid[])`,
          [projectId, individualIds]
        );
      }
    }

    await client.query('COMMIT');
    invalidateProjectPermissionCache(projectId);
    await logAudit(db, req, {
      action: 'TEAM_CREATED',
      entityType: 'TEAM',
      entityId: team.id,
      after: { name: team.name },
      metadata: { entity_label: team.name },
    });
    return res.status(201).json({
      message: 'Equipo creado correctamente.',
      data: team,
    });
  } catch (err: any) {
    await client.query('ROLLBACK');
    if (err?.code === '23505') {
      return res.status(409).json({ message: 'Ya existe un equipo con ese nombre en este proyecto.' });
    }
    throw err;
  } finally {
    client.release();
  }
}

export async function updateTeam(req: Request, res: Response) {
  const { projectId, teamId } = req.params;
  const { name, description, role_id, work_mode } = req.body;

  if (role_id) {
    const roleCheck = await db.query(
      `SELECT id FROM roles
       WHERE id = $1 AND scope IN ('PROJECT', 'TEAM')
         AND (project_id IS NULL OR project_id = $2)`,
      [role_id, projectId]
    );
    if (roleCheck.rows.length === 0) {
      return res.status(400).json({ message: 'El grupo de permisos seleccionado no es válido.' });
    }
  }

  try {
    const { rows } = await db.query(
      `UPDATE teams
       SET name = COALESCE($1, name),
           description = CASE WHEN $2::boolean THEN $3 ELSE description END,
           role_id = CASE WHEN $4::boolean THEN $5 ELSE role_id END,
           work_mode = CASE WHEN $6::boolean THEN $7 ELSE work_mode END
       WHERE id = $8 AND project_id = $9
       RETURNING id, project_id, name, description, is_default, role_id, work_mode, created_at`,
      [
        name ?? null,
        description !== undefined,
        description ?? null,
        role_id !== undefined,
        role_id ?? null,
        work_mode !== undefined,
        work_mode ?? null,
        teamId,
        projectId,
      ]
    );
    if (rows.length === 0) {
      return res.status(404).json({ message: 'Equipo no encontrado en este proyecto.' });
    }
    invalidateProjectPermissionCache(projectId);
    return res.json({ message: 'Equipo actualizado correctamente.', data: rows[0] });
  } catch (err: any) {
    if (err?.code === '23505') {
      return res.status(409).json({ message: 'Ya existe un equipo con ese nombre en este proyecto.' });
    }
    throw err;
  }
}

export async function deleteTeam(req: Request, res: Response) {
  const { projectId, teamId } = req.params;
  const { rowCount } = await db.query(
    `DELETE FROM teams WHERE id = $1 AND project_id = $2`,
    [teamId, projectId]
  );
  if (!rowCount) {
    return res.status(404).json({ message: 'Equipo no encontrado en este proyecto.' });
  }
  invalidateProjectPermissionCache(projectId);
  return res.json({ message: 'Equipo eliminado correctamente.' });
}

// ---------- GROUPS & PERMISSIONS MATRIX ----------
export async function listProjectGroups(req: Request, res: Response) {
  const { projectId } = req.params;
  await ensureProjectGroups(projectId);

  const rolesRes = await db.query(
    `SELECT r.id, r.name, r.description, r.scope, r.is_system,
            (
              SELECT COUNT(DISTINCT ura.user_id)::int
              FROM (
                SELECT ura.user_id, ura.role_id
                FROM user_role_assignments ura
                WHERE ura.resource_type = 'PROJECT' AND ura.resource_id = $1
                UNION
                SELECT tmra.user_id, tmra.role_id
                FROM team_member_role_assignments tmra
                JOIN teams assigned_team ON assigned_team.id = tmra.team_id
                WHERE assigned_team.project_id = $1
                UNION
                SELECT tm.user_id, t.role_id
                FROM team_members tm
                JOIN teams t ON t.id = tm.team_id
                WHERE t.project_id = $1 AND t.role_id IS NOT NULL
              ) assigned_roles
              JOIN roles ar ON ar.id = assigned_roles.role_id
              WHERE LOWER(ar.name) = LOWER(r.name)
            ) AS members_count
     FROM roles r
     WHERE r.project_id = $1
     ORDER BY
       CASE LOWER(r.name)
         WHEN 'project admin' THEN 1
         WHEN 'contributor' THEN 2
         WHEN 'reader' THEN 3
         WHEN 'stakeholder' THEN 4
         ELSE 5
       END, r.name ASC`,
    [projectId]
  );

  const groups = rolesRes.rows.map((r) => ({
    id: r.id,
    name: r.name,
    display_name: DISPLAY_GROUP_NAMES[r.name.toLowerCase()] || r.name,
    description: r.description,
    scope: r.scope,
    is_system: r.is_system,
    kind: 'GROUP' as const,
    members_count: r.members_count,
  }));

  const teamsRes = await db.query(
    `SELECT t.id, t.name, t.description, t.role_id,
            r.name AS role_name,
            (SELECT COUNT(*)::int FROM team_members tm WHERE tm.team_id = t.id) AS members_count
     FROM teams t
     LEFT JOIN roles r ON r.id = t.role_id
     WHERE t.project_id = $1
     ORDER BY t.name ASC`,
    [projectId]
  );

  const teamGroups = teamsRes.rows.map((t) => ({
    id: t.role_id || t.id,
    team_id: t.id,
    name: t.name,
    display_name: t.name,
    description: t.description || (t.role_name ? `Hereda permisos de ${DISPLAY_GROUP_NAMES[t.role_name.toLowerCase()] || t.role_name}` : 'Equipo del proyecto'),
    scope: 'TEAM',
    is_system: false,
    kind: 'TEAM' as const,
    role_id: t.role_id,
    members_count: t.members_count,
  }));

  return res.json({ data: [...groups, ...teamGroups] });
}

export async function getGroupPermissions(req: Request, res: Response) {
  const { projectId, roleId } = req.params;
  await ensureProjectGroups(projectId);

  const roleCheck = await db.query(
    `SELECT id, name, description FROM roles WHERE id = $1 AND project_id = $2`,
    [roleId, projectId]
  );
  if (roleCheck.rows.length === 0) {
    return res.status(404).json({ message: 'Grupo no encontrado en este proyecto.' });
  }

  const { rows } = await db.query(
    `SELECT p.id, p.code, p.label, p.description, p.category, p.requires_basic,
            COALESCE(rp.effect, $1) AS effect
     FROM permissions p
     LEFT JOIN role_permissions rp
       ON rp.permission_id = p.id AND rp.role_id = $2
     WHERE p.code = ANY($3::text[])
     ORDER BY
       CASE p.category WHEN 'General' THEN 1 WHEN 'Boards' THEN 2 ELSE 3 END,
       array_position($3::text[], p.code)`,
    [PermissionState.NOT_SET, roleId, GRANULAR_CODES]
  );

  const grouped: Record<string, typeof rows> = { General: [], Boards: [] };
  for (const row of rows) {
    const cat = row.category === 'Boards' ? 'Boards' : 'General';
    grouped[cat].push(row);
  }

  return res.json({
    data: {
      group: {
        ...roleCheck.rows[0],
        display_name: DISPLAY_GROUP_NAMES[roleCheck.rows[0].name.toLowerCase()] || roleCheck.rows[0].name,
      },
      categories: grouped,
      permissions: rows,
    },
  });
}

export async function updateGroupPermissions(req: Request, res: Response) {
  const { projectId, roleId } = req.params;
  const { permissions } = req.body as {
    permissions: { permission_id: string; effect: PermissionState }[];
  };

  const roleCheck = await db.query(
    `SELECT id FROM roles WHERE id = $1 AND project_id = $2`,
    [roleId, projectId]
  );
  if (roleCheck.rows.length === 0) {
    return res.status(404).json({ message: 'Grupo no encontrado en este proyecto.' });
  }

  const client = await db.connect();
  try {
    await client.query('BEGIN');
    const notSetIds = permissions
      .filter((item) => item.effect === PermissionState.NOT_SET)
      .map((item) => item.permission_id);
    const configured = permissions.filter((item) => item.effect !== PermissionState.NOT_SET);
    if (notSetIds.length > 0) {
      await client.query(
        `DELETE FROM role_permissions
         WHERE role_id = $1 AND permission_id = ANY($2::uuid[])`,
        [roleId, notSetIds]
      );
    }
    if (configured.length > 0) {
      await client.query(
        `INSERT INTO role_permissions (role_id, permission_id, effect)
         SELECT $1, input.permission_id, input.effect
         FROM unnest($2::uuid[], $3::text[]) AS input(permission_id, effect)
         ON CONFLICT (role_id, permission_id) DO UPDATE SET effect = EXCLUDED.effect`,
        [
          roleId,
          configured.map((item) => item.permission_id),
          configured.map((item) => item.effect),
        ]
      );
    }
    await client.query('COMMIT');
    invalidateProjectPermissionCache(projectId);
    await logAudit(db, req, {
      action: 'PROJECT_PERMISSION_UPDATED',
      entityType: 'ROLE_PERMISSION',
      entityId: roleId,
      severity: AuditSeverity.CRITICAL,
      after: { updated_permissions_count: permissions.length },
      metadata: { entity_label: `Rol #${roleId.slice(0, 8)}` },
    });
    return res.json({ message: 'Permisos actualizados correctamente.' });
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

export async function getGroupMembers(req: Request, res: Response) {
  const { companyId, projectId, roleId } = req.params;
  const roleCheck = await db.query(
    `SELECT id, name FROM roles WHERE id = $1 AND project_id = $2`,
    [roleId, projectId]
  );
  if (roleCheck.rows.length === 0) {
    return res.status(404).json({ message: 'Grupo no encontrado en este proyecto.' });
  }

  const { rows } = await db.query(
    `WITH assigned_roles AS (
       SELECT ura.user_id, ura.created_at, ura.role_id
       FROM user_role_assignments ura
       WHERE ura.resource_type = 'PROJECT' AND ura.resource_id = $1
       UNION ALL
       SELECT tmra.user_id, tmra.created_at, tmra.role_id
       FROM team_member_role_assignments tmra
       JOIN teams t ON t.id = tmra.team_id
       WHERE t.project_id = $1
       UNION ALL
       SELECT tm.user_id, tm.created_at, t.role_id
       FROM team_members tm
       JOIN teams t ON t.id = tm.team_id
       WHERE t.project_id = $1 AND t.role_id IS NOT NULL
     )
     SELECT DISTINCT ON (u.id)
            u.id, u.full_name, u.email, u.access_level, u.status,
            assigned_roles.created_at AS assigned_at
     FROM assigned_roles
     JOIN roles r ON r.id = assigned_roles.role_id
     JOIN users u ON u.id = assigned_roles.user_id
     WHERE LOWER(r.name) = LOWER($2)
       AND (u.company_id = $3 OR u.id = (SELECT owner_id FROM companies WHERE id = $3))
     ORDER BY u.id, assigned_roles.created_at DESC`,
    [projectId, roleCheck.rows[0].name, companyId]
  );

  return res.json({ data: rows });
}
