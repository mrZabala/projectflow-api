import { Request, Response } from 'express';
import { db } from '../../config/db';
import { AccountType, ProjectStatus } from '../../constants/enums';
import { buildPaginatedResponse } from '../../utils/pagination';
import { userHasCompanyPermission } from '../../utils/permissions';
import { evaluateProjectPermission } from '../../middlewares/permission.middleware';
import { listProjectsQuerySchema } from './companies.schemas';

export async function listMyCompanies(req: Request, res: Response) {
  const user = req.user!;

  if (user.account_type === AccountType.OWNER) {
    const { rows } = await db.query(
      `SELECT c.id, c.name, c.slug, c.email_domain, c.description, c.status, c.created_at, c.updated_at,
              (SELECT COUNT(*)::int FROM projects p WHERE p.company_id = c.id) AS projects_count,
              (SELECT COUNT(*)::int FROM users u WHERE u.company_id = c.id AND u.account_type = 'EMPLOYEE') AS employees_count
       FROM companies c
       WHERE c.owner_id = $1
       ORDER BY c.created_at ASC`,
      [user.sub]
    );
    return res.json({ data: rows });
  }

  if (!user.company_id) {
    return res.json({ data: [] });
  }

  const { rows } = await db.query(
    `SELECT c.id, c.name, c.slug, c.email_domain, c.description, c.status, c.created_at, c.updated_at,
            (SELECT COUNT(*)::int FROM projects p WHERE p.company_id = c.id) AS projects_count,
            (SELECT COUNT(*)::int FROM users u WHERE u.company_id = c.id AND u.account_type = 'EMPLOYEE') AS employees_count
     FROM companies c
     WHERE c.id = $1`,
    [user.company_id]
  );

  return res.json({ data: rows });
}

export async function createMyCompany(req: Request, res: Response) {
  const ownerId = req.user!.sub;
  const { name, slug, email_domain, description } = req.body;

  const ownerRes = await db.query(
    `SELECT max_companies, (SELECT COUNT(*)::int FROM companies WHERE owner_id = $1) AS current_companies
     FROM users WHERE id = $1 AND account_type = $2`,
    [ownerId, AccountType.OWNER]
  );

  if (ownerRes.rows.length === 0) {
    return res.status(404).json({ message: 'Dueño no encontrado.' });
  }

  const { max_companies, current_companies } = ownerRes.rows[0];
  if (current_companies >= max_companies) {
    return res.status(400).json({
      message: `Ya alcanzaste tu límite máximo de ${max_companies} empresa(s).`,
    });
  }

  try {
    const { rows } = await db.query(
      `INSERT INTO companies (owner_id, name, slug, email_domain, description)
       VALUES ($1, $2, LOWER($3), LOWER($4), $5)
       RETURNING id, name, slug, email_domain, description, status, created_at, updated_at`,
      [ownerId, name, slug, email_domain, description || null]
    );
    return res.status(201).json({
      message: 'Empresa creada correctamente.',
      data: { ...rows[0], projects_count: 0, employees_count: 0 },
    });
  } catch (err: any) {
    if (err?.code === '23505') {
      return res.status(409).json({ message: 'Ya existe una empresa con ese slug.' });
    }
    throw err;
  }
}

export async function updateCompany(req: Request, res: Response) {
  const { companyId } = req.params;
  const { name, description, email_domain } = req.body;

  const { rows } = await db.query(
    `UPDATE companies
     SET name = COALESCE($1, name),
         description = CASE WHEN $2::boolean THEN $3 ELSE description END,
         email_domain = COALESCE(LOWER($4), email_domain),
         updated_at = NOW()
     WHERE id = $5
     RETURNING id, name, slug, email_domain, description, status, created_at, updated_at`,
    [name ?? null, description !== undefined, description ?? null, email_domain ?? null, companyId]
  );

  if (rows.length === 0) {
    return res.status(404).json({ message: 'Empresa no encontrada.' });
  }

  return res.json({ message: 'Empresa actualizada correctamente.', data: rows[0] });
}

