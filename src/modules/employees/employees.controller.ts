import { Request, Response } from 'express';
import bcrypt from 'bcryptjs';
import { db } from '../../config/db';
import { AccountType, RoleScope, UserStatus } from '../../constants/enums';
import { buildPaginatedResponse } from '../../utils/pagination';
import { userHasCompanyPermission } from '../../utils/permissions';
import { listEmployeesQuerySchema } from './employees.schemas';
import { logAudit } from '../../utils/auditLogger';
import { AuditSeverity } from '../../constants/enums';
import { invalidateProjectPermissionCache } from '../../middlewares/permission.middleware';

export async function listEmployees(req: Request, res: Response) {
  const { companyId } = req.params;
  const user = req.user!;

  const [canManageEmp, canManageMembers] = await Promise.all([
    userHasCompanyPermission(user.sub, user.account_type, companyId, 'employee.manage'),
    userHasCompanyPermission(user.sub, user.account_type, companyId, 'project.manage_members'),
  ]);
  if (!canManageEmp && !canManageMembers) {
    // Also allow delegated Project Admins who need to add company employees to their projects
    const adminRes = await db.query(
      `SELECT 1
       FROM (
         SELECT ura.user_id, ura.resource_id AS project_id, ura.role_id
         FROM user_role_assignments ura
         WHERE ura.user_id = $1 AND ura.resource_type = 'PROJECT'
         UNION
         SELECT tmra.user_id, t.project_id, tmra.role_id
         FROM team_member_role_assignments tmra
         JOIN teams t ON t.id = tmra.team_id
         WHERE tmra.user_id = $1
         UNION
         SELECT tm.user_id, t.project_id, t.role_id
         FROM team_members tm
         JOIN teams t ON t.id = tm.team_id
         WHERE tm.user_id = $1 AND t.role_id IS NOT NULL
       ) assigned_roles
       JOIN roles r ON r.id = assigned_roles.role_id
       JOIN projects p ON p.id = assigned_roles.project_id
       WHERE p.company_id = $2
         AND LOWER(r.name) IN ('project admin', 'project administrators')
       LIMIT 1`,
      [user.sub, companyId]
    );
    if (adminRes.rows.length === 0) {
      return res.status(403).json({
        message: 'Acceso denegado: no tienes permiso para listar los empleados de la empresa.',
      });
    }
  }

  const parsed = listEmployeesQuerySchema.safeParse(req.query);
  if (!parsed.success) {
    return res.status(400).json({
      message: 'Parámetros de consulta inválidos.',
      errors: parsed.error.flatten().fieldErrors,
    });
  }

  const { page, limit, search, access_level, status } = parsed.data;
  const offset = (page - 1) * limit;

  const conditions: string[] = [`u.company_id = $1`, `u.account_type = $2`];
  const values: unknown[] = [companyId, AccountType.EMPLOYEE];
  let idx = 3;

  if (search) {
    conditions.push(`(u.full_name ILIKE $${idx} OR u.email ILIKE $${idx})`);
    values.push(`%${search}%`);
    idx++;
  }
  if (access_level) {
    conditions.push(`u.access_level = $${idx}`);
    values.push(access_level);
    idx++;
  }
  if (status) {
    conditions.push(`u.status = $${idx}`);
    values.push(status);
    idx++;
  }

  const whereClause = conditions.join(' AND ');

  const countRes = await db.query(
    `SELECT COUNT(*)::int AS total FROM users u WHERE ${whereClause}`,
    values
  );

  const { rows } = await db.query(
    `SELECT u.id, u.full_name, u.email, u.access_level, u.status,
            u.phone, u.job_title, u.must_change_password,
            u.last_accessed_at, u.created_at,
            COALESCE(
              (
                SELECT json_agg(
                  json_build_object(
                    'id', effective.id,
                    'name', effective.name,
                    'role_name', effective.role_name
                  )
                  ORDER BY effective.name ASC
                )
                FROM (
                  SELECT DISTINCT ON (membership.project_id)
                         p.id, p.name, r.name AS role_name, membership.created_at
                  FROM (
                    SELECT ura.resource_id AS project_id, ura.role_id, ura.created_at
                    FROM user_role_assignments ura
                    WHERE ura.user_id = u.id AND ura.resource_type = 'PROJECT'
                    UNION ALL
                    SELECT t.project_id, COALESCE(member_role.role_id, t.role_id), tm.created_at
                    FROM team_members tm
                    JOIN teams t ON t.id = tm.team_id
                    LEFT JOIN LATERAL (
                      SELECT tmra.role_id
                      FROM team_member_role_assignments tmra
                      WHERE tmra.team_id = tm.team_id AND tmra.user_id = tm.user_id
                      ORDER BY tmra.created_at DESC
                      LIMIT 1
                    ) member_role ON TRUE
                    WHERE tm.user_id = u.id
                  ) membership
                  JOIN projects p ON p.id = membership.project_id AND p.company_id = u.company_id
                  LEFT JOIN roles r ON r.id = membership.role_id
                  ORDER BY membership.project_id, membership.created_at DESC
                ) effective
              ),
              '[]'::json
            ) AS projects
     FROM users u
     WHERE ${whereClause}
     ORDER BY u.created_at DESC
     LIMIT $${idx} OFFSET $${idx + 1}`,
    [...values, limit, offset]
  );

  return res.json(buildPaginatedResponse(rows, countRes.rows[0].total, page, limit));
}

