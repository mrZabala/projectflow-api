import { Request, Response } from 'express';
import { db } from '../../config/db';
import { AccountType } from '../../constants/enums';
import { evaluateProjectPermission } from '../../middlewares/permission.middleware';
import { buildPaginatedResponse } from '../../utils/pagination';
import { z } from 'zod';
import {
  performanceDetailQuerySchema,
  performanceUsersQuerySchema,
  PerformanceDetailQuery,
  PerformanceUsersQuery,
} from './performance.schemas';

type PerformanceAccess =
  | { kind: 'full'; userId: string }
  | { kind: 'team_lead'; userId: string; teamIds: string[] }
  | { kind: 'self'; userId: string };

interface Period {
  from: string;
  to: string;
  sprintId: string | null;
}

interface MetricQueryOptions extends Period {
  companyId: string;
  projectId: string;
  teamId?: string;
  role?: string;
  search?: string;
  userId?: string;
  managerTeamIds?: string[] | null;
  limit?: number | null;
  offset?: number | null;
}

type PerformanceMetricRow = Record<string, unknown> & {
  user_id: string;
  full_name: string;
  email: string;
  teams: Array<{ id: string; name: string }>;
};

const USER_METRICS_QUERY = `
  WITH raw_members AS (
    SELECT ura.user_id, ura.created_at AS joined_at
    FROM user_role_assignments ura
    WHERE ura.resource_type = 'PROJECT' AND ura.resource_id = $2
    UNION ALL
    SELECT tm.user_id, tm.created_at AS joined_at
    FROM team_members tm
    JOIN teams t ON t.id = tm.team_id
    WHERE t.project_id = $2
  ),
  members AS (
    SELECT user_id, MIN(joined_at) AS joined_at
    FROM raw_members
    GROUP BY user_id
  ),
  member_teams AS (
    SELECT tm.user_id,
           jsonb_agg(jsonb_build_object('id', t.id, 'name', t.name) ORDER BY t.name) AS teams,
           array_agg(t.id) AS team_ids,
           (array_agg(r.name ORDER BY tm.is_admin DESC, tm.created_at, t.name))[1] AS team_role_name
    FROM team_members tm
    JOIN teams t ON t.id = tm.team_id AND t.project_id = $2
    LEFT JOIN LATERAL (
      SELECT tmra.role_id
      FROM team_member_role_assignments tmra
      WHERE tmra.team_id = tm.team_id AND tmra.user_id = tm.user_id
      ORDER BY tmra.created_at DESC
      LIMIT 1
    ) member_role ON TRUE
    LEFT JOIN roles r ON r.id = COALESCE(member_role.role_id, t.role_id)
    WHERE ($10::uuid[] IS NULL OR t.id = ANY($10::uuid[]))
    GROUP BY tm.user_id
  ),
  project_roles AS (
    SELECT DISTINCT ON (ura.user_id) ura.user_id, r.name AS role_name
    FROM user_role_assignments ura
    JOIN roles r ON r.id = ura.role_id
    WHERE ura.resource_type = 'PROJECT' AND ura.resource_id = $2
    ORDER BY ura.user_id, ura.created_at DESC
  ),
  people AS (
    SELECT u.id AS user_id,
           u.full_name,
           u.email,
           COALESCE(pr.role_name, mt.team_role_name, 'Contributor') AS role_name,
           COALESCE(mt.teams, '[]'::jsonb) AS teams,
           COALESCE(mt.team_ids, '{}'::uuid[]) AS team_ids,
           m.joined_at
    FROM members m
    JOIN users u ON u.id = m.user_id
    LEFT JOIN project_roles pr ON pr.user_id = m.user_id
    LEFT JOIN member_teams mt ON mt.user_id = m.user_id
  ),
  visible_people AS (
    SELECT *
    FROM people p
    WHERE ($6::uuid IS NULL OR $6::uuid = ANY(p.team_ids))
      AND ($7::text IS NULL OR LOWER(p.role_name) = LOWER($7::text))
      AND ($8::text IS NULL OR p.full_name ILIKE '%' || $8::text || '%'
                           OR p.email ILIKE '%' || $8::text || '%')
      AND ($9::uuid IS NULL OR p.user_id = $9::uuid)
      AND ($10::uuid[] IS NULL OR p.team_ids && $10::uuid[])
  ),
  filtered_items AS (
    SELECT wi.*,
           NOT EXISTS (
             SELECT 1 FROM work_items child
             WHERE child.parent_id = wi.id
           ) AS is_effort_leaf
    FROM work_items wi
    WHERE wi.company_id = $1 AND wi.project_id = $2
      AND ($5::uuid IS NULL OR wi.sprint_id = $5::uuid)
      AND COALESCE(wi.completed_at, wi.updated_at, wi.created_at)::date
          BETWEEN $3::date AND $4::date
  ),
  item_metrics AS (
    SELECT wi.assigned_to AS user_id,
           COUNT(*)::int AS assigned_items,
           COUNT(*) FILTER (WHERE wi.state = 'ACTIVE')::int AS active_items,
           COUNT(*) FILTER (WHERE wi.state IN ('RESOLVED', 'CLOSED'))::int AS completed_items,
           COALESCE(SUM(wi.story_points) FILTER (
             WHERE wi.is_effort_leaf AND wi.state IN ('RESOLVED', 'CLOSED')
           ), 0)::float AS story_points_completed,
           COALESCE(SUM(wi.story_points) FILTER (WHERE wi.is_effort_leaf), 0)::float
             AS story_points_committed,
           COALESCE(SUM(wi.estimated_hours) FILTER (WHERE wi.is_effort_leaf), 0)::float
             AS estimated_hours,
           ROUND(AVG(GREATEST(
             0,
             EXTRACT(EPOCH FROM (wi.completed_at - wi.started_at)) - wi.total_paused_seconds
           ) / 3600.0) FILTER (
             WHERE wi.completed_at IS NOT NULL AND wi.started_at IS NOT NULL
               AND wi.completed_at >= wi.started_at
           )::numeric, 1)::float AS avg_cycle_time_hours,
           COUNT(*) FILTER (
             WHERE wi.completed_at IS NOT NULL AND wi.started_at IS NOT NULL
               AND wi.completed_at >= wi.started_at
           )::int AS cycle_time_sample_count,
           COUNT(*) FILTER (WHERE wi.is_waiting_client)::int AS waiting_client_count,
           COUNT(*) FILTER (WHERE EXISTS (
             SELECT 1 FROM work_item_links wil
             WHERE wil.target_item_id = wi.id AND wil.link_type = 'BLOCKS'
           ))::int AS blocked_items_count,
           COUNT(*) FILTER (
             WHERE wi.state IN ('RESOLVED', 'CLOSED')
               AND (
                 (wi.estimated_hours IS NOT NULL AND COALESCE(wi.started_at, wi.created_at)
                   + wi.estimated_hours * INTERVAL '1 hour' >= wi.completed_at)
                 OR (s.end_date IS NOT NULL AND wi.completed_at::date <= s.end_date)
               )
           )::int AS on_time_completed_count,
           COUNT(*) FILTER (
             WHERE wi.state IN ('RESOLVED', 'CLOSED')
               AND (wi.estimated_hours IS NOT NULL OR s.end_date IS NOT NULL)
           )::int AS on_time_eligible_count,
           COUNT(*) FILTER (
             WHERE wi.type = 'BUG' AND wi.state IN ('RESOLVED', 'CLOSED')
           )::int AS bugs_resolved_count
    FROM filtered_items wi
    LEFT JOIN sprints s ON s.id = wi.sprint_id
    WHERE wi.assigned_to IS NOT NULL
    GROUP BY wi.assigned_to
  ),
  bug_reports AS (
    SELECT wi.created_by AS user_id, COUNT(*)::int AS bugs_reported_count
    FROM work_items wi
    WHERE wi.company_id = $1 AND wi.project_id = $2 AND wi.type = 'BUG'
      AND wi.created_at::date BETWEEN $3::date AND $4::date
      AND ($5::uuid IS NULL OR wi.sprint_id = $5::uuid)
    GROUP BY wi.created_by
  ),
  worklogs AS (
    SELECT w.user_id,
           COALESCE(SUM(w.hours_logged), 0)::float AS logged_hours,
           COALESCE(SUM(w.hours_logged) FILTER (
             WHERE NOT EXISTS (
               SELECT 1 FROM employee_requests er
               WHERE er.company_id = $1 AND er.user_id = w.user_id
                 AND er.request_type = 'EXCUSE' AND er.status = 'APPROVED'
                 AND er.incident_date = w.work_date
             )
           ), 0)::float AS carryover_logged_hours
    FROM user_daily_worklogs w
    WHERE w.company_id = $1 AND w.project_id = $2
      AND w.work_date BETWEEN $3::date AND $4::date
      AND ($5::uuid IS NULL OR w.sprint_id = $5::uuid)
    GROUP BY w.user_id
  ),
  adhoc_work AS (
    SELECT a.user_id,
          COALESCE(SUM(a.hours_spent) FILTER (WHERE a.status <> 'REJECTED'), 0)::float
            AS adhoc_hours,
          COALESCE(SUM(a.hours_spent) FILTER (
            WHERE a.status IN ('PENDING_REVIEW', 'ACKNOWLEDGED')
          ), 0)::float AS unconverted_adhoc_hours,
          COALESCE(SUM(a.hours_spent) FILTER (
            WHERE a.status IN ('PENDING_REVIEW', 'ACKNOWLEDGED')
              AND NOT EXISTS (
                SELECT 1 FROM employee_requests er
                WHERE er.company_id = $1 AND er.user_id = a.user_id
                  AND er.request_type = 'EXCUSE' AND er.status = 'APPROVED'
                  AND er.incident_date = a.work_date
              )
          ), 0)::float AS carryover_adhoc_hours
    FROM adhoc_activities a
    WHERE a.company_id = $1 AND a.project_id = $2
     AND a.work_date BETWEEN $3::date AND $4::date
    GROUP BY a.user_id
  ),
  workdays AS (
    SELECT COUNT(*) FILTER (
             WHERE EXTRACT(ISODOW FROM days.day) BETWEEN 1 AND 5
           )::int AS business_days
    FROM generate_series($3::date, $4::date, INTERVAL '1 day') AS days(day)
  ),
  capacity AS (
    SELECT p.user_id,
           GREATEST(
             0,
             workdays.business_days - (
               SELECT COUNT(DISTINCT er.incident_date)::int
               FROM employee_requests er
               WHERE er.company_id = $1 AND er.user_id = p.user_id
                 AND er.request_type = 'EXCUSE' AND er.status = 'APPROVED'
                 AND er.incident_date BETWEEN $3::date AND $4::date
                 AND EXTRACT(ISODOW FROM er.incident_date) BETWEEN 1 AND 5
             )
           ) * COALESCE((
             SELECT cas.daily_work_hours::float
             FROM company_attendance_settings cas WHERE cas.company_id = $1
           ), 8.0)::float AS capacity_hours
    FROM visible_people p
    CROSS JOIN workdays
  ),
  pull_requests AS (
    SELECT LOWER(pr.author_email) AS author_email,
           COUNT(*) FILTER (WHERE pr.created_at::date BETWEEN $3::date AND $4::date)::int
             AS prs_opened_count,
           COUNT(*) FILTER (
             WHERE pr.status = 'MERGED' AND pr.updated_at::date BETWEEN $3::date AND $4::date
           )::int AS prs_merged_count
    FROM project_pull_requests pr
    WHERE pr.company_id = $1 AND pr.project_id = $2
      AND LOWER(pr.author_email) IN (SELECT LOWER(email) FROM visible_people)
    GROUP BY LOWER(pr.author_email)
  ),
  commits AS (
    SELECT LOWER(pc.author_email) AS author_email, COUNT(*)::int AS commits_count
    FROM project_commits pc
    WHERE pc.company_id = $1 AND pc.project_id = $2
      AND pc.committed_at::date BETWEEN $3::date AND $4::date
      AND LOWER(pc.author_email) IN (SELECT LOWER(email) FROM visible_people)
    GROUP BY LOWER(pc.author_email)
  ),
  reopened AS (
    SELECT wi.assigned_to AS user_id, COUNT(*)::int AS reopened_count
    FROM audit_logs a
    JOIN work_items wi ON wi.id = a.entity_id
      AND wi.project_id = a.project_id AND wi.company_id = a.company_id
    WHERE a.company_id = $1 AND a.project_id = $2
      AND a.action = 'WORK_ITEM_STATE_CHANGED'
      AND a.created_at::date BETWEEN $3::date AND $4::date
      AND a.changes_json->'before'->>'state' IN ('RESOLVED', 'CLOSED')
      AND a.changes_json->'after'->>'state' = 'ACTIVE'
    GROUP BY wi.assigned_to
  ),
  metrics AS (
    SELECT p.user_id, p.full_name, p.email, p.role_name, p.teams, p.team_ids,
           COALESCE(im.assigned_items, 0)::int AS assigned_items,
           COALESCE(im.active_items, 0)::int AS active_items,
           COALESCE(im.completed_items, 0)::int AS completed_items,
           CASE WHEN COALESCE(im.assigned_items, 0) > 0
             THEN ROUND(im.completed_items::numeric * 100 / im.assigned_items)::int
             ELSE 0 END AS completion_rate,
           COALESCE(im.story_points_completed, 0)::float AS story_points_completed,
           COALESCE(im.story_points_committed, 0)::float AS story_points_committed,
           COALESCE(im.estimated_hours, 0)::float AS estimated_hours,
           COALESCE(aw.adhoc_hours, 0)::float AS adhoc_hours,
           (COALESCE(w.logged_hours, 0) + COALESCE(aw.unconverted_adhoc_hours, 0))::float
             AS logged_hours,
           COALESCE(c.capacity_hours, 0)::float AS capacity_hours,
           (COALESCE(w.carryover_logged_hours, 0) + COALESCE(aw.carryover_adhoc_hours, 0))
             ::float - COALESCE(c.capacity_hours, 0)::float
             AS carryover_hours,
           COALESCE(im.avg_cycle_time_hours, 0)::float AS avg_cycle_time_hours,
           COALESCE(im.cycle_time_sample_count, 0)::int AS cycle_time_sample_count,
           CASE WHEN COALESCE(im.on_time_eligible_count, 0) > 0
             THEN ROUND(im.on_time_completed_count::numeric * 100
                        / im.on_time_eligible_count)::int
             ELSE 0 END AS on_time_delivery_rate,
           COALESCE(im.on_time_completed_count, 0)::int AS on_time_completed_count,
           COALESCE(im.on_time_eligible_count, 0)::int AS on_time_eligible_count,
           COALESCE(im.blocked_items_count, 0)::int AS blocked_items_count,
           COALESCE(im.waiting_client_count, 0)::int AS waiting_client_count,
           COALESCE(br.bugs_reported_count, 0)::int AS bugs_reported_count,
           COALESCE(im.bugs_resolved_count, 0)::int AS bugs_resolved_count,
           COALESCE(r.reopened_count, 0)::int AS reopened_count,
           COALESCE(pr.prs_opened_count, 0)::int AS prs_opened_count,
           COALESCE(pr.prs_merged_count, 0)::int AS prs_merged_count,
           COALESCE(cm.commits_count, 0)::int AS commits_count
    FROM visible_people p
    LEFT JOIN item_metrics im ON im.user_id = p.user_id
    LEFT JOIN bug_reports br ON br.user_id = p.user_id
    LEFT JOIN worklogs w ON w.user_id = p.user_id
    LEFT JOIN adhoc_work aw ON aw.user_id = p.user_id
    LEFT JOIN capacity c ON c.user_id = p.user_id
    LEFT JOIN pull_requests pr ON LOWER(p.email) = pr.author_email
    LEFT JOIN commits cm ON LOWER(p.email) = cm.author_email
    LEFT JOIN reopened r ON r.user_id = p.user_id
  ),
  totals AS (SELECT COUNT(*)::int AS total_count FROM metrics)
  SELECT totals.total_count, page_rows.*
  FROM totals
  LEFT JOIN LATERAL (
    SELECT * FROM metrics
    ORDER BY completed_items DESC, assigned_items DESC, full_name
    LIMIT $11::int OFFSET $12::int
  ) page_rows ON TRUE
`;

