import { Request, Response } from 'express';
import * as XLSX from 'xlsx';
import { db } from '../../config/db';

export async function getUserPerformanceReport(req: Request, res: Response) {
  const { companyId, projectId } = req.params;
  const sprintId = typeof req.query.sprint_id === 'string' && req.query.sprint_id.trim() ? req.query.sprint_id.trim() : null;
  const fromDate = typeof req.query.from === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(req.query.from) ? req.query.from : null;
  const toDate = typeof req.query.to === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(req.query.to) ? req.query.to : null;

  const { rows } = await db.query(
    `WITH project_users AS (
       SELECT DISTINCT u.id, u.full_name, u.email,
              COALESCE(
                (SELECT r.name FROM user_role_assignments ura
                 JOIN roles r ON r.id = ura.role_id
                 WHERE ura.user_id = u.id AND ura.resource_type = 'PROJECT' AND ura.resource_id = $2
                 ORDER BY ura.created_at DESC LIMIT 1),
                (SELECT r.name FROM team_member_role_assignments tmra
                 JOIN teams t ON t.id = tmra.team_id AND t.project_id = $2
                 JOIN roles r ON r.id = tmra.role_id
                 WHERE tmra.user_id = u.id
                 ORDER BY tmra.created_at DESC LIMIT 1),
                (SELECT r.name FROM team_members tm
                 JOIN teams t ON t.id = tm.team_id AND t.project_id = $2
                 JOIN roles r ON r.id = t.role_id
                 WHERE tm.user_id = u.id
                 ORDER BY tm.is_admin DESC, tm.created_at DESC LIMIT 1),
                CASE WHEN u.account_type = 'OWNER' THEN 'Owner' ELSE 'Member' END
              ) AS role_name
       FROM users u
       WHERE u.id IN (
         SELECT ura.user_id FROM user_role_assignments ura
         WHERE ura.resource_type = 'PROJECT' AND ura.resource_id = $2
         UNION
         SELECT tm.user_id FROM team_members tm
         JOIN teams t ON t.id = tm.team_id
         WHERE t.project_id = $2
         UNION
         SELECT c.owner_id FROM companies c WHERE c.id = $1
       )
     ),
     filtered_items AS (
       SELECT wi.*
       FROM work_items wi
       WHERE wi.company_id = $1
         AND wi.project_id = $2
         AND ($3::uuid IS NULL OR wi.sprint_id = $3::uuid)
         AND ($4::date IS NULL OR wi.created_at >= $4::date)
         AND ($5::date IS NULL OR wi.created_at < ($5::date + INTERVAL '1 day'))
     )
     SELECT
       pu.id,
       pu.id AS user_id,
       pu.full_name,
       pu.email,
       pu.role_name,
       COUNT(fi.id)::int AS total_assigned,
       COUNT(fi.id) FILTER (WHERE fi.state IN ('RESOLVED', 'CLOSED'))::int AS total_completed,
       COUNT(fi.id) FILTER (WHERE fi.type = 'TASK')::int AS tasks,
       COUNT(fi.id) FILTER (WHERE fi.type = 'ISSUE')::int AS issues,
       COUNT(fi.id) FILTER (WHERE fi.type = 'BUG')::int AS bugs,
       COUNT(fi.id) FILTER (WHERE fi.type = 'USER_STORY')::int AS user_stories,
       COUNT(fi.id) FILTER (WHERE fi.type = 'BUG' AND fi.state IN ('RESOLVED', 'CLOSED'))::int AS bugs_resolved,
       COUNT(fi.id) FILTER (WHERE fi.assigned_by_system = TRUE AND fi.state IN ('RESOLVED', 'CLOSED'))::int AS auto_assigned_completed,
       ROUND(
         COALESCE(
           SUM(COALESCE(fi.effort, fi.story_points, 0))
           FILTER (WHERE fi.state IN ('RESOLVED', 'CLOSED')),
           0
         )::numeric,
         1
       )::float AS total_effort_points,
       ROUND(
         AVG(GREATEST(0, EXTRACT(EPOCH FROM (fi.completed_at - fi.started_at))
             - fi.total_paused_seconds
             - CASE WHEN fi.is_waiting_client AND fi.waiting_client_since IS NOT NULL
               THEN EXTRACT(EPOCH FROM (NOW() - fi.waiting_client_since)) ELSE 0 END) / 3600.0)
         FILTER (WHERE fi.completed_at IS NOT NULL AND fi.started_at IS NOT NULL AND fi.completed_at >= fi.started_at)::numeric,
         1
       )::float AS avg_cycle_time_hours,
       ROUND(
         AVG(EXTRACT(EPOCH FROM (fi.completed_at - fi.created_at)) / 3600.0)
         FILTER (WHERE fi.completed_at IS NOT NULL AND fi.completed_at >= fi.created_at)::numeric,
         1
       )::float AS avg_lead_time_hours
     FROM project_users pu
     LEFT JOIN filtered_items fi ON fi.assigned_to = pu.id
     GROUP BY pu.id, pu.full_name, pu.email, pu.role_name
     ORDER BY total_completed DESC, total_assigned DESC, pu.full_name ASC`,
    [companyId, projectId, sprintId, fromDate, toDate]
  );

  const users = rows.map((r) => ({
    ...r,
    completion_rate:
      r.total_assigned > 0 ? Math.round((r.total_completed / r.total_assigned) * 100) : 0,
    avg_cycle_time_hours: r.avg_cycle_time_hours ?? 0,
    avg_lead_time_hours: r.avg_lead_time_hours ?? 0,
  }));

  const totalAssigned = users.reduce((a, u) => a + u.total_assigned, 0);
  const totalCompleted = users.reduce((a, u) => a + u.total_completed, 0);
  const bugsResolved = users.reduce((a, u) => a + u.bugs_resolved, 0);
  const cycleUsers = users.filter((u) => u.avg_cycle_time_hours > 0);
  const avgCycle =
    cycleUsers.length > 0
      ? Number(
          (
            cycleUsers.reduce((a, u) => a + u.avg_cycle_time_hours, 0) / cycleUsers.length
          ).toFixed(1)
        )
      : 0;

  return res.json({
    summary: {
      total_assigned: totalAssigned,
      total_completed: totalCompleted,
      bugs_resolved: bugsResolved,
      avg_cycle_time_hours: avgCycle,
      completion_rate: totalAssigned > 0 ? Math.round((totalCompleted / totalAssigned) * 100) : 0,
    },
    data: users,
  });
}