export async function createEmployee(req: Request, res: Response) {
  const { companyId } = req.params;
  const user = req.user!;

  const allowed = await userHasCompanyPermission(
    user.sub,
    user.account_type,
    companyId,
    'employee.manage'
  );
  if (!allowed) {
    return res.status(403).json({ message: 'No tienes permiso para gestionar empleados.' });
  }

  const { full_name, email: rawEmail, password, access_level, project_ids } = req.body;

  const companyRes = await db.query(
    `SELECT c.id, c.email_domain, u.max_employees,
            (SELECT COUNT(*)::int FROM users e WHERE e.company_id = c.id AND e.account_type = 'EMPLOYEE') AS current_employees
     FROM companies c
     JOIN users u ON u.id = c.owner_id
     WHERE c.id = $1`,
    [companyId]
  );

  if (companyRes.rows.length === 0) {
    return res.status(404).json({ message: 'Empresa no encontrada.' });
  }

  const { email_domain, max_employees, current_employees } = companyRes.rows[0];
  if (current_employees >= max_employees) {
    return res.status(400).json({
      message: `Se alcanzó el límite máximo de ${max_employees} empleado(s) para esta empresa.`,
    });
  }

  const normalizedDomain = String(email_domain).toLowerCase().trim();
  const trimmedInput = String(rawEmail).toLowerCase().trim();
  let finalEmail = trimmedInput;

  if (!trimmedInput.includes('@')) {
    if (!/^[a-z0-9._-]+$/.test(trimmedInput)) {
      return res.status(400).json({
        message: 'El usuario del correo solo puede contener letras, números, puntos, guiones o guion bajo.',
      });
    }
    finalEmail = `${trimmedInput}@${normalizedDomain}`;
  } else {
    const [localPart, domainPart] = trimmedInput.split('@');
    if (!localPart || domainPart !== normalizedDomain) {
      return res.status(400).json({
        message: `El correo institucional debe pertenecer al dominio @${normalizedDomain}.`,
      });
    }
  }

  const passwordHash = await bcrypt.hash(password, 12);
  const client = await db.connect();

  try {
    await client.query('BEGIN');

    const empRes = await client.query(
      `INSERT INTO users (full_name, email, password_hash, account_type, company_id, access_level, must_change_password)
       VALUES ($1, $2, $3, $4, $5, $6, TRUE)
       RETURNING id, full_name, email, access_level, status, created_at`,
      [full_name, finalEmail, passwordHash, AccountType.EMPLOYEE, companyId, access_level]
    );
    const employee = empRes.rows[0];

    const assignments: { project_id: string; role_id: string }[] = Array.isArray(project_ids)
      ? Array.from(
          new Map(project_ids.map((item: { project_id: string; role_id: string }) => [item.project_id, item])).values()
        )
      : [];

    if (assignments.length > 0) {
      const projectIds = assignments.map((item) => item.project_id);
      const roleIds = assignments.map((item) => item.role_id);
      const validation = await client.query(
        `WITH input AS (
           SELECT project_id, role_id
           FROM unnest($1::uuid[], $2::uuid[]) AS assignment(project_id, role_id)
         )
         SELECT
           EXISTS (
             SELECT 1 FROM input i
             WHERE NOT EXISTS (
               SELECT 1 FROM projects p WHERE p.id = i.project_id AND p.company_id = $3
             )
           ) AS invalid_project,
           EXISTS (
             SELECT 1 FROM input i
             WHERE NOT EXISTS (
               SELECT 1 FROM roles r WHERE r.id = i.role_id AND r.scope = $4
             )
           ) AS invalid_role`,
        [projectIds, roleIds, companyId, RoleScope.PROJECT]
      );
      if (validation.rows[0].invalid_project) {
        await client.query('ROLLBACK');
        return res.status(400).json({
          message: 'Uno de los proyectos seleccionados no pertenece a esta empresa.',
        });
      }
      if (validation.rows[0].invalid_role) {
        await client.query('ROLLBACK');
        return res.status(400).json({
          message: 'Uno de los roles seleccionados no es válido para proyectos.',
        });
      }
      await client.query(
        `INSERT INTO user_role_assignments (user_id, role_id, resource_type, resource_id)
         SELECT $1, input.role_id, 'PROJECT', input.project_id
         FROM unnest($2::uuid[], $3::uuid[]) AS input(project_id, role_id)`,
        [employee.id, projectIds, roleIds]
      );
    }

    await client.query('COMMIT');
    for (const projectId of assignments.map((item) => item.project_id)) {
      invalidateProjectPermissionCache(projectId, employee.id);
    }
    return res.status(201).json({
      message: 'Empleado creado correctamente.',
      data: employee,
    });
  } catch (err: any) {
    await client.query('ROLLBACK');
    if (err?.code === '23505') {
      return res.status(409).json({
        message: 'Ya existe un empleado con ese correo institucional en esta empresa.',
      });
    }
    throw err;
  } finally {
    client.release();
  }
}

