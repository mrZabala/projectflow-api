import { Request, Response } from 'express';
import { db } from '../../config/db';
import { AuditSeverity, SprintRiskLevel } from '../../constants/enums';
import { logAudit } from '../../utils/auditLogger';
import { createNotification } from '../../utils/notificationLogger';
import { dispatchOutboundWebhook } from '../outbound-webhooks/outboundWebhooks.service';

interface SprintWorkItem {
  id: string;
  backlog_order: number;
  title: string;
  type: string;
  state: string;
  priority: number;
  assigned_to: string | null;
  assignee_name: string | null;
  assignee_email: string | null;
  is_waiting_client: boolean;
  waiting_client_reason: string | null;
  remaining_hours: number | null;
  estimated_hours: number | null;
  cycle_hours: number;
  blocking_count: number;
  blocked_by_count: number;
  blocked_items: { id: string; backlog_order: number; title: string }[];
}

interface ProjectMember {
  id: string;
  full_name: string;
  email: string;
  daily_work_hours: number;
  active_tasks: number;
  workload_hours: number;
  historical_cycle_hours: number | null;
}

function countWorkingDays(endDate: string): number {
  const start = new Date(`${new Date().toISOString().slice(0, 10)}T00:00:00.000Z`);
  const end = new Date(`${endDate}T00:00:00.000Z`);
  let count = 0;
  for (const cursor = start; cursor <= end; cursor.setUTCDate(cursor.getUTCDate() + 1)) {
    const weekday = cursor.getUTCDay();
    if (weekday !== 0 && weekday !== 6) count += 1;
  }
  return count;
}

function itemHours(item: SprintWorkItem): number {
  return Math.max(0, Number(item.remaining_hours ?? item.estimated_hours ?? item.cycle_hours ?? 8));
}