function periodFromQuery(query: PerformanceUsersQuery | PerformanceDetailQuery): Period {
  const to = query.to || new Date().toISOString().slice(0, 10);
  const defaultFrom = new Date(`${to}T00:00:00.000Z`);
  defaultFrom.setUTCDate(defaultFrom.getUTCDate() - 29);
  return {
    from: query.from || defaultFrom.toISOString().slice(0, 10),
    to,
    sprintId: query.sprint_id || null,
  };
}

function parseQuery<T extends z.ZodTypeAny>(
  schema: T,
  req: Request,
  res: Response
): z.infer<T> | null {
  const parsed = schema.safeParse(req.query);
  if (!parsed.success) {
    res.status(400).json({ message: 'Parámetros de rendimiento inválidos.' });
    return null;
  }
  return parsed.data;
}

async function resolveAccess(req: Request, res: Response): Promise<PerformanceAccess | null> {
  const { companyId, projectId } = req.params;
  const user = req.user;
  if (!user) {
    res.status(401).json({ message: 'No autenticado.' });
    return null;
  }

  const { rows: projectRows } = await db.query(
    `SELECT 1 FROM projects WHERE id = $1 AND company_id = $2`,
    [projectId, companyId]
  );
  if (projectRows.length === 0) {
    res.status(404).json({ message: 'Proyecto no encontrado en esta empresa.' });
    return null;
  }

  if (user.account_type === AccountType.OWNER) {
    return { kind: 'full', userId: user.sub };
  }

  const [performancePermission, permissionManagement] = await Promise.all([
    evaluateProjectPermission(
      user.sub,
      user.account_type,
      user.access_level,
      companyId,
      projectId,
      'report.view_performance'
    ),
    evaluateProjectPermission(
      user.sub,
      user.account_type,
      user.access_level,
      companyId,
      projectId,
      'project.manage_permissions'
    ),
  ]);
  if (performancePermission || permissionManagement) {
    return { kind: 'full', userId: user.sub };
  }

  const { rows: leaderTeams } = await db.query(
    `SELECT DISTINCT t.id
     FROM teams t
     JOIN team_members tm ON tm.team_id = t.id
     LEFT JOIN roles team_role ON team_role.id = t.role_id
     LEFT JOIN team_member_role_assignments tmra
       ON tmra.team_id = tm.team_id AND tmra.user_id = tm.user_id
     LEFT JOIN roles member_role ON member_role.id = tmra.role_id
     LEFT JOIN user_role_assignments ura
       ON ura.user_id = tm.user_id AND ura.resource_type = 'PROJECT'
      AND ura.resource_id = t.project_id
     LEFT JOIN roles project_role ON project_role.id = ura.role_id
     WHERE t.project_id = $1 AND tm.user_id = $2
       AND (
         tm.is_admin = TRUE
         OR LOWER(team_role.name) = 'team leader'
         OR LOWER(member_role.name) = 'team leader'
         OR LOWER(project_role.name) = 'team leader'
       )`,
    [projectId, user.sub]
  );
  const teamIds = leaderTeams.map((row) => row.id as string);
  return teamIds.length > 0
    ? { kind: 'team_lead', userId: user.sub, teamIds }
    : { kind: 'self', userId: user.sub };
}

