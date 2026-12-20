import { Request, Response } from 'express';
import { db } from '../../config/db';
import { AccountType } from '../../constants/enums';
import { buildPaginatedResponse } from '../../utils/pagination';
import { pullRequestListQuerySchema } from './integrations.schemas';

export const ACCESSIBLE_PROJECTS_CTE = `
WITH user_project_roles AS (
  SELECT ura.resource_id AS project_id, COALESCE(project_role.id, r.id) AS role_id
  FROM user_role_assignments ura
  JOIN roles r ON r.id = ura.role_id
  JOIN projects p ON p.id = ura.resource_id AND p.company_id = $1
  LEFT JOIN roles project_role
    ON project_role.project_id = p.id
   AND LOWER(project_role.name) = LOWER(r.name)
  WHERE ura.user_id = $2
    AND ura.resource_type = 'PROJECT'

  UNION

  SELECT t.project_id, COALESCE(project_role.id, r.id) AS role_id
  FROM team_members tm
  JOIN teams t ON t.id = tm.team_id
  JOIN projects p ON p.id = t.project_id AND p.company_id = $1
  JOIN roles r ON r.id = t.role_id
  LEFT JOIN roles project_role
    ON project_role.project_id = p.id
   AND LOWER(project_role.name) = LOWER(r.name)
  WHERE tm.user_id = $2

  UNION

  SELECT t.project_id, COALESCE(project_role.id, r.id) AS role_id
  FROM team_member_role_assignments tmra
  JOIN team_members tm ON tm.team_id = tmra.team_id AND tm.user_id = tmra.user_id
  JOIN teams t ON t.id = tm.team_id
  JOIN projects p ON p.id = t.project_id AND p.company_id = $1
  JOIN roles r ON r.id = tmra.role_id
  LEFT JOIN roles project_role
    ON project_role.project_id = p.id
   AND LOWER(project_role.name) = LOWER(r.name)
  WHERE tmra.user_id = $2
),
accessible_projects AS (
  SELECT p.id
  FROM projects p
  WHERE p.company_id = $1
    AND (
      $3 = '${AccountType.OWNER}'
      OR (
        EXISTS (
          SELECT 1
          FROM user_project_roles upr
          JOIN role_permissions rp ON rp.role_id = upr.role_id
          JOIN permissions permission ON permission.id = rp.permission_id
          WHERE upr.project_id = p.id
            AND permission.code = 'project.view'
            AND rp.effect = 'ALLOW'
        )
        AND NOT EXISTS (
          SELECT 1
          FROM user_project_roles upr
          JOIN role_permissions rp ON rp.role_id = upr.role_id
          JOIN permissions permission ON permission.id = rp.permission_id
          WHERE upr.project_id = p.id
            AND permission.code = 'project.view'
            AND rp.effect = 'DENY'
        )
      )
    )
),
`;

function parsePullRequestFilters(req: Request, res: Response) {
  const parsed = pullRequestListQuerySchema.safeParse(req.query);
  if (!parsed.success) {
    res.status(400).json({
      message: 'Parámetros de consulta inválidos.',
      errors: parsed.error.flatten().fieldErrors,
    });
    return null;
  }
  return parsed.data;
}