export async function getRiskReport(req: Request, res: Response) {
  const { companyId, projectId } = req.params;
  const sprintId =
    typeof req.query.sprint_id === 'string' && req.query.sprint_id.trim()
      ? req.query.sprint_id.trim()
      : null;
  const sprintResult = sprintId
    ? await db.query(
        `SELECT id, name, goal, start_date, end_date, status,
                to_char(end_date, 'YYYY-MM-DD') AS end_date_iso
         FROM sprints WHERE id=$1 AND project_id=$2`,
        [sprintId, projectId]
      )
    : await db.query(
        `SELECT id, name, goal, start_date, end_date, status,
                to_char(end_date, 'YYYY-MM-DD') AS end_date_iso
         FROM sprints WHERE project_id=$1 AND status='ACTIVE'
         ORDER BY start_date DESC LIMIT 1`,
        [projectId]
      );

  if (!sprintResult.rows.length) {
    return res.json({
      sprint_risk_level: SprintRiskLevel.ON_TRACK,
      sprint: null,
      summary: {
        days_remaining: 0,
        blocking_tasks: 0,
        waiting_client_tasks: 0,
        total_items: 0,
        completed_items: 0,
        progress_percentage: 0,
        capacity_utilization: 0,
      },
      at_risk_items: [],
      rebalance_suggestions: [],
    });
  }

  const sprint = sprintResult.rows[0];
  const daysRemaining = countWorkingDays(sprint.end_date_iso);
  const settingsResult = await db.query(
    `SELECT daily_work_hours::float AS daily_work_hours
     FROM company_auto_assign_settings WHERE company_id=$1`,
    [companyId]
  );
  const companyDailyHours = Number(settingsResult.rows[0]?.daily_work_hours || 8);

  const [itemResult, sprintCountResult, memberResult] = await Promise.all([
    db.query<SprintWorkItem>(
      `      SELECT wi.id, wi.backlog_order, wi.title, wi.type, wi.state, wi.priority, wi.assigned_to,
              wi.is_waiting_client, wi.waiting_client_reason,
              wi.remaining_hours::float AS remaining_hours,
              wi.estimated_hours::float AS estimated_hours,
              u.full_name AS assignee_name, u.email AS assignee_email,
              COALESCE(
                (SELECT AVG(GREATEST(
                   0,
                   EXTRACT(EPOCH FROM (h.completed_at-h.started_at))
                     - COALESCE(h.total_paused_seconds,0)
                 ) / 3600.0)
                 FROM work_items h
                 WHERE h.company_id=$1 AND h.project_id=$2 AND h.assigned_to=wi.assigned_to
                   AND h.completed_at IS NOT NULL AND h.started_at IS NOT NULL
                   AND h.completed_at >= h.started_at),
                wi.estimated_hours::float,
                8
              )::float AS cycle_hours,
              (
                SELECT COUNT(*)::int
                FROM work_item_links l
                JOIN work_items blocked ON blocked.id=l.target_item_id
                WHERE l.source_item_id=wi.id AND l.link_type='BLOCKS'
                  AND blocked.state NOT IN ('RESOLVED','CLOSED')
              ) AS blocking_count,
              (
                SELECT COUNT(*)::int
                FROM work_item_links l
                JOIN work_items blocker ON blocker.id=l.source_item_id
                WHERE l.target_item_id=wi.id AND l.link_type='BLOCKS'
                  AND blocker.state NOT IN ('RESOLVED','CLOSED')
              ) AS blocked_by_count,
              COALESCE((
                SELECT json_agg(json_build_object(
                  'id', blocked.id, 'backlog_order', blocked.backlog_order, 'title', blocked.title
                ) ORDER BY blocked.backlog_order)
                FROM work_item_links l
                JOIN work_items blocked ON blocked.id=l.target_item_id
                WHERE l.source_item_id=wi.id AND l.link_type='BLOCKS'
                  AND blocked.state NOT IN ('RESOLVED','CLOSED')
              ), '[]'::json) AS blocked_items
       FROM work_items wi
       LEFT JOIN users u ON u.id=wi.assigned_to
       WHERE wi.company_id=$1 AND wi.project_id=$2 AND wi.sprint_id=$3
         AND wi.state NOT IN ('RESOLVED','CLOSED')
       ORDER BY wi.priority ASC, wi.backlog_order ASC`,
      [companyId, projectId, sprint.id]
    ),
    db.query(
      `SELECT COUNT(*)::int AS total,
              COUNT(*) FILTER (WHERE state IN ('RESOLVED','CLOSED'))::int AS completed,
              COALESCE(SUM(COALESCE(effort, story_points, 1)),0)::float AS total_points,
              COALESCE(SUM(COALESCE(effort, story_points, 1))
                FILTER (WHERE state IN ('RESOLVED','CLOSED')),0)::float AS completed_points
       FROM work_items WHERE company_id=$1 AND project_id=$2 AND sprint_id=$3`,
      [companyId, projectId, sprint.id]
    ),
    db.query<ProjectMember>(
      `WITH project_members AS (
         SELECT ura.user_id
         FROM user_role_assignments ura
         JOIN roles r ON r.id=ura.role_id
         WHERE ura.resource_type='PROJECT' AND ura.resource_id=$2
           AND LOWER(r.name) IN ('contributor','project admin')
         UNION
         SELECT tm.user_id
         FROM team_members tm
         JOIN teams t ON t.id=tm.team_id
         JOIN roles r ON r.id=t.role_id
         WHERE t.project_id=$2 AND LOWER(r.name) IN ('contributor','project admin')
         UNION
         SELECT tmra.user_id
         FROM team_member_role_assignments tmra
         JOIN teams t ON t.id=tmra.team_id
         JOIN roles r ON r.id=tmra.role_id
         WHERE t.project_id=$2 AND LOWER(r.name) IN ('contributor','project admin')
       ),
       member_workload AS (
         SELECT wi.assigned_to,
                COUNT(*)::int AS active_tasks,
                COALESCE(SUM(COALESCE(wi.remaining_hours, wi.estimated_hours, 8)),0)::float AS workload_hours
         FROM work_items wi
         WHERE wi.company_id=$1 AND wi.project_id=$2 AND wi.sprint_id=$3
           AND wi.state NOT IN ('RESOLVED','CLOSED')
         GROUP BY wi.assigned_to
       ),
       member_history AS (
         SELECT wi.assigned_to,
                AVG(GREATEST(
                  0,
                  EXTRACT(EPOCH FROM (wi.completed_at-wi.started_at))
                    - COALESCE(wi.total_paused_seconds,0)
                )/3600.0)::float AS cycle_hours
         FROM work_items wi
         WHERE wi.company_id=$1 AND wi.project_id=$2 AND wi.assigned_to IS NOT NULL
           AND wi.completed_at IS NOT NULL AND wi.started_at IS NOT NULL
           AND wi.completed_at >= wi.started_at
         GROUP BY wi.assigned_to
       )
       SELECT u.id, u.full_name, u.email,
              COALESCE(ucs.daily_work_hours, $4)::float AS daily_work_hours,
              COALESCE(mw.active_tasks,0)::int AS active_tasks,
              COALESCE(mw.workload_hours,0)::float AS workload_hours,
              mh.cycle_hours AS historical_cycle_hours
       FROM project_members pm
       JOIN users u ON u.id=pm.user_id AND u.company_id=$1 AND u.status='ACTIVE'
       LEFT JOIN user_capacity_settings ucs ON ucs.user_id=u.id AND ucs.company_id=$1
       LEFT JOIN member_workload mw ON mw.assigned_to=u.id
       LEFT JOIN member_history mh ON mh.assigned_to=u.id
       ORDER BY COALESCE(mw.workload_hours,0) ASC, u.full_name ASC`,
      [companyId, projectId, sprint.id, companyDailyHours]
    ),
  ]);

  const items = itemResult.rows;
  const members = memberResult.rows.map((member) => ({
    ...member,
    daily_work_hours: Number(member.daily_work_hours || companyDailyHours),
    active_tasks: Number(member.active_tasks || 0),
    workload_hours: Number(member.workload_hours || 0),
    historical_cycle_hours:
      member.historical_cycle_hours === null ? null : Number(member.historical_cycle_hours),
  }));
  const memberById = new Map(members.map((member) => [member.id, member]));
  const remainingHoursByUser = new Map<string, number>();
  for (const item of items) {
    if (!item.assigned_to) continue;
    remainingHoursByUser.set(
      item.assigned_to,
      (remainingHoursByUser.get(item.assigned_to) || 0) + itemHours(item)
    );
  }

  const daysCapacityByUser = members.reduce(
    (total, member) => total + member.daily_work_hours * daysRemaining,
    0
  );
  const sprintWorkload = Array.from(remainingHoursByUser.values()).reduce((a, b) => a + b, 0);
  const capacityUtilization = daysCapacityByUser
    ? Math.min(100, Math.round((sprintWorkload / daysCapacityByUser) * 100))
    : 0;

  const risks = items
    .map((item) => {
      const hours = itemHours(item);
      const member = item.assigned_to ? memberById.get(item.assigned_to) : undefined;
      const workloadWithoutItem = member
        ? Math.max(0, (remainingHoursByUser.get(member.id) || 0) - hours)
        : 0;
      const availableForItem = member
        ? Math.max(0, member.daily_work_hours * daysRemaining - workloadWithoutItem)
        : daysRemaining * companyDailyHours;
      const overrunHours = Math.max(0, hours - availableForItem);
      const isLate = overrunHours > 0;
      const blocked = item.blocked_by_count > 0;
      const isAtRisk = item.is_waiting_client || blocked || item.blocking_count > 0 || isLate;
      let reason = 'La tarea bloquea entregables dependientes del Sprint';
      if (item.is_waiting_client) reason = item.waiting_client_reason || 'Esperando respuesta del cliente';
      else if (blocked) reason = `Bloqueada por ${item.blocked_by_count} dependencia(s) sin resolver`;
      else if (isLate) reason = `Sobrecarga actual; ${overrunHours.toFixed(1)} h exceden la capacidad disponible`;
      return {
        item,
        hours,
        member,
        availableForItem,
        overrunHours,
        isLate,
        isAtRisk,
        reason,
      };
    })
    .filter((entry) => entry.isAtRisk);

  const suggestions = risks.flatMap((risk) => {
    const candidates = members
      .filter((member) => member.id !== risk.item.assigned_to)
      .map((member) => {
        const capacity = member.daily_work_hours * daysRemaining;
        const availableHours = Math.max(0, capacity - member.workload_hours);
        return {
          member,
          availableHours,
          capacityUtilization: capacity
            ? Math.min(100, Math.round((member.workload_hours / capacity) * 100))
            : 100,
        };
      })
      .filter((candidate) => candidate.availableHours >= risk.hours)
      .sort((a, b) => a.member.workload_hours - b.member.workload_hours);
    const candidate = candidates[0];
    if (!candidate) return [];
    return [
      {
        work_item_id: risk.item.id,
        backlog_order: risk.item.backlog_order,
        title: risk.item.title,
        from_user_id: risk.item.assigned_to,
        from_user_name: risk.item.assignee_name,
        to_user_id: candidate.member.id,
        to_user_name: candidate.member.full_name,
        to_user_email: candidate.member.email,
        active_tasks: candidate.member.active_tasks,
        capacity_utilization: candidate.capacityUtilization,
        available_days:
          candidate.member.daily_work_hours > 0
            ? Number((candidate.availableHours / candidate.member.daily_work_hours).toFixed(1))
            : 0,
        estimated_resolution_hours: Number(risk.hours.toFixed(1)),
        unblocks: risk.item.blocked_items,
        reason: 'Miembro del mismo proyecto con capacidad suficiente y menor carga activa.',
      },
    ];
  });

  const isCritical = risks.some(
    (risk) =>
      risk.item.is_waiting_client ||
      risk.overrunHours > Math.max(4, risk.availableForItem * 0.5) ||
      (risk.item.priority === 1 && risk.item.blocked_by_count > 0)
  );
  const level = isCritical
    ? SprintRiskLevel.CRITICAL
    : risks.length
      ? SprintRiskLevel.AT_RISK
      : SprintRiskLevel.ON_TRACK;
  if (level !== SprintRiskLevel.ON_TRACK) {
    const recentAlert = await db.query(
      `SELECT 1 FROM audit_logs
       WHERE company_id = $1 AND entity_id = $2
         AND action = 'SPRINT_AT_RISK_WEBHOOK_DISPATCHED'
         AND created_at >= NOW() - INTERVAL '1 hour'
       LIMIT 1`,
      [companyId, sprint.id]
    );
    if (!recentAlert.rows.length) {
      void dispatchOutboundWebhook(companyId, projectId, 'SPRINT_AT_RISK', {
        sprint_id: sprint.id,
        sprint_name: sprint.name,
        risk_level: level,
        at_risk_items: risks.length,
      });
      await logAudit(db, null, {
        companyId,
        projectId,
        actorId: null,
        actorRole: 'SYSTEM',
        actorEmail: 'system@projectflow.app',
        action: 'SPRINT_AT_RISK_WEBHOOK_DISPATCHED',
        entityType: 'SPRINT',
        entityId: sprint.id,
        after: { risk_level: level },
        severity: AuditSeverity.WARNING,
      });
    }
  }
  const total = Number(sprintCountResult.rows[0]?.total || 0);
  const completed = Number(sprintCountResult.rows[0]?.completed || 0);
  const totalPoints = Number(sprintCountResult.rows[0]?.total_points || 0);
  const completedPoints = Number(sprintCountResult.rows[0]?.completed_points || 0);
  const progressPercentage = totalPoints
    ? Math.round((completedPoints / totalPoints) * 100)
    : total
      ? Math.round((completed / total) * 100)
      : 0;

  return res.json({
    sprint_risk_level: level,
    sprint,
    summary: {
      days_remaining: daysRemaining,
      blocking_tasks: risks.filter((risk) => risk.item.blocking_count > 0).length,
      waiting_client_tasks: risks.filter((risk) => risk.item.is_waiting_client).length,
      total_items: total,
      completed_items: completed,
      total_points: totalPoints,
      completed_points: completedPoints,
      progress_percentage: progressPercentage,
      capacity_utilization: capacityUtilization,
    },
    at_risk_items: risks.map(({ item, hours, reason, isLate, availableForItem, overrunHours, member }) => ({
      id: item.id,
      backlog_order: item.backlog_order,
      title: item.title,
      type: item.type,
      state: item.state,
      priority: item.priority,
      assignee_name: item.assignee_name,
      assignee_email: item.assignee_email,
      is_waiting_client: item.is_waiting_client,
      waiting_client_reason: item.waiting_client_reason,
      blocking_count: item.blocking_count,
      blocked_by_count: item.blocked_by_count,
      blocked_items: item.blocked_items,
      estimated_hours: Number(hours.toFixed(1)),
      available_hours: Number(availableForItem.toFixed(1)),
      overrun_hours: Number(overrunHours.toFixed(1)),
      expected_delay_days: member?.daily_work_hours
        ? Number((overrunHours / member.daily_work_hours).toFixed(1))
        : 0,
      is_late: isLate,
      reason,
    })),
    rebalance_suggestions: suggestions,
  });
}