function isMetricRow(row: Record<string, unknown>): row is PerformanceMetricRow {
  return (
    typeof row.user_id === 'string' &&
    typeof row.full_name === 'string' &&
    typeof row.email === 'string'
  );
}

function asNumber(value: unknown): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

function mapMetricRow(row: PerformanceMetricRow): PerformanceMetricRow {
  const metrics = { ...row };
  delete metrics.total_count;
  return {
    ...metrics,
    assigned_items: asNumber(row.assigned_items),
    active_items: asNumber(row.active_items),
    completed_items: asNumber(row.completed_items),
    completion_rate: asNumber(row.completion_rate),
    story_points_completed: asNumber(row.story_points_completed),
    story_points_committed: asNumber(row.story_points_committed),
    estimated_hours: asNumber(row.estimated_hours),
    adhoc_hours: asNumber(row.adhoc_hours),
    logged_hours: asNumber(row.logged_hours),
    capacity_hours: asNumber(row.capacity_hours),
    carryover_hours: asNumber(row.carryover_hours),
    avg_cycle_time_hours: asNumber(row.avg_cycle_time_hours),
    cycle_time_sample_count: asNumber(row.cycle_time_sample_count),
    on_time_delivery_rate: asNumber(row.on_time_delivery_rate),
    on_time_completed_count: asNumber(row.on_time_completed_count),
    on_time_eligible_count: asNumber(row.on_time_eligible_count),
    blocked_items_count: asNumber(row.blocked_items_count),
    waiting_client_count: asNumber(row.waiting_client_count),
    bugs_reported_count: asNumber(row.bugs_reported_count),
    bugs_resolved_count: asNumber(row.bugs_resolved_count),
    reopened_count: asNumber(row.reopened_count),
    prs_opened_count: asNumber(row.prs_opened_count),
    prs_merged_count: asNumber(row.prs_merged_count),
    commits_count: asNumber(row.commits_count),
    teams: Array.isArray(row.teams) ? row.teams : [],
  };
}