export async function getProjectOverviewReport(req: Request, res: Response) {
  const { companyId, projectId } = req.params;
  const sprintId =
    typeof req.query.sprint_id === 'string' && req.query.sprint_id.trim()
      ? req.query.sprint_id.trim()
      : null;
  const fromDate =
    typeof req.query.from === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(req.query.from)
      ? req.query.from
      : null;
  const toDate =
    typeof req.query.to === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(req.query.to)
      ? req.query.to
      : null;

  const [kpiRes, typeRes, stateRes, blockersRes, activeBlocksRes] = await Promise.all([
    db.query(
      `SELECT COUNT(*)::int AS total_items,
              COUNT(*) FILTER (WHERE state IN ('RESOLVED', 'CLOSED'))::int AS completed_items,
              ROUND(
                AVG(GREATEST(0, EXTRACT(EPOCH FROM (completed_at - started_at))
                    - total_paused_seconds
                    - CASE WHEN is_waiting_client AND waiting_client_since IS NOT NULL
                      THEN EXTRACT(EPOCH FROM (NOW() - waiting_client_since)) ELSE 0 END) / 3600.0)
                FILTER (WHERE completed_at IS NOT NULL AND started_at IS NOT NULL AND completed_at >= started_at)::numeric,
                1
              )::float AS avg_cycle_time_hours,
              ROUND(
                AVG(EXTRACT(EPOCH FROM (completed_at - created_at)) / 3600.0)
                FILTER (WHERE completed_at IS NOT NULL AND completed_at >= created_at)::numeric,
                1
              )::float AS avg_lead_time_hours
       FROM work_items
       WHERE company_id = $1 AND project_id = $2
         AND ($3::uuid IS NULL OR sprint_id = $3::uuid)
         AND ($4::date IS NULL OR created_at >= $4::date)
         AND ($5::date IS NULL OR created_at < ($5::date + INTERVAL '1 day'))`,
      [companyId, projectId, sprintId, fromDate, toDate]
    ),
    db.query(
      `SELECT type AS name, COUNT(*)::int AS count
       FROM work_items
       WHERE company_id = $1 AND project_id = $2
         AND ($3::uuid IS NULL OR sprint_id = $3::uuid)
         AND ($4::date IS NULL OR created_at >= $4::date)
         AND ($5::date IS NULL OR created_at < ($5::date + INTERVAL '1 day'))
       GROUP BY type`,
      [companyId, projectId, sprintId, fromDate, toDate]
    ),
    db.query(
      `SELECT state AS name, COUNT(*)::int AS count
       FROM work_items
       WHERE company_id = $1 AND project_id = $2
         AND ($3::uuid IS NULL OR sprint_id = $3::uuid)
         AND ($4::date IS NULL OR created_at >= $4::date)
         AND ($5::date IS NULL OR created_at < ($5::date + INTERVAL '1 day'))
       GROUP BY state`,
      [companyId, projectId, sprintId, fromDate, toDate]
    ),
    db.query(
      `SELECT b.id, b.backlog_order, b.type, b.title, b.state,
              u.full_name AS assignee_name,
              COUNT(l.id)::int AS blocking_count
       FROM work_item_links l
       JOIN work_items b ON b.id = l.source_item_id
       LEFT JOIN users u ON u.id = b.assigned_to
       WHERE l.link_type = 'BLOCKS'
         AND b.company_id = $1
         AND b.project_id = $2
         AND b.state NOT IN ('RESOLVED', 'CLOSED')
       GROUP BY b.id, b.backlog_order, b.type, b.title, b.state, u.full_name
       ORDER BY blocking_count DESC, b.backlog_order ASC
       LIMIT 5`,
      [companyId, projectId]
    ),
    db.query(
      `SELECT COUNT(*)::int AS cnt
       FROM work_item_links l
       JOIN work_items b ON b.id = l.source_item_id
       WHERE l.link_type = 'BLOCKS'
         AND b.company_id = $1
         AND b.project_id = $2
         AND b.state NOT IN ('RESOLVED', 'CLOSED')`,
      [companyId, projectId]
    ),
  ]);

  const kpi = kpiRes.rows[0] || {
    total_items: 0,
    completed_items: 0,
    avg_cycle_time_hours: 0,
    avg_lead_time_hours: 0,
  };
  const completionRate =
    kpi.total_items > 0 ? Math.round((kpi.completed_items / kpi.total_items) * 100) : 0;

  return res.json({
    kpis: {
      total_items: kpi.total_items,
      completed_items: kpi.completed_items,
      completion_rate: completionRate,
      avg_cycle_time_hours: kpi.avg_cycle_time_hours ?? 0,
      avg_lead_time_hours: kpi.avg_lead_time_hours ?? 0,
      active_blocks_count: activeBlocksRes.rows[0]?.cnt ?? 0,
    },
    by_type: typeRes.rows,
    by_state: stateRes.rows,
    top_blockers: blockersRes.rows,
  });
}