export async function applyRebalance(req: Request, res: Response) {
  const { companyId, projectId } = req.params;
  const { work_item_id, to_user_id, reason, from_user_id } = req.body as {
    work_item_id: string;
    to_user_id: string;
    reason: string;
    from_user_id: string | null;
  };
  const client = await db.connect();
  let itemTitle = '';

  try {
    await client.query('BEGIN');
    const itemResult = await client.query(
      `SELECT id, title, assigned_to
       FROM work_items
       WHERE id=$1 AND company_id=$2 AND project_id=$3
       FOR UPDATE`,
      [work_item_id, companyId, projectId]
    );
    if (!itemResult.rows.length) {
      await client.query('ROLLBACK');
      return res.status(404).json({ message: 'Work Item no encontrado.' });
    }
    const item = itemResult.rows[0];
    if ((item.assigned_to || null) !== (from_user_id || null)) {
      await client.query('ROLLBACK');
      return res.status(409).json({
        message: 'La asignación cambió desde que se generó la sugerencia. Actualiza el reporte.',
      });
    }

    const memberResult = await client.query(
      `SELECT u.full_name
       FROM users u
       WHERE u.id=$1 AND u.company_id=$2 AND u.status='ACTIVE'
         AND (
           EXISTS (
             SELECT 1
             FROM user_role_assignments ura JOIN roles r ON r.id=ura.role_id
             WHERE ura.user_id=u.id AND ura.resource_type='PROJECT'
               AND ura.resource_id=$3
               AND LOWER(r.name) IN ('contributor','project admin')
           )
           OR EXISTS (
             SELECT 1
             FROM team_members tm JOIN teams t ON t.id=tm.team_id
             JOIN roles r ON r.id=t.role_id
             WHERE tm.user_id=u.id AND t.project_id=$3
               AND LOWER(r.name) IN ('contributor','project admin')
           )
           OR EXISTS (
             SELECT 1
             FROM team_member_role_assignments tmra
             JOIN teams t ON t.id=tmra.team_id
             JOIN roles r ON r.id=tmra.role_id
             WHERE tmra.user_id=u.id AND t.project_id=$3
               AND LOWER(r.name) IN ('contributor','project admin')
           )
         )
       LIMIT 1`,
      [to_user_id, companyId, projectId]
    );
    if (!memberResult.rows.length) {
      await client.query('ROLLBACK');
      return res.status(400).json({ message: 'El usuario no es un miembro activo elegible del proyecto.' });
    }

    itemTitle = item.title;
    await client.query(
      `UPDATE work_items
       SET assigned_to=$1, assigned_by_system=FALSE, updated_at=NOW()
       WHERE id=$2 AND company_id=$3 AND project_id=$4`,
      [to_user_id, work_item_id, companyId, projectId]
    );
    await logAudit(client, req, {
      companyId,
      projectId,
      action: 'AUTOPILOT_REBALANCE_APPLIED',
      entityType: 'WORK_ITEM',
      entityId: work_item_id,
      before: { assigned_to: item.assigned_to },
      after: { assigned_to: to_user_id },
      metadata: { reason },
      severity: AuditSeverity.WARNING,
    });
    await client.query('COMMIT');

    if (item.assigned_to && item.assigned_to !== to_user_id) {
      await createNotification({
        companyId,
        projectId,
        userId: item.assigned_to,
        actorId: req.user!.sub,
        type: 'AUTOPILOT_REBALANCED',
        title: 'Tarea reasignada',
        message: `La tarea ${itemTitle} fue reasignada mediante Autopilot.`,
        entityType: 'WORK_ITEM',
        entityId: work_item_id,
      });
    }
    await createNotification({
      companyId,
      projectId,
      userId: to_user_id,
      actorId: req.user!.sub,
      type: 'AUTOPILOT_REBALANCED',
      title: 'Nueva tarea por rebalanceo',
      message: `Se te reasignó ${itemTitle}.`,
      entityType: 'WORK_ITEM',
      entityId: work_item_id,
    });
    return res.json({
      message: 'Rebalanceo aplicado.',
      data: { work_item_id, from_user_id: item.assigned_to, to_user_id },
    });
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}
