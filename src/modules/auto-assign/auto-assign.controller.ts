import { Request, Response } from 'express';
import { PoolClient } from 'pg';
import { db } from '../../config/db';
import {
  AuditSeverity,
  AutoAssignLogStatus,
  AutoAssignMode,
  CapacityType,
  WorkItemType,
} from '../../constants/enums';
import { buildPaginatedResponse, paginationQuerySchema } from '../../utils/pagination';
import { userHasCompanyPermission } from '../../utils/permissions';
import { evaluateProjectPermission } from '../../middlewares/permission.middleware';
import { logAudit } from '../../utils/auditLogger';
import { createNotification } from '../../utils/notificationLogger';

const DEFAULT_SETTINGS = {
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

async function requireCompanyEdit(req: Request, res: Response): Promise<boolean> {
  const user = req.user!;
  const { companyId } = req.params;
  const ok = await userHasCompanyPermission(user.sub, user.account_type, companyId, 'company.edit');
  if (!ok) {
    res.status(403).json({
      message: 'Acceso denegado: requiere ser OWNER o tener permiso company.edit.',
    });
    return false;
  }
  return true;
}

export async function getCompanyAutoAssignSettings(req: Request, res: Response) {
  const { companyId } = req.params;

  const [settingsRes, overridesRes] = await Promise.all([
    db.query(
      `SELECT company_id, mode, capacity_type, max_active_tasks,
              daily_work_hours::float AS daily_work_hours,
              allowed_types, only_active_sprints, updated_at
       FROM company_auto_assign_settings
       WHERE company_id = $1`,
      [companyId]
    ),
    db.query(
      `SELECT u.id AS user_id, u.full_name, u.email, u.access_level, u.status,
              ucs.mode, ucs.capacity_type, ucs.max_active_tasks,
              ucs.daily_work_hours::float AS daily_work_hours,
              ucs.updated_at,
              (
                SELECT COUNT(*)::int FROM work_items wi
                WHERE wi.company_id = $1
                  AND wi.assigned_to = u.id
                  AND wi.state NOT IN ('RESOLVED', 'CLOSED')
              ) AS current_active_tasks
       FROM users u
       LEFT JOIN user_capacity_settings ucs
         ON ucs.user_id = u.id AND ucs.company_id = $1
       WHERE u.company_id = $1 AND u.account_type = 'EMPLOYEE' AND u.status = 'ACTIVE'
       ORDER BY u.full_name ASC`,
      [companyId]
    ),
  ]);

  return res.json({
    data: settingsRes.rows[0] || { company_id: companyId, ...DEFAULT_SETTINGS, updated_at: null },
    user_overrides: overridesRes.rows,
  });
}

export async function updateCompanyAutoAssignSettings(req: Request, res: Response) {
  if (!(await requireCompanyEdit(req, res))) return;
  const { companyId } = req.params;
  const { mode, capacity_type, max_active_tasks, daily_work_hours, allowed_types, only_active_sprints } =
    req.body;

  const { rows } = await db.query(
    `INSERT INTO company_auto_assign_settings (
       company_id, mode, capacity_type, max_active_tasks, daily_work_hours, allowed_types, only_active_sprints, updated_at
     )
     VALUES ($1, $2, $3, $4, $5, $6::text[], $7, NOW())
     ON CONFLICT (company_id) DO UPDATE SET
       mode = EXCLUDED.mode,
       capacity_type = EXCLUDED.capacity_type,
       max_active_tasks = EXCLUDED.max_active_tasks,
       daily_work_hours = EXCLUDED.daily_work_hours,
       allowed_types = EXCLUDED.allowed_types,
       only_active_sprints = EXCLUDED.only_active_sprints,
       updated_at = NOW()
     RETURNING company_id, mode, capacity_type, max_active_tasks,
               daily_work_hours::float AS daily_work_hours,
               allowed_types, only_active_sprints, updated_at`,
    [
      companyId,
      mode,
      capacity_type,
      max_active_tasks,
      daily_work_hours,
      allowed_types,
      only_active_sprints,
    ]
  );

  await logAudit(db, req, {
    companyId,
    action: 'AUTO_ASSIGN_SETTINGS_UPDATED',
    entityType: 'COMPANY',
    entityId: companyId,
    severity: AuditSeverity.WARNING,
    after: { mode, capacity_type, max_active_tasks, daily_work_hours, only_active_sprints },
  });

  return res.json({
    message: 'Configuración de Auto-Asignación guardada correctamente.',
    data: rows[0],
  });
}

export async function updateUserCapacityOverride(req: Request, res: Response) {
  if (!(await requireCompanyEdit(req, res))) return;
  const { companyId, userId } = req.params;
  const { mode = null, capacity_type = null, max_active_tasks = null, daily_work_hours = null } =
    req.body;

  // Verify user belongs to this company
  const empCheck = await db.query(
    `SELECT 1 FROM users WHERE id = $1 AND company_id = $2 LIMIT 1`,
    [userId, companyId]
  );
  if (empCheck.rows.length === 0) {
    return res.status(404).json({ message: 'Empleado no encontrado en esta empresa.' });
  }

  // If all fields are null, remove override so user inherits cleanly
  if (
    mode === null &&
    capacity_type === null &&
    max_active_tasks === null &&
    daily_work_hours === null
  ) {
    await db.query(
      `DELETE FROM user_capacity_settings WHERE user_id = $1 AND company_id = $2`,
      [userId, companyId]
    );
    return res.json({
      message: 'Excepción eliminada; el usuario heredará la configuración de la empresa.',
      data: null,
    });
  }

  const { rows } = await db.query(
    `INSERT INTO user_capacity_settings (
       user_id, company_id, mode, capacity_type, max_active_tasks, daily_work_hours, updated_at
     )
     VALUES ($1, $2, $3, $4, $5, $6, NOW())
     ON CONFLICT (user_id) DO UPDATE SET
       mode = EXCLUDED.mode,
       capacity_type = EXCLUDED.capacity_type,
       max_active_tasks = EXCLUDED.max_active_tasks,
       daily_work_hours = EXCLUDED.daily_work_hours,
       updated_at = NOW()
     RETURNING user_id, company_id, mode, capacity_type, max_active_tasks,
               daily_work_hours::float AS daily_work_hours, updated_at`,
    [userId, companyId, mode, capacity_type, max_active_tasks, daily_work_hours]
  );

  return res.json({
    message: 'Capacidad personalizada actualizada.',
    data: rows[0],
  });
}

export async function listAutoAssignSuggestions(req: Request, res: Response) {
  const { companyId } = req.params;
  const user = req.user!;
  const isAdmin = await userHasCompanyPermission(user.sub, user.account_type, companyId, 'company.edit');

  const conditions = [`l.company_id = $1`, `l.status = 'SUGGESTED'`];
  const values: unknown[] = [companyId];
  if (!isAdmin) {
    conditions.push(`l.user_id = $2`);
    values.push(user.sub);
  }

  const { rows } = await db.query(
    `SELECT l.id, l.company_id, l.user_id, l.work_item_id, l.project_id,
            l.reason, l.status, l.created_at,
            u.full_name AS user_name, u.email AS user_email,
            p.name AS project_name,
            wi.backlog_order, wi.type AS item_type, wi.title AS item_title,
            wi.priority AS item_priority, wi.state AS item_state,
            wi.assigned_to AS current_assigned_to,
            s.name AS sprint_name
     FROM auto_assign_logs l
     JOIN users u ON u.id = l.user_id
     JOIN projects p ON p.id = l.project_id
     JOIN work_items wi ON wi.id = l.work_item_id
     LEFT JOIN sprints s ON s.id = wi.sprint_id
     WHERE ${conditions.join(' AND ')}
     ORDER BY l.created_at DESC`,
    values
  );

  return res.json({ data: rows });
}

export async function respondToSuggestion(req: Request, res: Response) {
  const { companyId, logId } = req.params;
  const { action } = req.body as { action: 'ACCEPT' | 'REJECT' };
  const user = req.user!;

  const logRes = await db.query(
    `SELECT id, user_id, work_item_id, project_id, status
     FROM auto_assign_logs
     WHERE id = $1 AND company_id = $2`,
    [logId, companyId]
  );
  if (logRes.rows.length === 0) {
    return res.status(404).json({ message: 'Sugerencia no encontrada.' });
  }
  const log = logRes.rows[0];

  const isAdmin = await userHasCompanyPermission(user.sub, user.account_type, companyId, 'company.edit');
  const isProjectAdmin = await evaluateProjectPermission(
    user.sub,
    user.account_type,
    user.access_level,
    companyId,
    log.project_id,
    'project.manage_permissions'
  );
  if (!isAdmin && !isProjectAdmin && log.user_id !== user.sub) {
    return res.status(403).json({ message: 'No tienes permiso para responder a esta sugerencia.' });
  }

  if (log.status !== AutoAssignLogStatus.SUGGESTED) {
    return res.status(409).json({ message: 'Esta sugerencia ya fue procesada.' });
  }

  if (action === 'REJECT') {
    await db.query(
      `UPDATE auto_assign_logs SET status = $1 WHERE id = $2`,
      [AutoAssignLogStatus.REJECTED, logId]
    );
    return res.json({ message: 'Sugerencia rechazada.' });
  }

  const client: PoolClient = await db.connect();
  try {
    await client.query('BEGIN');
    const upd = await client.query(
      `UPDATE work_items
       SET assigned_to = $1,
           assigned_by_system = TRUE,
           auto_assigned_at = NOW(),
           updated_at = NOW()
       WHERE id = $2 AND company_id = $3 AND assigned_to IS NULL
       RETURNING id, title, backlog_order`,
      [log.user_id, log.work_item_id, companyId]
    );
    if (upd.rows.length === 0) {
      await client.query(
        `UPDATE auto_assign_logs SET status = $1 WHERE id = $2`,
        [AutoAssignLogStatus.REJECTED, logId]
      );
      await client.query('COMMIT');
      return res.status(409).json({
        message: 'La tarea ya fue asignada a otro miembro; la sugerencia fue descartada.',
      });
    }

    await client.query(
      `UPDATE auto_assign_logs SET status = $1 WHERE id = $2`,
      [AutoAssignLogStatus.ACCEPTED, logId]
    );
    await client.query('COMMIT');
    await createNotification({
      companyId,
      projectId: log.project_id,
      userId: log.user_id,
      actorId: user.sub,
      type: 'AUTO_ASSIGNED',
      title: 'Sugerencia aprobada',
      message: `Se te asignó #${upd.rows[0].backlog_order} ${upd.rows[0].title}.`,
      entityType: 'WORK_ITEM',
      entityId: upd.rows[0].id,
    });
    return res.json({
      message: `Tarea #${upd.rows[0].backlog_order} asignada correctamente.`,
      data: upd.rows[0],
    });
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

export async function listAutoAssignLogs(req: Request, res: Response) {
  if (!(await requireCompanyEdit(req, res))) return;
  const { companyId } = req.params;
  const parsed = paginationQuerySchema.safeParse(req.query);
  if (!parsed.success) {
    return res.status(400).json({ message: 'Parámetros de paginación inválidos.' });
  }
  const { page, limit, search } = parsed.data;
  const offset = (page - 1) * limit;

  const conditions = [`l.company_id = $1`];
  const values: unknown[] = [companyId];
  let idx = 2;

  if (search) {
    conditions.push(`(u.full_name ILIKE $${idx} OR wi.title ILIKE $${idx} OR p.name ILIKE $${idx})`);
    values.push(`%${search}%`);
    idx++;
  }

  const where = conditions.join(' AND ');
  const [countRes, rowsRes] = await Promise.all([
    db.query(
      `SELECT COUNT(*)::int AS total
       FROM auto_assign_logs l
       JOIN users u ON u.id = l.user_id
       JOIN projects p ON p.id = l.project_id
       JOIN work_items wi ON wi.id = l.work_item_id
       WHERE ${where}`,
      values
    ),
    db.query(
      `SELECT l.id, l.user_id, l.work_item_id, l.project_id, l.reason, l.status, l.created_at,
              u.full_name AS user_name, u.email AS user_email,
              p.name AS project_name,
              wi.backlog_order, wi.type AS item_type, wi.title AS item_title,
              wi.priority AS item_priority
       FROM auto_assign_logs l
       JOIN users u ON u.id = l.user_id
       JOIN projects p ON p.id = l.project_id
       JOIN work_items wi ON wi.id = l.work_item_id
       WHERE ${where}
       ORDER BY l.created_at DESC
       LIMIT $${idx} OFFSET $${idx + 1}`,
      [...values, limit, offset]
    ),
  ]);

  return res.json(buildPaginatedResponse(rowsRes.rows, countRes.rows[0].total, page, limit));
}
