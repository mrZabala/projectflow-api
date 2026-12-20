import { Request, Response } from 'express';
import { PoolClient } from 'pg';
import { db } from '../../config/db';
import { AccountType, AuditSeverity, NotificationType } from '../../constants/enums';
import { evaluateProjectPermission } from '../../middlewares/permission.middleware';
import { createNotification } from '../notifications/notificationHelper';
import { logAudit } from '../../utils/auditLogger';
import { createWorklogSchema, bulkAssignSchema } from './capacity.schemas';

interface SprintRow {
  id: string;
  company_id: string;
  project_id: string;
  name: string;
  status: string;
  start_date: string;
  end_date: string;
  capacity_hours: number | null;
  capacity_points: number | null;
}

function dateUtc(value: string) {
  const [year, month, day] = value.split('-').map(Number);
  return new Date(Date.UTC(year, month - 1, day));
}

function businessDays(start: string, end: string) {
  if (end < start) return 0;
  let total = 0;
  const cursor = dateUtc(start);
  const last = dateUtc(end);
  while (cursor <= last) {
    const weekday = cursor.getUTCDay();
    if (weekday !== 0 && weekday !== 6) total++;
    cursor.setUTCDate(cursor.getUTCDate() + 1);
  }
  return total;
}

function isBusinessDay(date: string) {
  const weekday = dateUtc(date).getUTCDay();
  return weekday !== 0 && weekday !== 6;
}

async function getDailyHours(companyId: string) {
  const { rows } = await db.query(
    `SELECT daily_work_hours::float AS daily_work_hours
     FROM company_attendance_settings WHERE company_id = $1`,
    [companyId]
  );
  return Number(rows[0]?.daily_work_hours || 8);
}