export async function getSprintBurndownReport(req: Request, res: Response) {
  const { companyId, projectId } = req.params;
  let sprintId =
    typeof req.query.sprint_id === 'string' && req.query.sprint_id.trim()
      ? req.query.sprint_id.trim()
      : null;

  let sprintRes;
  if (sprintId) {
    sprintRes = await db.query(
      `SELECT id, name, to_char(start_date, 'YYYY-MM-DD') AS start_date, to_char(end_date, 'YYYY-MM-DD') AS end_date
       FROM sprints WHERE id = $1 AND project_id = $2`,
      [sprintId, projectId]
    );
  } else {
    sprintRes = await db.query(
      `SELECT id, name, to_char(start_date, 'YYYY-MM-DD') AS start_date, to_char(end_date, 'YYYY-MM-DD') AS end_date
       FROM sprints WHERE project_id = $1
       ORDER BY CASE status WHEN 'ACTIVE' THEN 1 WHEN 'COMPLETED' THEN 2 ELSE 3 END, start_date DESC
       LIMIT 1`,
      [projectId]
    );
  }

  if (sprintRes.rows.length === 0) {
    return res.json({ sprint: null, total_points: 0, series: [] });
  }
  const sprint = sprintRes.rows[0];
  sprintId = sprint.id;

  const itemsRes = await db.query(
    `SELECT COALESCE(effort, story_points, 1)::float AS pts,
            state,
            to_char(completed_at, 'YYYY-MM-DD') AS completed_day
     FROM work_items
     WHERE company_id = $1 AND project_id = $2 AND sprint_id = $3`,
    [companyId, projectId, sprintId]
  );

  const totalPoints = itemsRes.rows.reduce((sum, r) => sum + Number(r.pts || 0), 0);
  const start = new Date(`${sprint.start_date}T00:00:00Z`);
  const end = new Date(`${sprint.end_date}T00:00:00Z`);
  const totalDays = Math.max(1, Math.round((end.getTime() - start.getTime()) / 86400000));
  const todayStr = new Date().toISOString().slice(0, 10);

  const series: { date: string; ideal_remaining_points: number; actual_remaining_points: number | null }[] = [];
  for (let i = 0; i <= Math.min(totalDays, 60); i++) {
    const d = new Date(start.getTime() + i * 86400000);
    const dayStr = d.toISOString().slice(0, 10);
    const ideal = Number((totalPoints * (1 - i / totalDays)).toFixed(1));
    let actual: number | null = null;
    if (dayStr <= todayStr) {
      const done = itemsRes.rows
        .filter(
          (r) =>
            (r.state === 'RESOLVED' || r.state === 'CLOSED') &&
            r.completed_day &&
            r.completed_day <= dayStr
        )
        .reduce((sum, r) => sum + Number(r.pts || 0), 0);
      actual = Number(Math.max(0, totalPoints - done).toFixed(1));
    }
    series.push({
      date: dayStr.slice(5), // MM-DD
      ideal_remaining_points: ideal,
      actual_remaining_points: actual,
    });
  }

  return res.json({
    sprint,
    total_points: Number(totalPoints.toFixed(1)),
    series,
  });
}