export async function updateEmployee(req: Request, res: Response) {
  const { companyId, employeeId } = req.params;
  const user = req.user!;

  const allowed = await userHasCompanyPermission(
    user.sub,
    user.account_type,
    companyId,
    'employee.manage'
  );
  if (!allowed) {
    return res.status(403).json({ message: 'No tienes permiso para gestionar empleados.' });
  }

  const {
    full_name,
    email,
    access_level,
    status,
    phone,
    job_title,
    reset_password,
    project_ids,
  } = req.body;
  const client = await db.connect();

  try {
    await client.query('BEGIN');

    const beforeRes = await client.query(
      `SELECT id, full_name, email, access_level, status, phone, job_title, must_change_password
       FROM users
       WHERE id = $1 AND company_id = $2 AND account_type = $3`,
      [employeeId, companyId, AccountType.EMPLOYEE]
    );
    if (beforeRes.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ message: 'Empleado no encontrado en esta empresa.' });
    }

    const before = beforeRes.rows[0];
    let normalizedEmail = before.email;
    if (email !== undefined) {
      const companyRes = await client.query(
        `SELECT email_domain FROM companies WHERE id = $1`,
        [companyId]
      );
      const emailDomain = String(companyRes.rows[0]?.email_domain || '').toLowerCase();
      const candidate = String(email).trim().toLowerCase();
      const domain = candidate.split('@')[1];
      if (!domain || domain !== emailDomain) {
        await client.query('ROLLBACK');
        return res.status(400).json({
          message: `El correo institucional debe pertenecer al dominio @${emailDomain}.`,
        });
      }
      normalizedEmail = candidate;
    }

    const { rows } = await client.query(
      `UPDATE users
       SET full_name = COALESCE($1, full_name),
           access_level = COALESCE($2, access_level),
           status = COALESCE($3, status),
           email = COALESCE($4, email),
           phone = CASE WHEN $5::boolean THEN $6 ELSE phone END,
           job_title = CASE WHEN $7::boolean THEN $8 ELSE job_title END,
           must_change_password = CASE WHEN $9::boolean THEN TRUE ELSE must_change_password END,
           updated_at = NOW()
       WHERE id = $10 AND company_id = $11 AND account_type = $12
       RETURNING id, full_name, email, access_level, status, phone, job_title, must_change_password, updated_at`,
      [
        full_name ?? null,
        access_level ?? null,
        status ?? null,
        normalizedEmail,
        phone !== undefined,
        phone ?? null,
        job_title !== undefined,
        job_title ?? null,
        reset_password === true,
        employeeId,
        companyId,
        AccountType.EMPLOYEE,
      ]
    );

    const affectedProjectIds = new Set<string>();
    if (Array.isArray(project_ids) || status === UserStatus.DISABLED) {
      const currentAssignments = await client.query(
        `SELECT DISTINCT effective.project_id
         FROM (
           SELECT ura.resource_id AS project_id
           FROM user_role_assignments ura
           WHERE ura.user_id = $1 AND ura.resource_type = 'PROJECT'
           UNION
           SELECT t.project_id
           FROM team_members tm
           JOIN teams t ON t.id = tm.team_id
           WHERE tm.user_id = $1
         ) effective
         JOIN projects p ON p.id = effective.project_id
         WHERE p.company_id = $2`,
        [employeeId, companyId]
      );
      for (const assignment of currentAssignments.rows) {
        affectedProjectIds.add(assignment.project_id);
      }
    }

    if (Array.isArray(project_ids)) {
      const assignments: { project_id: string; role_id: string }[] = Array.from(
        new Map(
          project_ids.map((item: { project_id: string; role_id: string }) => [item.project_id, item])
        ).values()
      );
      if (assignments.length > 0) {
        const teamConflicts = await client.query(
          `SELECT DISTINCT t.project_id, t.name AS team_name
           FROM team_members tm
           JOIN teams t ON t.id = tm.team_id
           WHERE tm.user_id = $1 AND t.project_id = ANY($2::uuid[])`,
          [employeeId, assignments.map((item) => item.project_id)]
        );
        if (teamConflicts.rows.length > 0) {
          await client.query('ROLLBACK');
          return res.status(409).json({
            message: 'El empleado ya participa en uno o más proyectos a través de un equipo.',
            conflicts: teamConflicts.rows,
          });
        }
      }
      await client.query(
        `DELETE FROM user_role_assignments
         WHERE user_id = $1 AND resource_type = 'PROJECT'
           AND resource_id IN (
             SELECT id FROM projects WHERE company_id = $2
           )`,
        [employeeId, companyId]
      );
      if (assignments.length > 0) {
        const projectIds = assignments.map((item) => item.project_id);
        const roleIds = assignments.map((item) => item.role_id);
        const validation = await client.query(
          `WITH input AS (
             SELECT project_id, role_id
             FROM unnest($1::uuid[], $2::uuid[]) AS assignment(project_id, role_id)
           )
           SELECT
             EXISTS (
               SELECT 1 FROM input i
               WHERE NOT EXISTS (
                 SELECT 1 FROM projects p WHERE p.id = i.project_id AND p.company_id = $3
               )
             ) AS invalid_project,
             EXISTS (
               SELECT 1 FROM input i
               WHERE NOT EXISTS (
                 SELECT 1 FROM roles r WHERE r.id = i.role_id AND r.scope = $4
               )
             ) AS invalid_role`,
          [projectIds, roleIds, companyId, RoleScope.PROJECT]
        );
        if (validation.rows[0].invalid_project || validation.rows[0].invalid_role) {
          await client.query('ROLLBACK');
          return res.status(400).json({ message: 'Proyecto o rol de proyecto inválido.' });
        }
        await client.query(
          `INSERT INTO user_role_assignments (user_id, role_id, resource_type, resource_id)
           SELECT $1, input.role_id, 'PROJECT', input.project_id
           FROM unnest($2::uuid[], $3::uuid[]) AS input(project_id, role_id)`,
          [employeeId, projectIds, roleIds]
        );
        for (const projectId of projectIds) affectedProjectIds.add(projectId);
      }
    }

    if (status === UserStatus.DISABLED) {
      await client.query(`UPDATE refresh_tokens SET revoked = TRUE WHERE user_id = $1`, [
        employeeId,
      ]);
    }

    await client.query('COMMIT');
    for (const affectedProjectId of affectedProjectIds) {
      invalidateProjectPermissionCache(affectedProjectId, employeeId);
    }
    await logAudit(db, req, {
      companyId,
      actorId: user.sub,
      actorRole: user.account_type,
      actorEmail: user.email,
      action: 'EMPLOYEE_UPDATED',
      entityType: 'USER',
      entityId: employeeId,
      before,
      after: rows[0],
      severity: AuditSeverity.INFO,
      metadata: { reset_password: reset_password === true, project_ids: project_ids || undefined },
    });
    return res.json({ message: 'Empleado actualizado correctamente.', data: rows[0] });
  } catch (err: any) {
    await client.query('ROLLBACK');
    if (err?.code === '23505') {
      return res.status(409).json({ message: 'Ya existe un usuario con ese correo institucional.' });
    }
    throw err;
  } finally {
    client.release();
  }
}