async function getSprintCapacitySnapshot(companyId: string, projectId: string, sprintId: string) {
  const { rows: sprintRows } = await db.query(
    `SELECT s.id, p.company_id, s.project_id, s.name, s.status,
            to_char(s.start_date, 'YYYY-MM-DD') AS start_date,
            to_char(s.end_date, 'YYYY-MM-DD') AS end_date,
            s.capacity_hours::float AS capacity_hours,
            s.capacity_points::float AS capacity_points
     FROM sprints s
     JOIN projects p ON p.id = s.project_id
     WHERE s.id = $1 AND s.project_id = $2 AND p.company_id = $3`,
    [sprintId, projectId, companyId]
  );
  const sprint = sprintRows[0] as SprintRow | undefined;
  if (!sprint) return null;

  const dailyHours = await getDailyHours(companyId);
  const todayRes = await db.query(`SELECT CURRENT_DATE::text AS today`);
  const today = String(todayRes.rows[0].today).slice(0, 10);
  const yesterday = dateUtc(today);
  yesterday.setUTCDate(yesterday.getUTCDate() - 1);
  const yesterdayStr = yesterday.toISOString().slice(0, 10);
  const totalWorkingDays = businessDays(sprint.start_date, sprint.end_date);
  const elapsedWorkingDays = businessDays(sprint.start_date, yesterdayStr);
  const futureWorkingDays = businessDays(today > sprint.start_date ? today : sprint.start_date, sprint.end_date);
  const nominalCapacity = sprint.capacity_hours ?? totalWorkingDays * dailyHours;
  const expectedHoursToDate = Math.min(nominalCapacity, elapsedWorkingDays * dailyHours);
  const sprintIsActiveToday = today >= sprint.start_date && today <= sprint.end_date && isBusinessDay(today);

  const [teamRes, worklogRes, itemRes] = await Promise.all([
    db.query(
      `SELECT DISTINCT u.id AS user_id, u.full_name
       FROM users u
       WHERE u.status = 'ACTIVE' AND (
         (u.company_id = $1 AND (
           EXISTS (SELECT 1 FROM user_role_assignments ura
                   WHERE ura.user_id = u.id AND ura.resource_type = 'PROJECT' AND ura.resource_id = $2)
           OR EXISTS (SELECT 1 FROM team_members tm JOIN teams t ON t.id = tm.team_id
                      WHERE tm.user_id = u.id AND t.project_id = $2)
           OR EXISTS (SELECT 1 FROM sprint_participants sp
                      WHERE sp.user_id = u.id AND sp.sprint_id = $3)
         ))
         OR u.id = (SELECT owner_id FROM companies WHERE id = $1)
       )
       ORDER BY u.full_name`,
      [companyId, projectId, sprintId]
    ),
    db.query(
      `SELECT user_id,
              COALESCE(SUM(hours) FILTER (WHERE work_date < CURRENT_DATE), 0)::float AS logged_before_today,
              COALESCE(SUM(hours) FILTER (WHERE work_date = CURRENT_DATE), 0)::float AS logged_today,
              COALESCE(SUM(hours), 0)::float AS logged_total
       FROM (
         SELECT user_id, work_date, hours_logged AS hours
         FROM user_daily_worklogs
         WHERE company_id = $1 AND sprint_id = $2
           AND work_date BETWEEN $3::date AND LEAST($4::date, CURRENT_DATE)
         UNION ALL
         SELECT user_id, work_date, hours_spent AS hours
         FROM adhoc_activities
         WHERE company_id = $1 AND project_id = $5
           AND status IN ('PENDING_REVIEW', 'ACKNOWLEDGED')
           AND work_date BETWEEN $3::date AND LEAST($4::date, CURRENT_DATE)
       ) activity_hours
       GROUP BY user_id`,
      [companyId, sprintId, sprint.start_date, sprint.end_date, projectId]
    ),
    db.query(
      `SELECT assigned_to AS user_id,
              COALESCE(SUM(COALESCE(remaining_hours, estimated_hours, 0)), 0)::float AS remaining_hours
       FROM work_items
       WHERE company_id = $1 AND project_id = $2 AND sprint_id = $3
         AND state NOT IN ('RESOLVED', 'CLOSED') AND assigned_to IS NOT NULL
       GROUP BY assigned_to`,
      [companyId, projectId, sprintId]
    ),
  ]);
  const worklogs = new Map<string, { before: number; today: number; total: number }>();
  for (const row of worklogRes.rows) {
    worklogs.set(row.user_id, {
      before: Number(row.logged_before_today),
      today: Number(row.logged_today),
      total: Number(row.logged_total),
    });
  }
  const assigned = new Map<string, number>();
  for (const row of itemRes.rows) assigned.set(row.user_id, Number(row.remaining_hours));

  const team = teamRes.rows.map((member) => {
    const worklog = worklogs.get(member.user_id) || { before: 0, today: 0, total: 0 };
    const carryover = Math.max(0, expectedHoursToDate - worklog.before);
    const todayTarget = sprintIsActiveToday ? dailyHours + carryover : 0;
    const assignedHours = assigned.get(member.user_id) || 0;
    const remainingCapacity = Math.max(0, nominalCapacity - worklog.total);
    const availableToday = Math.max(
      0,
      Math.min(Math.max(0, todayTarget - worklog.today), Math.max(0, remainingCapacity - assignedHours))
    );
    return {
      user_id: member.user_id,
      full_name: member.full_name,
      logged_hours_to_date: worklog.total,
      logged_hours_today: worklog.today,
      expected_hours_to_date: expectedHoursToDate,
      carryover_hours: carryover,
      today_target_hours: todayTarget,
      assigned_remaining_hours: assignedHours,
      available_hours_today: availableToday,
    };
  });
  const loggedHours = worklogRes.rows.reduce(
    (total, row) => total + Number(row.logged_total),
    0
  );
  const committedHours = itemRes.rows.reduce(
    (total, row) => total + Number(row.remaining_hours),
    0
  );
  return {
    sprint,
    daily_work_hours: dailyHours,
    business_days: totalWorkingDays,
    elapsed_business_days: elapsedWorkingDays,
    capacity_hours: nominalCapacity,
    capacity_points: sprint.capacity_points,
    logged_hours: loggedHours,
    committed_remaining_hours: committedHours,
    remaining_capacity_hours: Math.max(0, nominalCapacity - loggedHours),
    available_capacity_hours: Math.max(0, nominalCapacity - loggedHours - committedHours),
    team,
    future_working_days: futureWorkingDays,
  };
}