export async function listProjects(req: Request, res: Response) {
  const { companyId } = req.params;
  const parsed = listProjectsQuerySchema.safeParse(req.query);
  if (!parsed.success) {
    return res.status(400).json({
      message: 'Parámetros de consulta inválidos.',
      errors: parsed.error.flatten().fieldErrors,
    });
  }

  const { page, limit, search, visibility, process_template, status } = parsed.data;
  const offset = (page - 1) * limit;

  const conditions: string[] = ['p.company_id = $1'];
  const values: unknown[] = [companyId];
  let idx = 2;

  const user = req.user!;
  if (user.account_type === AccountType.EMPLOYEE) {
    conditions.push(
      `(p.visibility = 'PUBLIC'
        OR EXISTS (
          SELECT 1 FROM user_role_assignments ura
          WHERE ura.user_id = $${idx} AND ura.resource_type = 'PROJECT' AND ura.resource_id = p.id
        )
        OR EXISTS (
          SELECT 1 FROM team_members tm
          JOIN teams t ON t.id = tm.team_id
          WHERE tm.user_id = $${idx} AND t.project_id = p.id
        ))`
    );
    values.push(user.sub);
    idx++;
  }

  if (search) {
    conditions.push(`(p.name ILIKE $${idx} OR p.slug ILIKE $${idx} OR COALESCE(p.description, '') ILIKE $${idx})`);
    values.push(`%${search}%`);
    idx++;
  }
  if (visibility) {
    conditions.push(`p.visibility = $${idx}`);
    values.push(visibility);
    idx++;
  }
  if (process_template) {
    conditions.push(`p.process_template = $${idx}`);
    values.push(process_template);
    idx++;
  }
  if (status) {
    conditions.push(`p.status = $${idx}`);
    values.push(status);
    idx++;
  } else {
    conditions.push(`p.status != $${idx}`);
    values.push(ProjectStatus.ARCHIVED);
    idx++;
  }

  const whereClause = conditions.join(' AND ');

  const countRes = await db.query(
    `SELECT COUNT(*)::int AS total FROM projects p WHERE ${whereClause}`,
    values
  );

  const { rows } = await db.query(
    `SELECT p.id, p.company_id, p.name, p.slug, p.description, p.process_template, p.methodology, p.visibility, p.status, p.created_at,
            (SELECT COUNT(*)::int FROM (
               SELECT ura.user_id
               FROM user_role_assignments ura
               WHERE ura.resource_type = 'PROJECT' AND ura.resource_id = p.id
               UNION
               SELECT tm.user_id
               FROM team_members tm
               JOIN teams t ON t.id = tm.team_id
               WHERE t.project_id = p.id
             ) effective_members) AS members_count
     FROM projects p
     WHERE ${whereClause}
     ORDER BY p.created_at DESC
     LIMIT $${idx} OFFSET $${idx + 1}`,
    [...values, limit, offset]
  );

  return res.json(buildPaginatedResponse(rows, countRes.rows[0].total, page, limit));
}