function buildPullRequestQueries(
  req: Request,
  filters: NonNullable<ReturnType<typeof parsePullRequestFilters>>,
  projectScoped: boolean
) {
  const user = req.user!;
  const companyId = req.params.companyId;
  const projectId = req.params.projectId;
  const values: unknown[] = projectScoped
    ? [companyId, projectId]
    : [companyId, user.sub, user.account_type];
  const conditions = [
    'pr.company_id = $1',
    'p.company_id = pr.company_id',
    'p.id = pr.project_id',
  ];

  if (projectScoped) {
    conditions.push('pr.project_id = $2');
  } else {
    conditions.push('pr.project_id IN (SELECT id FROM accessible_projects)');
    if (filters.scope === 'mine') {
      values.push(user.sub, user.email);
      conditions.push(
        `(LOWER(pr.author_email) = LOWER($${values.length}) OR EXISTS (
           SELECT 1
           FROM UNNEST(pr.linked_work_item_ids) AS linked_item(id)
           JOIN work_items assigned
             ON assigned.id = linked_item.id
            AND assigned.company_id = pr.company_id
            AND assigned.project_id = pr.project_id
           WHERE assigned.assigned_to = $${values.length - 1}
         ))`
      );
    }
  }

  const addFilter = (expression: string, value: unknown) => {
    values.push(value);
    conditions.push(`${expression} $${values.length}`);
  };

  if (filters.status) addFilter('pr.pr_status =', filters.status);
  if (filters.provider) addFilter('pr.provider =', filters.provider);
  if (filters.project_id && !projectScoped) addFilter('pr.project_id =', filters.project_id);
  if (filters.repository_id) addFilter('pr.repository_id =', filters.repository_id);
  if (filters.review_state) addFilter('pr.review_state =', filters.review_state);
  if (filters.checks_state) addFilter('pr.checks_state =', filters.checks_state);
  if (filters.author) {
    values.push(`%${filters.author}%`);
    conditions.push(`(pr.author_name ILIKE $${values.length} OR pr.author_email ILIKE $${values.length})`);
  }
  if (filters.search) {
    values.push(`%${filters.search}%`);
    conditions.push(
      `(pr.title ILIKE $${values.length}
        OR pr.external_id ILIKE $${values.length}
        OR COALESCE(r.name, '') ILIKE $${values.length}
        OR COALESCE(p.name, '') ILIKE $${values.length}
        OR COALESCE(pr.author_name, '') ILIKE $${values.length}
        OR COALESCE(pr.author_email, '') ILIKE $${values.length})`
    );
  }

  if (filters.has_work_item !== undefined) {
    conditions.push(
      filters.has_work_item
        ? `EXISTS (
             SELECT 1 FROM work_items linked_item
             WHERE linked_item.id = ANY(pr.linked_work_item_ids)
               AND linked_item.company_id = pr.company_id
               AND linked_item.project_id = pr.project_id
           )`
        : `NOT EXISTS (
             SELECT 1 FROM work_items linked_item
             WHERE linked_item.id = ANY(pr.linked_work_item_ids)
               AND linked_item.company_id = pr.company_id
               AND linked_item.project_id = pr.project_id
           )`
    );
  }

  const withClause = projectScoped ? 'WITH' : ACCESSIBLE_PROJECTS_CTE;
  const cte = `${withClause} pull_request_sources AS (
    SELECT id, company_id, project_id, repository_id, provider, external_id,
           title, description, url, author_name, author_email, author_avatar,
           status AS pr_status, review_state, checks_state, source_branch,
           target_branch, is_draft, updated_at, linked_work_item_ids
    FROM project_pull_requests

    UNION ALL

    SELECT
      (ARRAY_AGG(dl.id ORDER BY dl.created_at))[1] AS id,
      dl.company_id, dl.project_id, dl.repository_id, dl.provider, dl.external_id,
      MAX(dl.title) AS title, NULL::text AS description, MAX(dl.url) AS url,
      MAX(dl.author_name) AS author_name, MAX(dl.author_email) AS author_email,
      NULL::varchar AS author_avatar, COALESCE(MAX(dl.pr_status), 'OPEN') AS pr_status,
      COALESCE(MAX(dl.review_state), 'PENDING') AS review_state,
      COALESCE(MAX(dl.checks_state), 'PENDING') AS checks_state,
      MAX(dl.source_branch) AS source_branch, MAX(dl.target_branch) AS target_branch,
      BOOL_OR(dl.is_draft) AS is_draft, MAX(dl.updated_at) AS updated_at,
      COALESCE(
        ARRAY_AGG(DISTINCT dl.work_item_id) FILTER (WHERE dl.work_item_id IS NOT NULL),
        '{}'::UUID[]
      ) AS linked_work_item_ids
    FROM work_item_dev_links dl
    WHERE dl.link_type = 'PULL_REQUEST'
      AND dl.repository_id IS NULL
    GROUP BY dl.company_id, dl.project_id, dl.repository_id, dl.provider, dl.external_id
  ),
  filtered_pull_requests AS (
    SELECT pr.id, pr.company_id, pr.project_id, pr.repository_id, pr.provider,
           pr.external_id, pr.title, pr.description, pr.url, pr.author_name,
           pr.author_email, pr.author_avatar, pr.pr_status,
           pr.review_state, pr.checks_state, pr.source_branch, pr.target_branch,
           pr.is_draft, pr.updated_at, p.name AS project_name, p.process_template,
           r.name AS repository_name,
           EXISTS (
             SELECT 1 FROM work_items linked_item
             WHERE linked_item.id = ANY(pr.linked_work_item_ids)
               AND linked_item.company_id = pr.company_id
               AND linked_item.project_id = pr.project_id
           ) AS has_work_item,
           COALESCE(linked.work_items, '[]'::jsonb) AS work_items
    FROM pull_request_sources pr
    JOIN projects p ON p.id = pr.project_id
    LEFT JOIN project_repositories r
      ON r.id = pr.repository_id
     AND r.company_id = pr.company_id
     AND r.project_id = pr.project_id
    LEFT JOIN LATERAL (
      SELECT jsonb_agg(jsonb_build_object(
        'id', wi.id,
        'backlog_order', wi.backlog_order,
        'title', wi.title,
        'type', wi.type,
        'state', wi.state
      ) ORDER BY wi.backlog_order) AS work_items
      FROM work_items wi
      WHERE wi.id = ANY(pr.linked_work_item_ids)
        AND wi.company_id = pr.company_id
        AND wi.project_id = pr.project_id
    ) linked ON TRUE
    WHERE ${conditions.join('\n      AND ')}
  )`;

  return { cte, values };
}