export async function getSprintCapacity(req: Request, res: Response) {
  const { companyId, projectId, sprintId } = req.params;
  const capacity = await getSprintCapacitySnapshot(companyId, projectId, sprintId);
  if (!capacity) return res.status(404).json({ message: 'Sprint no encontrado en este proyecto.' });
  return res.json({ data: capacity });
}

export async function getProjectCapacityUsers(req: Request, res: Response) {
  const { companyId, projectId } = req.params;
  const dailyHours = await getDailyHours(companyId);
  const today = await db.query(`SELECT CURRENT_DATE::text AS today`);
  const { rows } = await db.query(
    `WITH project_users AS (
       SELECT DISTINCT u.id, u.full_name, u.email
       FROM users u
       WHERE u.status = 'ACTIVE' AND (
         (u.company_id = $1 AND (
           EXISTS (SELECT 1 FROM user_role_assignments ura
                   WHERE ura.user_id = u.id AND ura.resource_type = 'PROJECT' AND ura.resource_id = $2)
           OR EXISTS (SELECT 1 FROM team_members tm JOIN teams t ON t.id = tm.team_id
                      WHERE tm.user_id = u.id AND t.project_id = $2)
         ))
         OR u.id = (SELECT owner_id FROM companies WHERE id = $1)
       )
     )
     SELECT pu.id AS user_id, pu.full_name, pu.email,
            COALESCE(w.logged_hours_today, 0)::float AS logged_hours_today,
            COALESCE(a.assigned_remaining_hours, 0)::float AS assigned_remaining_hours,
            GREATEST(0, CASE WHEN EXTRACT(ISODOW FROM CURRENT_DATE) <= 5 THEN $3::numeric ELSE 0 END - COALESCE(w.logged_hours_today, 0)
              - COALESCE(a.assigned_remaining_hours, 0))::float AS available_hours_today
     FROM project_users pu
     LEFT JOIN (
       SELECT user_id, SUM(hours) AS logged_hours_today
       FROM (
         SELECT user_id, hours_logged AS hours
         FROM user_daily_worklogs
         WHERE company_id = $1 AND work_date = CURRENT_DATE
         UNION ALL
         SELECT user_id, hours_spent AS hours
         FROM adhoc_activities
         WHERE company_id = $1 AND project_id = $2 AND work_date = CURRENT_DATE
           AND status IN ('PENDING_REVIEW', 'ACKNOWLEDGED')
       ) daily_hours
       GROUP BY user_id
     ) w ON w.user_id = pu.id
     LEFT JOIN (
       SELECT assigned_to AS user_id,
              SUM(COALESCE(remaining_hours, estimated_hours, 0)) AS assigned_remaining_hours
       FROM work_items
       WHERE company_id = $1 AND project_id = $2 AND state NOT IN ('RESOLVED', 'CLOSED')
         AND assigned_to IS NOT NULL
       GROUP BY assigned_to
     ) a ON a.user_id = pu.id
     ORDER BY pu.full_name`,
    [companyId, projectId, dailyHours]
  );
  return res.json({ data: rows, daily_work_hours: dailyHours, work_date: today.rows[0].today });
}