async function queryMetrics(options: MetricQueryOptions) {
  const result = await db.query<PerformanceMetricRow & { total_count: number }>(USER_METRICS_QUERY, [
    options.companyId,
    options.projectId,
    options.from,
    options.to,
    options.sprintId,
    options.teamId || null,
    options.role || null,
    options.search || null,
    options.userId || null,
    options.managerTeamIds ?? null,
    options.limit ?? null,
    options.offset ?? null,
  ]);
  const total = asNumber(result.rows[0]?.total_count);
  const rows = result.rows.filter(isMetricRow).map(mapMetricRow);
  return { rows, total };
}

function periodOptions(
  companyId: string,
  projectId: string,
  period: Period,
  access: PerformanceAccess,
  extra: Partial<MetricQueryOptions> = {}
): MetricQueryOptions {
  return {
    companyId,
    projectId,
    ...period,
    managerTeamIds: access.kind === 'team_lead' ? access.teamIds : null,
    ...extra,
  };
}

function sum(rows: Record<string, unknown>[], key: string) {
  return rows.reduce((total, row) => total + asNumber(row[key]), 0);
}

export async function getTeamPerformance(req: Request, res: Response) {
  const parsed = parseQuery(performanceUsersQuerySchema, req, res);
  if (!parsed) return;
  const access = await resolveAccess(req, res);
  if (!access) return;
  if (access.kind === 'self') {
    return res.status(403).json({ message: 'No tienes permiso para consultar el rendimiento de equipos.' });
  }

  if (
    access.kind === 'team_lead' &&
    parsed.team_id &&
    !access.teamIds.includes(parsed.team_id)
  ) {
    return res.status(403).json({ message: 'Solo puedes consultar los equipos que lideras.' });
  }

  const { companyId, projectId } = req.params;
  const period = periodFromQuery(parsed);
  const teamParams = [projectId, access.kind === 'team_lead' ? access.teamIds : null, parsed.team_id || null];
  const teamQuery = db.query(
      `SELECT t.id AS team_id, t.name AS team_name,
              COUNT(DISTINCT tm.user_id)::int AS member_count,
              (
                SELECT jsonb_build_object('id', lead.id, 'name', lead.full_name, 'email', lead.email)
                FROM team_members lead_member
                JOIN users lead ON lead.id = lead_member.user_id
                WHERE lead_member.team_id = t.id
                  AND (
                    lead_member.is_admin = TRUE
                    OR LOWER((SELECT role.name FROM roles role WHERE role.id = t.role_id)) = 'team leader'
                    OR EXISTS (
                      SELECT 1
                      FROM team_member_role_assignments tmra
                      JOIN roles role ON role.id = tmra.role_id
                      WHERE tmra.team_id = lead_member.team_id
                        AND tmra.user_id = lead_member.user_id
                        AND LOWER(role.name) = 'team leader'
                    )
                  )
                ORDER BY lead_member.is_admin DESC, lead_member.created_at, lead.full_name
                LIMIT 1
              ) AS team_lead
       FROM teams t
       LEFT JOIN team_members tm ON tm.team_id = t.id
       WHERE t.project_id = $1
         AND ($2::uuid[] IS NULL OR t.id = ANY($2::uuid[]))
         AND ($3::uuid IS NULL OR t.id = $3::uuid)
       GROUP BY t.id, t.name
       ORDER BY t.name`,
      teamParams
    );
  const metricQuery = queryMetrics(
    periodOptions(companyId, projectId, period, access, {
      teamId: parsed.team_id,
      limit: null,
      offset: null,
    })
  );
  const [teamResult, metricResult] = await Promise.all([teamQuery, metricQuery] as const);

  const teams = teamResult.rows.map((team) => {
    const memberRows = metricResult.rows.filter((user) =>
      (user.teams as Array<{ id: string; name: string }>).some((entry) => entry.id === team.team_id)
    );
    const assignedItems = sum(memberRows, 'assigned_items');
    const completedItems = sum(memberRows, 'completed_items');
    const capacityHours = sum(memberRows, 'capacity_hours');
    const loggedHours = sum(memberRows, 'logged_hours');
    const adhocHours = sum(memberRows, 'adhoc_hours');
    const cycleSamples = sum(memberRows, 'cycle_time_sample_count');
    const weightedCycleTime = memberRows.reduce(
      (total, user) =>
        total + asNumber(user.avg_cycle_time_hours) * asNumber(user.cycle_time_sample_count),
      0
    );
    return {
      ...team,
      team_lead: team.team_lead || null,
      assigned_items: assignedItems,
      completed_items: completedItems,
      completion_rate: assignedItems > 0 ? Math.round((completedItems / assignedItems) * 100) : 0,
      story_points_completed: sum(memberRows, 'story_points_completed'),
      story_points_committed: sum(memberRows, 'story_points_committed'),
      estimated_hours: sum(memberRows, 'estimated_hours'),
      adhoc_hours: adhocHours,
      logged_hours: loggedHours,
      capacity_hours: capacityHours,
      utilization_rate: capacityHours > 0 ? Math.round((loggedHours / capacityHours) * 100) : 0,
      avg_cycle_time_hours:
        cycleSamples > 0 ? Number((weightedCycleTime / cycleSamples).toFixed(1)) : 0,
      blocked_items_count: sum(memberRows, 'blocked_items_count'),
      waiting_client_count: sum(memberRows, 'waiting_client_count'),
      carryover_hours_total: sum(memberRows, 'carryover_hours'),
      prs_merged_count: sum(memberRows, 'prs_merged_count'),
    };
  });

  return res.json({ data: teams, period });
}