export async function createProject(req: Request, res: Response) {
  const { companyId } = req.params;
  const user = req.user!;

  const allowed = await userHasCompanyPermission(
    user.sub,
    user.account_type,
    companyId,
    'project.create'
  );
  if (!allowed) {
    return res.status(403).json({ message: 'No tienes permiso para crear proyectos.' });
  }

  const { name, slug, description, process_template, visibility, methodology, members } = req.body;
  const resolvedMethodology = methodology || (process_template === 'KANBAN' ? 'KANBAN' : 'SCRUM');

  const client = await db.connect();
  try {
    await client.query('BEGIN');

    const quotaRes = await client.query(
      `SELECT u.max_projects_per_company,
              (SELECT COUNT(*)::int FROM projects p WHERE p.company_id = c.id) AS current_projects
       FROM companies c
       JOIN users u ON u.id = c.owner_id
       WHERE c.id = $1`,
      [companyId]
    );

    if (quotaRes.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ message: 'Empresa no encontrada.' });
    }

    const { max_projects_per_company, current_projects } = quotaRes.rows[0];
    if (current_projects >= max_projects_per_company) {
      await client.query('ROLLBACK');
      return res.status(400).json({
        message: `Se alcanzó el límite de ${max_projects_per_company} proyecto(s) permitido(s) para esta empresa.`,
      });
    }

    const { rows } = await client.query(
      `INSERT INTO projects (company_id, name, slug, description, process_template, visibility, methodology)
       VALUES ($1, $2, LOWER($3), $4, $5, $6, $7)
       RETURNING id, company_id, name, slug, description, process_template, methodology, visibility, status, created_at`,
      [companyId, name, slug, description || null, process_template, visibility, resolvedMethodology]
    );
    const project = rows[0];

    // Create default root Area Path & default Team
    await client.query(
      `INSERT INTO area_paths (project_id, name, full_path)
       VALUES ($1, $2, $3)
       ON CONFLICT (project_id, full_path) DO NOTHING`,
      [project.id, name.slice(0, 100), name.slice(0, 255)]
    );

    await client.query(
      `INSERT INTO teams (project_id, name, description, is_default)
       VALUES ($1, $2, $3, TRUE)
       ON CONFLICT (project_id, name) DO NOTHING`,
      [project.id, `${name} Team`.slice(0, 150), 'Equipo por defecto del proyecto']
    );

    if (process_template === 'SCRUM' && resolvedMethodology !== 'SIMPLE') {
      await client.query(
        `INSERT INTO sprints (project_id, name, goal, start_date, end_date, status)
         VALUES ($1, 'Sprint 1', 'Iteración inicial del proyecto', CURRENT_DATE, CURRENT_DATE + INTERVAL '14 days', 'PLANNED')`,
        [project.id]
      );
    }

    // Assign initial members with mandatory role_id
    const initialMembers: { user_id: string; role_id: string }[] = Array.isArray(members)
      ? members
      : [];
    const seenUsers = new Set<string>();

    for (const m of initialMembers) {
      if (seenUsers.has(m.user_id)) continue;
      seenUsers.add(m.user_id);

      const userCheck = await client.query(
        `SELECT id FROM users
         WHERE id = $1
           AND (
             (account_type = 'EMPLOYEE' AND company_id = $2)
             OR (account_type = 'OWNER' AND id = (SELECT owner_id FROM companies WHERE id = $2))
           )`,
        [m.user_id, companyId]
      );
      if (userCheck.rows.length === 0) {
        await client.query('ROLLBACK');
        return res.status(400).json({
          message: 'Uno de los empleados seleccionados no pertenece a esta empresa.',
        });
      }

      const roleCheck = await client.query(
        `SELECT id FROM roles
         WHERE id = $1 AND scope = 'PROJECT' AND (project_id IS NULL OR project_id = $2)`,
        [m.role_id, project.id]
      );
      if (roleCheck.rows.length === 0) {
        await client.query('ROLLBACK');
        return res.status(400).json({
          message: 'Uno de los roles seleccionados no es válido para proyectos.',
        });
      }

      await client.query(
        `INSERT INTO user_role_assignments (user_id, role_id, resource_type, resource_id)
         VALUES ($1, $2, 'PROJECT', $3)`,
        [m.user_id, m.role_id, project.id]
      );
    }

    await client.query('COMMIT');
    return res.status(201).json({
      message: 'Proyecto creado correctamente.',
      data: { ...project, members_count: seenUsers.size },
    });
  } catch (err: any) {
    await client.query('ROLLBACK');
    if (err?.code === '23505') {
      return res.status(409).json({
        message: 'Ya existe un proyecto con ese slug en esta empresa.',
      });
    }
    throw err;
  } finally {
    client.release();
  }
}

export async function updateProject(req: Request, res: Response) {
  const { companyId, projectId } = req.params;
  const user = req.user!;

  const allowed = await evaluateProjectPermission(
    user.sub,
    user.account_type,
    user.access_level,
    companyId,
    projectId,
    'project.edit'
  );
  if (!allowed) {
    return res.status(403).json({ message: 'No tienes permiso para editar proyectos.' });
  }

  const { name, description, visibility, status, methodology } = req.body;

  const { rows } = await db.query(
    `UPDATE projects
     SET name = COALESCE($1, name),
         description = CASE WHEN $2::boolean THEN $3 ELSE description END,
         visibility = COALESCE($4, visibility),
         status = COALESCE($5, status),
         methodology = COALESCE($6, methodology)
     WHERE id = $7 AND company_id = $8
     RETURNING id, company_id, name, slug, description, process_template, methodology, visibility, status, created_at`,
    [name ?? null, description !== undefined, description ?? null, visibility ?? null, status ?? null, methodology ?? null, projectId, companyId]
  );

  if (rows.length === 0) {
    return res.status(404).json({ message: 'Proyecto no encontrado.' });
  }

  return res.json({ message: 'Proyecto actualizado correctamente.', data: rows[0] });
}

export async function deleteProject(req: Request, res: Response) {
  const { companyId, projectId } = req.params;
  const user = req.user!;

  const allowed = await evaluateProjectPermission(
    user.sub,
    user.account_type,
    user.access_level,
    companyId,
    projectId,
    'project.delete'
  );
  if (!allowed) {
    return res.status(403).json({ message: 'No tienes permiso para eliminar proyectos.' });
  }

  const { rowCount } = await db.query(
    `DELETE FROM projects WHERE id = $1 AND company_id = $2`,
    [projectId, companyId]
  );

  if (!rowCount) {
    return res.status(404).json({ message: 'Proyecto no encontrado.' });
  }

  return res.json({ message: 'Proyecto eliminado correctamente.' });
}