export async function getMyCapacity(req: Request, res: Response) {
  const { companyId } = req.params;
  const user = req.user!;
  const dailyHours = await getDailyHours(companyId);
  const { rows } = await db.query(
    `WITH user_sprint_worklogs AS (
       SELECT s.id AS sprint_id,
             COALESCE(SUM(w.hours) FILTER (WHERE w.work_date < CURRENT_DATE), 0)::float AS logged_before_today,
             COALESCE(SUM(w.hours) FILTER (WHERE w.work_date = CURRENT_DATE), 0)::float AS logged_today,
             COALESCE(SUM(w.hours), 0)::float AS logged_hours
       FROM sprints s
       JOIN projects p ON p.id = s.project_id AND p.company_id = $1
      LEFT JOIN (
        SELECT company_id, project_id, sprint_id, user_id, work_date, hours_logged AS hours
        FROM user_daily_worklogs
        WHERE company_id = $1
        UNION ALL
        SELECT company_id, project_id, NULL::uuid AS sprint_id, user_id, work_date, hours_spent AS hours
        FROM adhoc_activities
        WHERE company_id = $1 AND status IN ('PENDING_REVIEW', 'ACKNOWLEDGED')
      ) w ON w.user_id = $2
        AND (
          w.sprint_id = s.id
          OR (w.sprint_id IS NULL AND w.project_id = s.project_id)
        )
        AND w.work_date BETWEEN s.start_date AND LEAST(s.end_date, CURRENT_DATE)
       GROUP BY s.id
     ),
     user_sprint_items AS (
       SELECT sprint_id,
              COALESCE(SUM(COALESCE(remaining_hours, estimated_hours, 0)), 0)::float AS assigned_remaining_hours
       FROM work_items
       WHERE company_id = $1 AND assigned_to = $2 AND state NOT IN ('RESOLVED', 'CLOSED')
       GROUP BY sprint_id
     )
     SELECT s.id AS sprint_id, s.name AS sprint_name, s.status,
            to_char(s.start_date, 'YYYY-MM-DD') AS start_date,
            to_char(s.end_date, 'YYYY-MM-DD') AS end_date,
            s.capacity_hours::float AS configured_capacity_hours,
            COALESCE(w.logged_before_today, 0)::float AS logged_before_today,
            COALESCE(w.logged_today, 0)::float AS logged_today,
            COALESCE(w.logged_hours, 0)::float AS logged_hours,
            COALESCE(wi.assigned_remaining_hours, 0)::float AS assigned_remaining_hours
     FROM sprints s
     JOIN projects p ON p.id = s.project_id AND p.company_id = $1
     LEFT JOIN user_sprint_worklogs w ON w.sprint_id = s.id
     LEFT JOIN user_sprint_items wi ON wi.sprint_id = s.id
     WHERE s.status = 'ACTIVE'
       AND (
         EXISTS (SELECT 1 FROM sprint_participants sp WHERE sp.sprint_id = s.id AND sp.user_id = $2)
         OR EXISTS (SELECT 1 FROM work_items assigned WHERE assigned.sprint_id = s.id AND assigned.assigned_to = $2)
         OR $3::boolean
       )
     GROUP BY s.id
     ORDER BY s.end_date`,
    [companyId, user.sub, user.account_type === AccountType.OWNER]
  );
  const today = await db.query(`SELECT CURRENT_DATE::text AS today`);
  const day = String(today.rows[0].today).slice(0, 10);
  const yesterday = dateUtc(day);
  yesterday.setUTCDate(yesterday.getUTCDate() - 1);
  const availableSprints = rows.map((sprint) => {
    const totalDays = businessDays(sprint.start_date, sprint.end_date);
    const elapsedDays = businessDays(sprint.start_date, yesterday.toISOString().slice(0, 10));
    const capacityHours = Number(sprint.configured_capacity_hours ?? totalDays * dailyHours);
    const loggedHours = Number(sprint.logged_hours);
    const expectedHoursToDate = Math.min(capacityHours, elapsedDays * dailyHours);
    const carryoverHours = Math.max(0, expectedHoursToDate - Number(sprint.logged_before_today));
    const sprintIsActiveToday = day >= sprint.start_date && day <= sprint.end_date && isBusinessDay(day);
    const todayTargetHours = sprintIsActiveToday ? dailyHours + carryoverHours : 0;
    const assignedRemainingHours = Number(sprint.assigned_remaining_hours);
    return {
      sprint_id: sprint.sprint_id,
      sprint_name: sprint.sprint_name,
      capacity_hours: capacityHours,
      logged_hours: loggedHours,
      logged_hours_today: Number(sprint.logged_today),
      carryover_hours: carryoverHours,
      today_target_hours: todayTargetHours,
      overtime_hours_today: Math.max(0, Number(sprint.logged_today) - todayTargetHours),
      assigned_remaining_hours: assignedRemainingHours,
      remaining_capacity_hours: Math.max(0, capacityHours - loggedHours),
      available_hours_today: Math.max(
        0,
        Math.min(
          Math.max(0, todayTargetHours - Number(sprint.logged_today)),
          Math.max(0, capacityHours - loggedHours - assignedRemainingHours)
        )
      ),
    };
  });
  const todayLogs = await db.query(
    `SELECT (
       COALESCE((
         SELECT SUM(hours_logged) FROM user_daily_worklogs
         WHERE company_id = $1 AND user_id = $2 AND work_date = CURRENT_DATE
       ), 0)
       + COALESCE((
         SELECT SUM(hours_spent) FROM adhoc_activities
         WHERE company_id = $1 AND user_id = $2 AND work_date = CURRENT_DATE
           AND status IN ('PENDING_REVIEW', 'ACKNOWLEDGED')
       ), 0)
     )::float AS logged_hours_today`,
    [companyId, user.sub]
  );
  const todayTargetHours = Math.max(
    isBusinessDay(day) ? dailyHours : 0,
    ...availableSprints.map((sprint) => sprint.today_target_hours)
  );
  const assignedTasks = await db.query(
    `SELECT COUNT(*)::int AS active_tasks,
            COALESCE(SUM(COALESCE(remaining_hours, estimated_hours, 0)), 0)::float AS active_hours
     FROM work_items
     WHERE company_id = $1 AND assigned_to = $2 AND state NOT IN ('RESOLVED', 'CLOSED')`,
    [companyId, user.sub]
  );
  return res.json({
    data: {
      daily_work_hours: dailyHours,
      logged_hours_today: Number(todayLogs.rows[0].logged_hours_today),
      today_target_hours: todayTargetHours,
      overtime_hours_today: Math.max(
        0,
        Number(todayLogs.rows[0].logged_hours_today) - todayTargetHours
      ),
      active_tasks: assignedTasks.rows[0].active_tasks,
      active_hours: Number(assignedTasks.rows[0].active_hours),
      sprints: availableSprints,
    },
  });
}