export async function exportProjectReport(req: Request, res: Response) {
  const { companyId, projectId } = req.params;
  const type = req.query.type === 'overview' ? 'overview' : 'performance';
  const format = req.query.format === 'xlsx' ? 'xlsx' : 'csv';
  const sprintId =
    typeof req.query.sprint_id === 'string' && req.query.sprint_id.trim()
      ? req.query.sprint_id.trim()
      : null;

  let sheetData: Record<string, unknown>[] = [];
  let sheetName = 'Reporte';

  if (type === 'overview') {
    sheetName = 'Resumen';
    const { rows } = await db.query(
      `SELECT backlog_order AS "ID", type AS "Tipo", title AS "Titulo", state AS "Estado",
              priority AS "Prioridad", COALESCE(story_points, 0)::float AS "StoryPoints",
              COALESCE(effort, 0)::float AS "Esfuerzo",
              assigned_by_system AS "AutoAsignada",
              created_at AS "Creada", completed_at AS "Completada"
       FROM work_items
       WHERE company_id = $1 AND project_id = $2
         AND ($3::uuid IS NULL OR sprint_id = $3::uuid)
       ORDER BY backlog_order ASC`,
      [companyId, projectId, sprintId]
    );
    sheetData = rows;
  } else {
    sheetName = 'Rendimiento';
    const { rows } = await db.query(
      `SELECT u.full_name AS "Empleado", u.email AS "Correo",
              COUNT(wi.id)::int AS "Asignadas",
              COUNT(wi.id) FILTER (WHERE wi.state IN ('RESOLVED', 'CLOSED'))::int AS "Completadas",
              COUNT(wi.id) FILTER (WHERE wi.assigned_by_system = TRUE AND wi.state IN ('RESOLVED', 'CLOSED'))::int AS "AutoAsignadas",
              COALESCE(SUM(COALESCE(wi.effort, wi.story_points, 0)) FILTER (WHERE wi.state IN ('RESOLVED', 'CLOSED')), 0)::float AS "EsfuerzoTotal"
       FROM users u
       JOIN work_items wi ON wi.assigned_to = u.id
       WHERE wi.company_id = $1 AND wi.project_id = $2
         AND ($3::uuid IS NULL OR wi.sprint_id = $3::uuid)
       GROUP BY u.id, u.full_name, u.email
       ORDER BY "Completadas" DESC`,
      [companyId, projectId, sprintId]
    );
    sheetData = rows;
  }

  const wb = XLSX.utils.book_new();
  const ws = XLSX.utils.json_to_sheet(sheetData);
  XLSX.utils.book_append_sheet(wb, ws, sheetName);

  if (format === 'xlsx') {
    const buf = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
    res.setHeader(
      'Content-Type',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
    );
    res.setHeader('Content-Disposition', `attachment; filename="reporte-${type}.xlsx"`);
    return res.send(buf);
  }
  const csv = XLSX.utils.sheet_to_csv(ws);
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="reporte-${type}.csv"`);
  return res.send(csv);
}