async function listPullRequests(req: Request, res: Response, projectScoped: boolean) {
  const filters = parsePullRequestFilters(req, res);
  if (!filters) return;

  const { cte, values } = buildPullRequestQueries(req, filters, projectScoped);

  const page = filters.page;
  const limit = filters.limit;
  const offset = (page - 1) * limit;
  const listValues = [...values, limit, offset];
  const [summaryRes, listRes] = await Promise.all([
    db.query(
      `${cte}
       SELECT COUNT(*)::int AS total,
              COUNT(*) FILTER (WHERE pr_status = 'OPEN')::int AS open_count,
              COUNT(*) FILTER (WHERE pr_status = 'MERGED')::int AS merged_count,
              COUNT(*) FILTER (WHERE pr_status = 'CLOSED')::int AS closed_count,
              COUNT(*) FILTER (WHERE review_state = 'CHANGES_REQUESTED')::int AS changes_requested_count
       FROM filtered_pull_requests`,
      values
    ),
    db.query(
      `${cte}
       SELECT id, project_id, project_name, process_template, repository_id,
              repository_name, provider, external_id, title, url, author_name,
              author_email, author_avatar, pr_status, review_state, checks_state,
              source_branch, target_branch, is_draft, updated_at, has_work_item, work_items
       FROM filtered_pull_requests
       ORDER BY updated_at DESC, project_id, external_id
       LIMIT $${listValues.length - 1}
       OFFSET $${listValues.length}`,
      listValues
    ),
  ]);
  const { rows } = listRes;

  return res.json({
    ...buildPaginatedResponse(rows, summaryRes.rows[0].total, page, limit),
    summary: {
      open_count: summaryRes.rows[0].open_count,
      merged_count: summaryRes.rows[0].merged_count,
      closed_count: summaryRes.rows[0].closed_count,
      changes_requested_count: summaryRes.rows[0].changes_requested_count,
    },
  });
}

export async function listCompanyPullRequests(req: Request, res: Response) {
  return listPullRequests(req, res, false);
}

export async function listProjectPullRequests(req: Request, res: Response) {
  return listPullRequests(req, res, true);
}
