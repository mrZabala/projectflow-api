import { PoolClient } from 'pg';
import { db } from '../../config/db';
import {
  AccountType,
  AuditSeverity,
  AutoAssignLogStatus,
  AutoAssignMode,
  CapacityType,
  NotificationType,
  WorkItemType,
} from '../../constants/enums';
import { logAudit } from '../../utils/auditLogger';
import { createNotification } from '../notifications/notificationHelper';

export interface EffectiveAutoAssignConfig {
  mode: AutoAssignMode;
  capacity_type: CapacityType;
  max_active_tasks: number;
  daily_work_hours: number;
  allowed_types: string[];
  only_active_sprints: boolean;
}

export interface AutoAssignResultItem {
  log_id: string;
  id: string;
  backlog_order: number;
  type: WorkItemType;
  title: string;
  priority: number;
  project_id: string;
  project_name: string;
  sprint_name: string | null;
  reason: string;
  status: AutoAssignLogStatus;
}

export interface AutoAssignEvaluationResult {
  mode: AutoAssignMode;
  auto_assigned_items: AutoAssignResultItem[];
  suggested_items: AutoAssignResultItem[];
}

const DEFAULT_CONFIG: EffectiveAutoAssignConfig = {
  mode: AutoAssignMode.OFF,
  capacity_type: CapacityType.TASK_COUNT,
  max_active_tasks: 2,
  daily_work_hours: 8,
  allowed_types: [
    WorkItemType.TASK,
    WorkItemType.BUG,
    WorkItemType.ISSUE,
    WorkItemType.USER_STORY,
  ],
  only_active_sprints: true,
};

function countWorkingDays(startDate: string, endDate: string): number {
  if (endDate < startDate) return 0;
  const [startYear, startMonth, startDay] = startDate.slice(0, 10).split('-').map(Number);
  const [endYear, endMonth, endDay] = endDate.slice(0, 10).split('-').map(Number);
  const cursor = new Date(Date.UTC(startYear, startMonth - 1, startDay));
  const end = new Date(Date.UTC(endYear, endMonth - 1, endDay));
  let days = 0;
  while (cursor <= end) {
    const weekday = cursor.getUTCDay();
    if (weekday !== 0 && weekday !== 6) days++;
    cursor.setUTCDate(cursor.getUTCDate() + 1);
  }
  return days;
}

function buildReason(candidate: {
  sprint_status: string | null;
  blocking_count: number;
  priority: number;
}): string {
  const parts: string[] = [];
  if (candidate.sprint_status === 'ACTIVE') parts.push('Sprint activo');
  if (candidate.blocking_count > 0) {
    parts.push(
      `Bloquea ${candidate.blocking_count} tarea${candidate.blocking_count === 1 ? '' : 's'}`
    );
  }
  parts.push(`Prioridad ${candidate.priority}`);
  return parts.join(' • ');
}

export async function getEffectiveConfig(
  companyId: string,
  userId: string
): Promise<EffectiveAutoAssignConfig> {
  const [compRes, userRes, attendanceRes] = await Promise.all([
    db.query(
      `SELECT mode, capacity_type, max_active_tasks, daily_work_hours::float AS daily_work_hours,
              allowed_types, only_active_sprints
       FROM company_auto_assign_settings
       WHERE company_id = $1`,
      [companyId]
    ),
    db.query(
      `SELECT mode, capacity_type, max_active_tasks, daily_work_hours::float AS daily_work_hours
       FROM user_capacity_settings
       WHERE user_id = $1 AND company_id = $2`,
      [userId, companyId]
    ),
    db.query(
      `SELECT daily_work_hours::float AS daily_work_hours
       FROM company_attendance_settings WHERE company_id = $1`,
      [companyId]
    ),
  ]);

  const comp = compRes.rows[0] || DEFAULT_CONFIG;
  const usr = userRes.rows[0];

  return {
    mode: (usr?.mode || comp.mode || AutoAssignMode.OFF) as AutoAssignMode,
    capacity_type: (usr?.capacity_type || comp.capacity_type || CapacityType.TASK_COUNT) as CapacityType,
    max_active_tasks: Number(usr?.max_active_tasks ?? comp.max_active_tasks ?? 2),
    daily_work_hours: Number(
      usr?.daily_work_hours ??
      attendanceRes.rows[0]?.daily_work_hours ??
      comp.daily_work_hours ??
      8
    ),
    allowed_types:
      Array.isArray(comp.allowed_types) && comp.allowed_types.length > 0
        ? comp.allowed_types
        : DEFAULT_CONFIG.allowed_types,
    only_active_sprints:
      typeof comp.only_active_sprints === 'boolean' ? comp.only_active_sprints : true,
  };
}