export async function getUserPerformance(req: Request, res: Response) {
  const parsed = parseQuery(performanceUsersQuerySchema, req, res);
  if (!parsed) return;
  const access = await resolveAccess(req, res);
  if (!access) return;
  if (access.kind === 'self') {
    return res.status(403).json({ message: 'Consulta tu propio rendimiento desde /me.' });
  }
  if (
    access.kind === 'team_lead' &&
    parsed.team_id &&
    !access.teamIds.includes(parsed.team_id)
  ) {
    return res.status(403).json({ message: 'Solo puedes consultar miembros de tus equipos.' });
  }

  const { companyId, projectId } = req.params;
  const period = periodFromQuery(parsed);
  const offset = (parsed.page - 1) * parsed.limit;
  const result = await queryMetrics(
    periodOptions(companyId, projectId, period, access, {
      teamId: parsed.team_id,
      role: parsed.role,
      search: parsed.search,
      limit: parsed.limit,
      offset,
    })
  );
  const data = buildPaginatedResponse(result.rows, result.total, parsed.page, parsed.limit);
  return res.json({ ...data, period });
}

async function getUserDetail(
  req: Request,
  res: Response,
  userId: string,
  query: PerformanceDetailQuery,
  access: PerformanceAccess
) {
  if (access.kind === 'self' && access.userId !== userId) {
    return res.status(403).json({ message: 'No tienes permiso para consultar este perfil.' });
  }
  if (access.kind === 'team_lead' && access.userId !== userId) {
    const membership = await db.query(
        `SELECT 1 FROM team_members tm
         JOIN teams t ON t.id = tm.team_id
         WHERE tm.user_id = $1 AND t.id = ANY($2::uuid[])
         LIMIT 1`,
        [userId, access.teamIds]
      );
    if (membership.rows.length === 0) {
      return res.status(403).json({ message: 'No tienes permiso para consultar este perfil.' });
    }
  }

  const { companyId, projectId } = req.params;
  const period = periodFromQuery(query);
  const page = query.page;
  const limit = query.limit;
  const offset = (page - 1) * limit;
  const targetOptions = periodOptions(companyId, projectId, period, access, {
    userId,
    limit: 1,
    offset: 0,
  });
  const userResult = await queryMetrics(targetOptions);
  const user = userResult.rows[0];
  if (!user) {
    return res.status(404).json({ message: 'La persona no participa en este proyecto.' });
  }

  const teamId = (user.teams as Array<{ id: string; name: string }>)[0]?.id;
  const teamOptions = periodOptions(companyId, projectId, period, access, {
    teamId,
    limit: null,
    offset: null,
  });

  const [teamUsersResult, trendResult, taskResult, pullRequestResult, commitResult, todayResult] = await Promise.all([
    teamId ? queryMetrics(teamOptions) : Promise.resolve({ rows: [], total: 0 }),
    db.query(
      `SELECT CASE WHEN s.id IS NOT NULL THEN s.name
                   ELSE 'Semana ' || TO_CHAR(DATE_TRUNC('week',
                     COALESCE(wi.completed_at, wi.updated_at, wi.created_at)), 'YYYY-MM-DD')
              END AS period,
              MIN(COALESCE(wi.completed_at, wi.updated_at, wi.created_at)) AS period_date,
              COUNT(*)::int AS assigned_items,
              COUNT(*) FILTER (WHERE wi.state IN ('RESOLVED', 'CLOSED'))::int AS completed_items,
              COALESCE(SUM(wi.story_points) FILTER (
                WHERE wi.state IN ('RESOLVED', 'CLOSED') AND NOT EXISTS (
                  SELECT 1 FROM work_items child WHERE child.parent_id = wi.id
                )
              ), 0)::float AS story_points_completed
       FROM work_items wi
       LEFT JOIN sprints s ON s.id = wi.sprint_id
       WHERE wi.company_id = $1 AND wi.project_id = $2 AND wi.assigned_to = $3
         AND ($6::uuid IS NULL OR wi.sprint_id = $6::uuid)
         AND COALESCE(wi.completed_at, wi.updated_at, wi.created_at)::date
             BETWEEN $4::date AND $5::date
       GROUP BY s.id, s.name,
                CASE WHEN s.id IS NULL
                  THEN DATE_TRUNC('week', COALESCE(wi.completed_at, wi.updated_at, wi.created_at))
                  ELSE NULL
                END
       ORDER BY MIN(COALESCE(wi.completed_at, wi.updated_at, wi.created_at))`,
      [companyId, projectId, userId, period.from, period.to, period.sprintId]
    ),
    db.query(
      `SELECT wi.id, wi.backlog_order, wi.type, wi.title, wi.state,
              wi.estimated_hours::float AS estimated_hours,
              wi.remaining_hours::float AS remaining_hours,
              wi.story_points::float AS story_points,
              wi.is_waiting_client, wi.waiting_client_since,
              EXISTS (
                SELECT 1 FROM work_item_links wil
                WHERE wil.target_item_id = wi.id AND wil.link_type = 'BLOCKS'
              ) AS is_blocked,
              COALESCE(logs.logged_hours, 0)::float AS logged_hours
       FROM work_items wi
       LEFT JOIN LATERAL (
         SELECT SUM(w.hours_logged)::float AS logged_hours
         FROM user_daily_worklogs w
         WHERE w.work_item_id = wi.id AND w.user_id = wi.assigned_to
           AND w.work_date BETWEEN $4::date AND $5::date
           AND ($6::uuid IS NULL OR w.sprint_id = $6::uuid)
       ) logs ON TRUE
       WHERE wi.company_id = $1 AND wi.project_id = $2 AND wi.assigned_to = $3
         AND ($6::uuid IS NULL OR wi.sprint_id = $6::uuid)
         AND COALESCE(wi.completed_at, wi.updated_at, wi.created_at)::date
             BETWEEN $4::date AND $5::date
       ORDER BY COALESCE(wi.completed_at, wi.updated_at, wi.created_at) DESC, wi.backlog_order
       LIMIT $7 OFFSET $8`,
      [companyId, projectId, userId, period.from, period.to, period.sprintId, limit, offset]
    ),
    db.query(
      `SELECT id, title, url, status, review_state, created_at, updated_at
       FROM project_pull_requests
       WHERE company_id = $1 AND project_id = $2 AND LOWER(author_email) = LOWER($3)
         AND created_at::date BETWEEN $4::date AND $5::date
       ORDER BY updated_at DESC LIMIT 10`,
      [companyId, projectId, user.email, period.from, period.to]
    ),
    db.query(
      `SELECT sha, short_sha, message, url, branch, committed_at
       FROM project_commits
       WHERE company_id = $1 AND project_id = $2 AND LOWER(author_email) = LOWER($3)
         AND committed_at::date BETWEEN $4::date AND $5::date
       ORDER BY committed_at DESC LIMIT 10`,
      [companyId, projectId, user.email, period.from, period.to]
    ),
    db.query(
      `SELECT (
                COALESCE((
                  SELECT SUM(w.hours_logged)
                  FROM user_daily_worklogs w
                  WHERE w.company_id = $1 AND w.project_id = $2 AND w.user_id = $3
                    AND w.work_date = CURRENT_DATE
                    AND ($4::uuid IS NULL OR w.sprint_id = $4::uuid)
                ), 0)
                + COALESCE((
                  SELECT SUM(a.hours_spent)
                  FROM adhoc_activities a
                  WHERE a.company_id = $1 AND a.project_id = $2 AND a.user_id = $3
                    AND a.work_date = CURRENT_DATE
                    AND a.status IN ('PENDING_REVIEW', 'ACKNOWLEDGED')
                ), 0)
              )::float AS logged_hours,
              COALESCE((
                SELECT SUM(a.hours_spent)
                FROM adhoc_activities a
                WHERE a.company_id = $1 AND a.project_id = $2 AND a.user_id = $3
                  AND a.work_date = CURRENT_DATE
                  AND a.status <> 'REJECTED'
              ), 0)::float AS adhoc_hours,
              CASE
                WHEN EXTRACT(ISODOW FROM CURRENT_DATE) > 5
                  OR EXISTS (
                    SELECT 1 FROM employee_requests er
                    WHERE er.company_id = $1 AND er.user_id = $3
                      AND er.request_type = 'EXCUSE' AND er.status = 'APPROVED'
                      AND er.incident_date = CURRENT_DATE
                  )
                THEN 0
                ELSE COALESCE((
                  SELECT cas.daily_work_hours::float
                  FROM company_attendance_settings cas WHERE cas.company_id = $1
                ), 8.0)
              END AS capacity_hours`,
      [companyId, projectId, userId, period.sprintId]
    ),
  ]);

  const comparisonFields = [
    'completion_rate',
    'story_points_completed',
    'logged_hours',
    'avg_cycle_time_hours',
    'on_time_delivery_rate',
    'carryover_hours',
  ];
  const teamComparison =
    teamId && teamUsersResult.rows.length > 0
      ? {
          team_id: teamId,
          team_name: (user.teams as Array<{ id: string; name: string }>).find(
            (entry) => entry.id === teamId
          )?.name,
          member_count: teamUsersResult.rows.length,
          metrics: Object.fromEntries(
            comparisonFields.map((field) => [
              field,
              Number(
                (
                  teamUsersResult.rows.reduce(
                    (total, row) => total + asNumber(row[field]),
                    0
                  ) / teamUsersResult.rows.length
                ).toFixed(1)
              ),
            ])
          ),
        }
      : null;

  return res.json({
    data: {
      summary: user,
      team_comparison: teamComparison,
      trend: trendResult.rows,
      tasks: buildPaginatedResponse(
        taskResult.rows,
        user.assigned_items as number,
        page,
        limit
      ),
      pull_requests: pullRequestResult.rows,
      commits: commitResult.rows,
      today: todayResult.rows[0] || { logged_hours: 0, adhoc_hours: 0, capacity_hours: 8 },
      period,
      access_scope: access.kind,
    },
  });
}

export async function getUserPerformanceDetail(req: Request, res: Response) {
  const parsed = parseQuery(performanceDetailQuerySchema, req, res);
  if (!parsed) return;
  const access = await resolveAccess(req, res);
  if (!access) return;
  return getUserDetail(req, res, req.params.userId, parsed, access);
}

export async function getMyPerformance(req: Request, res: Response) {
  const parsed = parseQuery(performanceDetailQuerySchema, req, res);
  if (!parsed) return;
  const access = await resolveAccess(req, res);
  if (!access) return;
  return getUserDetail(req, res, access.userId, parsed, access);
}