export async function createWorklog(req: Request, res: Response) {
  const { companyId, projectId, itemId } = req.params;
  const user = req.user!;
  const parsed = createWorklogSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ message: 'Datos del worklog inválidos.' });
  const currentDate = await db.query(`SELECT CURRENT_DATE::text AS today`);
  const today = String(currentDate.rows[0].today).slice(0, 10);
  const workDate = parsed.data.work_date || today;
  const { rows: items } = await db.query(
    `SELECT id, title, sprint_id, assigned_to
     FROM work_items WHERE id = $1 AND company_id = $2 AND project_id = $3`,
    [itemId, companyId, projectId]
  );
  if (!items.length) return res.status(404).json({ message: 'Tarea no encontrada en este proyecto.' });
  const canEdit = await evaluateProjectPermission(
    user.sub,
    user.account_type,
    user.access_level,
    companyId,
    projectId,
    'workitem.edit'
  );
  if (items[0].assigned_to !== user.sub && !canEdit) {
    return res.status(403).json({ message: 'Solo puedes registrar horas en tus tareas asignadas.' });
  }
  if (workDate > today) {
    return res.status(400).json({ message: 'No puedes registrar horas en una fecha futura.' });
  }
  const { rows } = await db.query(
    `INSERT INTO user_daily_worklogs (
       company_id, project_id, sprint_id, user_id, work_item_id, work_date, hours_logged, note
     )
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
     RETURNING id, work_date, hours_logged::float AS hours_logged, note, created_at`,
    [
      companyId,
      projectId,
      items[0].sprint_id,
      user.sub,
      itemId,
      workDate,
      parsed.data.hours_logged,
      parsed.data.note || null,
    ]
  );
  await logAudit(db, req, {
    companyId,
    projectId,
    action: 'WORKLOG_CREATED',
    entityType: 'WORK_ITEM',
    entityId: itemId,
    after: { worklog_id: rows[0].id, hours_logged: parsed.data.hours_logged, work_date: workDate },
    severity: AuditSeverity.INFO,
  });
  return res.status(201).json({ message: 'Horas registradas.', data: rows[0] });
}