export async function evaluateAndAssignNextTasks(
  companyId: string,
  userId: string
): Promise<AutoAssignEvaluationResult> {
  const empty: AutoAssignEvaluationResult = {
    mode: AutoAssignMode.OFF,
    auto_assigned_items: [],
    suggested_items: [],
  };

  if (!userId) return empty;

  const userCheck = await db.query(
    `SELECT id, account_type, status FROM users WHERE id = $1 LIMIT 1`,
    [userId]
  );
  if (userCheck.rows.length === 0 || userCheck.rows[0].status !== 'ACTIVE') return empty;
  const isOwner = userCheck.rows[0].account_type === AccountType.OWNER;

  const config = await getEffectiveConfig(companyId, userId);
  if (config.mode === AutoAssignMode.OFF) {
    return empty;
  }

  // 1. Current workload across all projects in this company
  const loadRes = await db.query(
    `SELECT COUNT(*)::int AS active_count,
            COALESCE(SUM(COALESCE(remaining_hours, estimated_hours, 0)), 0)::float AS active_hours
     FROM work_items
     WHERE company_id = $1
       AND assigned_to = $2
       AND state NOT IN ('RESOLVED', 'CLOSED')`,
    [companyId, userId]
  );
  const currentActiveCount = Number(loadRes.rows[0]?.active_count || 0);
  const currentActiveHours = Number(loadRes.rows[0]?.active_hours || 0);

  let availableTasks = 0;
  let availableHours = 0;

  if (config.capacity_type === CapacityType.TASK_COUNT) {
    availableTasks = config.max_active_tasks - currentActiveCount;
    if (availableTasks <= 0) {
      return { mode: config.mode, auto_assigned_items: [], suggested_items: [] };
    }
  } else {
    // Keep daily hours global across projects, while honoring each sprint's remaining cap.
    const sprintRes = await db.query(
      `SELECT s.id, s.start_date::text AS start_date, s.end_date::text AS end_date,
              s.capacity_hours::float AS capacity_hours,
              COALESCE(worklog.logged_before_today, 0)::float AS logged_before_today,
              COALESCE(worklog.logged_today, 0)::float AS logged_today,
              COALESCE(worklog.logged_total, 0)::float AS logged_total,
              COALESCE(leave_days.excused_before_today, 0)::int AS excused_before_today,
              COALESCE(leave_days.excused_from_today, 0)::int AS excused_from_today
       FROM sprints s
       JOIN projects p ON p.id = s.project_id
       LEFT JOIN LATERAL (
         SELECT SUM(wl.hours_logged) FILTER (WHERE wl.work_date < CURRENT_DATE) AS logged_before_today,
                SUM(wl.hours_logged) FILTER (WHERE wl.work_date = CURRENT_DATE) AS logged_today,
                SUM(wl.hours_logged) AS logged_total
         FROM user_daily_worklogs wl
         WHERE wl.company_id = $1 AND wl.user_id = $2 AND wl.sprint_id = s.id
           AND wl.work_date BETWEEN s.start_date AND LEAST(s.end_date, CURRENT_DATE)
       ) worklog ON TRUE
       LEFT JOIN LATERAL (
         SELECT
           COUNT(DISTINCT request.incident_date) FILTER (
             WHERE request.incident_date < CURRENT_DATE
               AND EXTRACT(ISODOW FROM request.incident_date) BETWEEN 1 AND 5
           ) AS excused_before_today,
           COUNT(DISTINCT request.incident_date) FILTER (
             WHERE request.incident_date >= CURRENT_DATE
               AND EXTRACT(ISODOW FROM request.incident_date) BETWEEN 1 AND 5
           ) AS excused_from_today
         FROM employee_requests request
         WHERE request.company_id = $1 AND request.user_id = $2
           AND request.status = 'APPROVED' AND request.request_type = 'EXCUSE'
           AND request.incident_date BETWEEN s.start_date AND s.end_date
       ) leave_days ON TRUE
       WHERE p.company_id = $1
         AND p.status = 'ACTIVE'
         AND s.status = 'ACTIVE'
         AND (
           $3::boolean = TRUE
           OR EXISTS (
             SELECT 1 FROM user_role_assignments ura
             JOIN roles r ON r.id = ura.role_id
             WHERE ura.user_id = $2
               AND ura.resource_type = 'PROJECT'
               AND ura.resource_id = p.id
               AND LOWER(r.name) IN ('contributor', 'contributors', 'project admin', 'project administrators')
           )
           OR EXISTS (
             SELECT 1 FROM team_members tm
             JOIN teams t ON t.id = tm.team_id
             JOIN roles r ON r.id = t.role_id
             WHERE tm.user_id = $2 AND t.project_id = p.id
               AND LOWER(r.name) IN ('contributor', 'contributors', 'project admin', 'project administrators')
           )
           OR EXISTS (
             SELECT 1 FROM team_member_role_assignments tmra
             JOIN teams t ON t.id = tmra.team_id
             JOIN roles r ON r.id = tmra.role_id
             WHERE tmra.user_id = $2 AND t.project_id = p.id
               AND LOWER(r.name) IN ('contributor', 'contributors', 'project admin', 'project administrators')
           )
         )
       ORDER BY s.end_date`,
      [companyId, userId, isOwner]
    );
    const todayResult = await db.query(`SELECT CURRENT_DATE::text AS today`);
    const today = String(todayResult.rows[0].today).slice(0, 10);
    const isTodayWorkingDay = countWorkingDays(today, today) > 0;
    const loggedTodayResult = await db.query(
      `SELECT COALESCE(SUM(hours_logged), 0)::float AS logged_hours_today
       FROM user_daily_worklogs
       WHERE company_id = $1 AND user_id = $2 AND work_date = CURRENT_DATE`,
      [companyId, userId]
    );
    const loggedToday = Number(loggedTodayResult.rows[0].logged_hours_today);
    const yesterday = new Date(`${today}T00:00:00.000Z`);
    yesterday.setUTCDate(yesterday.getUTCDate() - 1);
    const yesterdayDate = yesterday.toISOString().slice(0, 10);
    let remainingSprintCapacity = 0;
    let catchUpHours = 0;
    let futureWorkingDays = 0;

    for (const sprint of sprintRes.rows) {
      const startDate = String(sprint.start_date).slice(0, 10);
      const endDate = String(sprint.end_date).slice(0, 10);
      const totalWorkingDays = countWorkingDays(startDate, endDate);
      const expectedWorkdays = Math.max(
        0,
        countWorkingDays(startDate, yesterdayDate) - Number(sprint.excused_before_today)
      );
      const expectedHours = Math.min(
        Number(sprint.capacity_hours ?? totalWorkingDays * config.daily_work_hours),
        expectedWorkdays * config.daily_work_hours
      );
      catchUpHours = Math.max(
        catchUpHours,
        isTodayWorkingDay ? Math.max(0, expectedHours - Number(sprint.logged_before_today)) : 0
      );
      const capacity = Number(sprint.capacity_hours ?? totalWorkingDays * config.daily_work_hours);
      remainingSprintCapacity += Math.max(0, capacity - Number(sprint.logged_total));
      const remainingDaysStart = today > startDate ? today : startDate;
      futureWorkingDays = Math.max(
        futureWorkingDays,
        countWorkingDays(remainingDaysStart, endDate) - Number(sprint.excused_from_today)
      );
    }

    const scheduledCapacity = Math.max(
      0,
      (sprintRes.rows.length
        ? catchUpHours + futureWorkingDays * config.daily_work_hours
        : 5 * config.daily_work_hours) - loggedToday
    );
    availableHours =
      Math.min(sprintRes.rows.length ? remainingSprintCapacity : scheduledCapacity, scheduledCapacity) -
      currentActiveHours;
    if (availableHours <= 0) {
      return { mode: config.mode, auto_assigned_items: [], suggested_items: [] };
    }
  }

  // 2. Query eligible unassigned, unblocked candidates
  const candidatesRes = await db.query(
    `SELECT wi.id, wi.backlog_order, wi.type, wi.title, wi.priority, wi.project_id,
            COALESCE(wi.remaining_hours, wi.estimated_hours, 1)::float AS est_hours,
            p.name AS project_name,
            s.name AS sprint_name,
            s.status AS sprint_status,
            s.end_date AS sprint_end_date,
            (
              SELECT COUNT(*)::int
              FROM work_item_links l
              WHERE l.source_item_id = wi.id AND l.link_type = 'BLOCKS'
            ) AS blocking_count
     FROM work_items wi
     JOIN projects p ON p.id = wi.project_id
     LEFT JOIN sprints s ON s.id = wi.sprint_id
     WHERE wi.company_id = $1
       AND p.status = 'ACTIVE'
       AND wi.assigned_to IS NULL
       AND wi.state IN ('NEW', 'TO_DO')
       AND wi.type = ANY($3::text[])
       AND ($4::boolean = FALSE OR s.status = 'ACTIVE')
       AND (
         $5::boolean = TRUE
         OR EXISTS (
           SELECT 1 FROM user_role_assignments ura
           JOIN roles r ON r.id = ura.role_id
           WHERE ura.user_id = $2
             AND ura.resource_type = 'PROJECT'
             AND ura.resource_id = p.id
             AND LOWER(r.name) IN ('contributor', 'contributors', 'project admin', 'project administrators')
         )
         OR EXISTS (
           SELECT 1 FROM team_members tm
           JOIN teams t ON t.id = tm.team_id
           JOIN roles r ON r.id = t.role_id
           WHERE tm.user_id = $2 AND t.project_id = p.id
             AND LOWER(r.name) IN ('contributor', 'contributors', 'project admin', 'project administrators')
         )
         OR EXISTS (
           SELECT 1 FROM team_member_role_assignments tmra
           JOIN teams t ON t.id = tmra.team_id
           JOIN roles r ON r.id = tmra.role_id
           WHERE tmra.user_id = $2 AND t.project_id = p.id
             AND LOWER(r.name) IN ('contributor', 'contributors', 'project admin', 'project administrators')
         )
       )
       AND NOT EXISTS (
         SELECT 1
         FROM work_item_links l
         JOIN work_items blk ON blk.id = l.source_item_id
         WHERE l.target_item_id = wi.id
           AND l.link_type = 'BLOCKS'
           AND blk.state NOT IN ('RESOLVED', 'CLOSED')
       )
       AND (
         $6::text <> 'SUGGEST'
         OR NOT EXISTS (
           SELECT 1 FROM auto_assign_logs aal
           WHERE aal.company_id = $1
             AND aal.user_id = $2
             AND aal.work_item_id = wi.id
             AND aal.status = 'SUGGESTED'
         )
       )
     ORDER BY blocking_count DESC, wi.priority ASC, s.end_date ASC NULLS LAST, wi.backlog_order ASC
     LIMIT 30`,
    [
      companyId,
      userId,
      config.allowed_types,
      config.only_active_sprints,
      isOwner,
      config.mode,
    ]
  );

  const picked: typeof candidatesRes.rows = [];
  if (config.capacity_type === CapacityType.TASK_COUNT) {
    for (const c of candidatesRes.rows) {
      if (picked.length >= availableTasks) break;
      picked.push(c);
    }
  } else {
    let rem = availableHours;
    for (const c of candidatesRes.rows) {
      if (picked.length >= 10) break;
      const hrs = Number(c.est_hours || 1);
      if (hrs <= rem) {
        picked.push(c);
        rem -= hrs;
      }
    }
  }

  if (picked.length === 0) {
    return { mode: config.mode, auto_assigned_items: [], suggested_items: [] };
  }

  const client: PoolClient = await db.connect();
  const autoAssigned: AutoAssignResultItem[] = [];
  const suggested: AutoAssignResultItem[] = [];

  try {
    await client.query('BEGIN');
    for (const c of picked) {
      const reason = buildReason(c);
      if (config.mode === AutoAssignMode.AUTO) {
        const upd = await client.query(
          `UPDATE work_items
           SET assigned_to = $1,
               assigned_by_system = TRUE,
               auto_assigned_at = NOW(),
               updated_at = NOW()
           WHERE id = $2 AND company_id = $3 AND assigned_to IS NULL
           RETURNING id`,
          [userId, c.id, companyId]
        );
        if (upd.rows.length === 0) continue; // Taken concurrently

        const logRes = await client.query(
          `INSERT INTO auto_assign_logs (company_id, user_id, work_item_id, project_id, reason, status)
           VALUES ($1, $2, $3, $4, $5, $6)
           RETURNING id`,
          [companyId, userId, c.id, c.project_id, reason, AutoAssignLogStatus.ASSIGNED]
        );

        autoAssigned.push({
          log_id: logRes.rows[0].id,
          id: c.id,
          backlog_order: c.backlog_order,
          type: c.type,
          title: c.title,
          priority: c.priority,
          project_id: c.project_id,
          project_name: c.project_name,
          sprint_name: c.sprint_name,
          reason,
          status: AutoAssignLogStatus.ASSIGNED,
        });

        await logAudit(client, null, {
          companyId,
          projectId: c.project_id,
          actorId: null,
          actorRole: 'SYSTEM',
          actorEmail: 'system@projectflow.app',
          action: 'AUTO_ASSIGN_EXECUTED',
          entityType: 'WORK_ITEM',
          entityId: c.id,
          severity: AuditSeverity.INFO,
          before: { assigned_to: null },
          after: { assigned_to: userId, assigned_by_system: true },
          metadata: {
            reason,
            entity_label: `${c.type} #${c.backlog_order}: ${c.title}`,
          },
        });

        await createNotification(client, {
          companyId,
          projectId: c.project_id,
          userId,
          type: NotificationType.AUTO_ASSIGNED,
          title: `Nueva tarea auto-asignada: #${c.backlog_order}`,
          message: `Se te asignó "${c.title}" en ${c.project_name} (${reason}).`,
          entityType: 'WORK_ITEM',
          entityId: c.id,
        });
      } else if (config.mode === AutoAssignMode.SUGGEST) {
        const logRes = await client.query(
          `INSERT INTO auto_assign_logs (company_id, user_id, work_item_id, project_id, reason, status)
           VALUES ($1, $2, $3, $4, $5, $6)
           RETURNING id`,
          [companyId, userId, c.id, c.project_id, reason, AutoAssignLogStatus.SUGGESTED]
        );
        suggested.push({
          log_id: logRes.rows[0].id,
          id: c.id,
          backlog_order: c.backlog_order,
          type: c.type,
          title: c.title,
          priority: c.priority,
          project_id: c.project_id,
          project_name: c.project_name,
          sprint_name: c.sprint_name,
          reason,
          status: AutoAssignLogStatus.SUGGESTED,
        });

        await createNotification(client, {
          companyId,
          projectId: c.project_id,
          userId,
          type: NotificationType.AUTO_ASSIGN_SUGGESTED,
          title: `Tarea sugerida: #${c.backlog_order}`,
          message: `Smart Auto-Assign recomienda "${c.title}" en ${c.project_name} (${reason}).`,
          entityType: 'WORK_ITEM',
          entityId: c.id,
        });
      }
    }
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }

  return {
    mode: config.mode,
    auto_assigned_items: autoAssigned,
    suggested_items: suggested,
  };
}
