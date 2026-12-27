import { Request, Response } from 'express';
import { AccountType } from '../../constants/enums';
import { db } from '../../config/db';
import { userHasCompanyPermission } from '../../utils/permissions';
import { globalSearchQuerySchema } from './search.schemas';

export const ACCESSIBLE_PROJECTS_CTE = `
WITH user_project_roles AS (
  SELECT ura.resource_id AS project_id, COALESCE(project_role.id, r.id) AS role_id
  FROM user_role_assignments ura
  JOIN roles r ON r.id = ura.role_id
  JOIN projects p ON p.id = ura.resource_id AND p.company_id = $1
  LEFT JOIN roles project_role
    ON project_role.project_id = p.id AND LOWER(project_role.name) = LOWER(r.name)
  WHERE ura.user_id = $2 AND ura.resource_type = 'PROJECT'
  UNION
  SELECT t.project_id, COALESCE(project_role.id, r.id) AS role_id
  FROM team_members tm
  JOIN teams t ON t.id = tm.team_id
  JOIN projects p ON p.id = t.project_id AND p.company_id = $1
  JOIN roles r ON r.id = t.role_id
  LEFT JOIN roles project_role
    ON project_role.project_id = p.id AND LOWER(project_role.name) = LOWER(r.name)
  WHERE tm.user_id = $2

  UNION

  SELECT t.project_id, COALESCE(project_role.id, r.id) AS role_id
  FROM team_member_role_assignments tmra
  JOIN team_members tm ON tm.team_id = tmra.team_id AND tm.user_id = tmra.user_id
  JOIN teams t ON t.id = tm.team_id
  JOIN projects p ON p.id = t.project_id AND p.company_id = $1
  JOIN roles r ON r.id = tmra.role_id
  LEFT JOIN roles project_role
    ON project_role.project_id = p.id AND LOWER(project_role.name) = LOWER(r.name)
  WHERE tmra.user_id = $2
),
accessible_projects AS (
  SELECT p.id, p.name, p.slug, p.description
  FROM projects p
  WHERE p.company_id = $1 AND p.status = 'ACTIVE'
    AND (
      $3 = '${AccountType.OWNER}'
      OR (
        NOT EXISTS (
          SELECT 1 FROM user_project_roles upr
          JOIN role_permissions rp ON rp.role_id = upr.role_id
          JOIN permissions permission ON permission.id = rp.permission_id
          WHERE upr.project_id = p.id
            AND permission.code = 'project.view'
            AND rp.effect = 'DENY'
        )
        AND (
          p.visibility = 'PUBLIC'
          OR EXISTS (
            SELECT 1 FROM user_project_roles upr
            JOIN role_permissions rp ON rp.role_id = upr.role_id
            JOIN permissions permission ON permission.id = rp.permission_id
            WHERE upr.project_id = p.id
              AND permission.code = 'project.view'
              AND rp.effect = 'ALLOW'
          )
        )
      )
    )
)
`;

export async function searchCompany(req: Request, res: Response) {
  const parsed = globalSearchQuerySchema.safeParse(req.query);
  if (!parsed.success) {
    return res.status(400).json({
      message: 'Parámetros de búsqueda inválidos.',
      errors: parsed.error.flatten().fieldErrors,
    });
  }

  const { companyId } = req.params;
  const user = req.user!;
  const { q, limit } = parsed.data;
  const term = `%${q.replace(/[\\%_]/g, '\\$&')}%`;
  const digits = q.match(/^#?(\d+)$/)?.[1];
  const values = [companyId, user.sub, user.account_type, term, digits || null, limit];

  const [projects, workItems, wikiPages, pullRequests, documents, canSearchEmployees] = await Promise.all([
    db.query(
      `${ACCESSIBLE_PROJECTS_CTE}
       SELECT id, name, slug, description FROM accessible_projects
       WHERE name ILIKE $4 ESCAPE '\\' OR slug ILIKE $4 ESCAPE '\\'
          OR COALESCE(description, '') ILIKE $4 ESCAPE '\\'
       ORDER BY name LIMIT $6`,
      values
    ),
    db.query(
      `${ACCESSIBLE_PROJECTS_CTE}
       SELECT wi.id, wi.project_id, p.name AS project_name, wi.backlog_order,
              wi.type, wi.title, wi.state
       FROM work_items wi
       JOIN accessible_projects p ON p.id = wi.project_id
       WHERE wi.company_id = $1
         AND (wi.title ILIKE $4 ESCAPE '\\'
           OR ($5::text IS NOT NULL AND (
             wi.backlog_order::text = $5 OR wi.id::text = $5
           )))
       ORDER BY wi.updated_at DESC LIMIT $6`,
      values
    ),
    db.query(
      `${ACCESSIBLE_PROJECTS_CTE}
       SELECT page.id, page.project_id, p.name AS project_name,
              page.title, page.slug, page.updated_at
       FROM project_wiki_pages page
       JOIN accessible_projects p ON p.id = page.project_id
       WHERE page.company_id = $1
         AND (page.title ILIKE $4 ESCAPE '\\'
           OR page.content_markdown ILIKE $4 ESCAPE '\\')
       ORDER BY page.updated_at DESC LIMIT $6`,
      values
    ),
    db.query(
      `${ACCESSIBLE_PROJECTS_CTE}
       SELECT link.id, link.project_id, p.name AS project_name,
              link.external_id, link.title, link.url, link.pr_status
       FROM work_item_dev_links link
       JOIN accessible_projects p ON p.id = link.project_id
       WHERE link.company_id = $1 AND link.link_type = 'PULL_REQUEST'
         AND (link.title ILIKE $4 ESCAPE '\\' OR link.external_id ILIKE $4 ESCAPE '\\')
       ORDER BY link.created_at DESC LIMIT $6`,
      values
    ),
    db.query(
      `${ACCESSIBLE_PROJECTS_CTE}
       SELECT d.id, d.project_id, p.name AS project_name, d.title, d.file_name, d.category
       FROM project_documents d
       JOIN accessible_projects p ON p.id = d.project_id
       WHERE d.company_id = $1
         AND (d.title ILIKE $4 ESCAPE '\\' OR d.file_name ILIKE $4 ESCAPE '\\')
       ORDER BY d.created_at DESC LIMIT $6`,
      values
    ),
    user.account_type === AccountType.OWNER ||
      userHasCompanyPermission(user.sub, user.account_type, companyId, 'employee.manage'),
  ]);

  const employees = canSearchEmployees
    ? await db.query(
        `SELECT id, full_name, email
         FROM users
         WHERE company_id = $1 AND account_type = 'EMPLOYEE' AND status = 'ACTIVE'
           AND (full_name ILIKE $2 ESCAPE '\\' OR email ILIKE $2 ESCAPE '\\')
         ORDER BY full_name LIMIT $3`,
        [companyId, term, limit]
      )
    : { rows: [] };

  return res.json({
    data: {
      projects: projects.rows,
      work_items: workItems.rows,
      wiki_pages: wikiPages.rows,
      pull_requests: pullRequests.rows,
      documents: documents.rows,
      employees: employees.rows,
    },
  });
}