export async function bulkAssignWorkItems(req: Request, res: Response) {
  const { companyId, projectId } = req.params;
  const parsed = bulkAssignSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ message: 'Selección de tareas inválida.' });
  const { item_ids: itemIds, assigned_to: assignedTo } = parsed.data;
  const user = req.user!;
  if (assignedTo) {
    const member = await db.query(
      `SELECT 1 FROM users u
       WHERE u.id = $1 AND u.status = 'ACTIVE'
         AND (
           (u.account_type = 'OWNER' AND u.id = (SELECT owner_id FROM companies WHERE id = $2))
           OR (u.company_id = $2 AND (
             EXISTS (SELECT 1 FROM user_role_assignments ura
                     WHERE ura.user_id = u.id AND ura.resource_type = 'PROJECT' AND ura.resource_id = $3)
             OR EXISTS (SELECT 1 FROM team_members tm JOIN teams t ON t.id = tm.team_id
                        WHERE tm.user_id = u.id AND t.project_id = $3)
           ))
         )`,
      [assignedTo, companyId, projectId]
    );
    if (!member.rows.length) return res.status(400).json({ message: 'El responsable no es miembro activo de este proyecto.' });
  }

  const client: PoolClient = await db.connect();
  let updatedRows: Array<{ id: string; title: string; backlog_order: number }> = [];
  let previousAssignments: Array<{ id: string; assigned_to: string | null }> = [];
  try {
    await client.query('BEGIN');
    const selected = await client.query(
      `SELECT id, title, backlog_order, assigned_to
       FROM work_items
       WHERE id = ANY($1::uuid[]) AND company_id = $2 AND project_id = $3
       FOR UPDATE`,
      [itemIds, companyId, projectId]
    );
    if (selected.rows.length !== itemIds.length) {
      await client.query('ROLLBACK');
      return res.status(400).json({ message: 'Una o más tareas no pertenecen a este proyecto.' });
    }
    previousAssignments = selected.rows.map((row) => ({ id: row.id, assigned_to: row.assigned_to }));
    const { rows } = await client.query(
      `UPDATE work_items
       SET assigned_to = $1, assigned_by_system = FALSE, auto_assigned_at = NULL, updated_at = NOW()
       WHERE id = ANY($2::uuid[]) AND company_id = $3 AND project_id = $4
       RETURNING id, title, backlog_order`,
      [assignedTo, itemIds, companyId, projectId]
    );
    updatedRows = rows;
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
  await logAudit(db, req, {
    companyId,
    projectId,
    action: 'WORK_ITEMS_BULK_ASSIGNED',
    entityType: 'WORK_ITEM',
    before: { assignments: previousAssignments },
    after: { assignments: updatedRows.map((row) => ({ id: row.id, assigned_to: assignedTo })) },
    severity: AuditSeverity.INFO,
  });
  if (assignedTo && assignedTo !== user.sub) {
    await createNotification(db, {
      companyId,
      projectId,
      userId: assignedTo,
      type: NotificationType.WORK_ITEM_ASSIGNED,
      title: 'Tareas asignadas',
      message: `Se te asignaron ${updatedRows.length} tareas.`,
      entityType: 'WORK_ITEM',
      entityId: updatedRows[0]?.id,
    });
  }
  return res.json({ message: 'Asignación masiva actualizada.', data: updatedRows });
}
