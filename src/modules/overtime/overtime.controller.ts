import { Request, Response } from 'express';
import { PoolClient } from 'pg';
import { db } from '../../config/db';
import { AccountType, AuditSeverity, NotificationType } from '../../constants/enums';
import { evaluateProjectPermission } from '../../middlewares/permission.middleware';
import { buildPaginatedResponse } from '../../utils/pagination';
import { logAudit } from '../../utils/auditLogger';
import { createNotification } from '../notifications/notificationHelper';
import { notifySupervisors } from '../supervisor-inbox/supervisor-inbox.service';
import { userHasCompanyPermission } from '../../utils/permissions';
import {
  createOvertimeAssignmentSchema,
  overtimeCalculateSchema,
  overtimeListSchema,
  overtimeResponseSchema,
  overtimeSettingsSchema,
} from './overtime.schemas';

const DEFAULT_SETTINGS = {
  standard_monthly_hours: 190,
  weekday_multiplier: 1.35,
  weekend_multiplier: 2,
  night_multiplier: 1.5,
  currency: 'DOP',
};

async function canManageOvertime(
  user: NonNullable<Request['user']>,
  companyId: string,
  projectId?: string | null
) {
  if (projectId) {
    return evaluateProjectPermission(
      user.sub, user.account_type, user.access_level, companyId, projectId, 'overtime.manage'
    );
  }
  return userHasCompanyPermission(user.sub, user.account_type, companyId, 'overtime.manage');
}

async function getManagedProjectIds(companyId: string, user: NonNullable<Request['user']>) {
  const { rows } = await db.query(
    `SELECT id FROM projects WHERE company_id = $1 AND status = 'ACTIVE'`,
    [companyId]
  );
  const ids: string[] = [];
  for (const project of rows) {
    if (await canManageOvertime(user, companyId, project.id)) ids.push(project.id);
  }
  return ids;
}

export async function getOvertimeSettings(req: Request, res: Response) {
  const { companyId } = req.params;
  const { rows } = await db.query(
    `SELECT standard_monthly_hours::float AS standard_monthly_hours,
            weekday_multiplier::float AS weekday_multiplier,
            weekend_multiplier::float AS weekend_multiplier,
            night_multiplier::float AS night_multiplier,
            currency, updated_at
     FROM company_overtime_settings WHERE company_id = $1`,
    [companyId]
  );
  return res.json({ data: rows[0] || DEFAULT_SETTINGS });
}

export async function updateOvertimeSettings(req: Request, res: Response) {
  const { companyId } = req.params;
  const user = req.user!;
  if (user.account_type !== AccountType.OWNER) {
    return res.status(403).json({ message: 'Solo el OWNER puede editar la configuración de horas extras.' });
  }
  const parsed = overtimeSettingsSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ message: 'Configuración de horas extras inválida.' });
  const { rows } = await db.query(
    `INSERT INTO company_overtime_settings (
       company_id, standard_monthly_hours, weekday_multiplier,
       weekend_multiplier, night_multiplier, currency, updated_at
     )
     VALUES ($1, $2, $3, $4, $5, $6, NOW())
     ON CONFLICT (company_id) DO UPDATE SET
       standard_monthly_hours = EXCLUDED.standard_monthly_hours,
       weekday_multiplier = EXCLUDED.weekday_multiplier,
       weekend_multiplier = EXCLUDED.weekend_multiplier,
       night_multiplier = EXCLUDED.night_multiplier,
       currency = EXCLUDED.currency,
       updated_at = NOW()
     RETURNING standard_monthly_hours::float AS standard_monthly_hours,
       weekday_multiplier::float AS weekday_multiplier,
       weekend_multiplier::float AS weekend_multiplier,
       night_multiplier::float AS night_multiplier, currency, updated_at`,
    [
      companyId,
      parsed.data.standard_monthly_hours,
      parsed.data.weekday_multiplier,
      parsed.data.weekend_multiplier,
      parsed.data.night_multiplier,
      parsed.data.currency,
    ]
  );
  await logAudit(db, req, {
    companyId,
    action: 'OVERTIME_SETTINGS_UPDATED',
    entityType: 'COMPANY',
    entityId: companyId,
    after: parsed.data,
    severity: AuditSeverity.INFO,
  });
  return res.json({ message: 'Configuración de horas extras actualizada.', data: rows[0] });
}

export async function listOvertimeAssignments(req: Request, res: Response) {
  const { companyId } = req.params;
  const user = req.user!;
  const parsed = overtimeListSchema.safeParse(req.query);
  if (!parsed.success) return res.status(400).json({ message: 'Filtros de horas extras inválidos.' });
  const { project_id, team_id, user_id, status, from, to, page, limit } = parsed.data;
  const companyManager = await canManageOvertime(user, companyId);
  const managedProjects = companyManager ? null : await getManagedProjectIds(companyId, user);
  const conditions = ['o.company_id = $1'];
  const values: unknown[] = [companyId];
  if (!companyManager) {
    if (managedProjects?.length) {
      values.push(user.sub, managedProjects);
      conditions.push(`(o.user_id = $${values.length - 1} OR o.project_id = ANY($${values.length}::uuid[]))`);
    } else {
      values.push(user.sub);
      conditions.push(`o.user_id = $${values.length}`);
    }
  }
  if (project_id) {
    values.push(project_id);
    conditions.push(`o.project_id = $${values.length}`);
  }
  if (team_id) {
    values.push(team_id);
    conditions.push(`o.team_id = $${values.length}`);
  }
  if (user_id && (companyManager || managedProjects?.length)) {
    values.push(user_id);
    conditions.push(`o.user_id = $${values.length}`);
  }
  if (status) {
    values.push(status);
    conditions.push(`o.status = $${values.length}`);
  }
  if (from) {
    values.push(from);
    conditions.push(`o.work_date >= $${values.length}::date`);
  }
  if (to) {
    values.push(to);
    conditions.push(`o.work_date <= $${values.length}::date`);
  }
  const where = conditions.join(' AND ');
  const count = await db.query(
    `SELECT COUNT(*)::int AS total FROM overtime_assignments o WHERE ${where}`,
    values
  );
  const { rows } = await db.query(
    `SELECT o.id, o.project_id, p.name AS project_name, o.team_id, t.name AS team_name,
            o.user_id, u.full_name AS user_name, o.assigned_by, assigner.full_name AS assigned_by_name,
            o.work_date, o.start_time, o.end_time, o.planned_hours::float AS planned_hours,
            o.overtime_type, o.reason, o.status, o.employee_response_note, o.created_at, o.updated_at
     FROM overtime_assignments o
     LEFT JOIN projects p ON p.id = o.project_id AND p.company_id = o.company_id
     LEFT JOIN teams t ON t.id = o.team_id AND t.project_id = o.project_id
     JOIN users u ON u.id = o.user_id
     JOIN users assigner ON assigner.id = o.assigned_by
     WHERE ${where}
     ORDER BY o.work_date DESC, o.created_at DESC
     LIMIT $${values.length + 1} OFFSET $${values.length + 2}`,
    [...values, limit, (page - 1) * limit]
  );
  const data = rows.map((row) => ({
    ...row,
    can_manage: Boolean(companyManager || (row.project_id && managedProjects?.includes(row.project_id))),
    is_assignee: row.user_id === user.sub,
  }));
  return res.json(buildPaginatedResponse(data, count.rows[0].total, page, limit));
}

export async function createOvertimeAssignments(req: Request, res: Response) {
  const { companyId } = req.params;
  const user = req.user!;
  const parsed = createOvertimeAssignmentSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({
      message: 'Datos de asignación de horas extras inválidos.',
      errors: parsed.error.flatten().fieldErrors,
    });
  }
  const body = parsed.data;
  const projectId = body.project_id || null;
  if (!(await canManageOvertime(user, companyId, projectId))) {
    return res.status(403).json({ message: 'No tienes permiso para asignar horas extras en este alcance.' });
  }
  if (projectId) {
    const project = await db.query(`SELECT 1 FROM projects WHERE id = $1 AND company_id = $2`, [projectId, companyId]);
    if (!project.rows.length) return res.status(404).json({ message: 'Proyecto no encontrado en esta empresa.' });
  }

  const client: PoolClient = await db.connect();
  let created: Array<{ id: string; user_id: string; status: string }> = [];
  let assignedUserIds: string[] = [];
  try {
    await client.query('BEGIN');
    let targetIds = [...new Set(body.user_ids || [])];
    if (body.team_id) {
      const team = await client.query(
        `SELECT id FROM teams WHERE id = $1 AND project_id = $2`,
        [body.team_id, projectId]
      );
      if (!team.rows.length) {
        await client.query('ROLLBACK');
        return res.status(404).json({ message: 'Equipo no encontrado en el proyecto seleccionado.' });
      }
      const members = await client.query(
        `SELECT tm.user_id
         FROM team_members tm
         JOIN users u ON u.id = tm.user_id AND u.company_id = $1 AND u.status = 'ACTIVE'
         WHERE tm.team_id = $2`,
        [companyId, body.team_id]
      );
      targetIds = [...new Set([...targetIds, ...members.rows.map((row) => row.user_id as string)])];
    }
    if (!targetIds.length) {
      await client.query('ROLLBACK');
      return res.status(400).json({ message: 'El equipo seleccionado no tiene miembros activos.' });
    }
    assignedUserIds = targetIds;
    const eligible = await client.query(
      `SELECT u.id
       FROM users u
       WHERE u.id = ANY($1::uuid[]) AND u.company_id = $2 AND u.status = 'ACTIVE'
         AND (
           $3::uuid IS NULL
           OR EXISTS (
             SELECT 1 FROM user_role_assignments ura
             WHERE ura.user_id = u.id AND ura.resource_type = 'PROJECT' AND ura.resource_id = $3
           )
           OR EXISTS (
             SELECT 1 FROM team_members tm
             JOIN teams t ON t.id = tm.team_id
             WHERE tm.user_id = u.id AND t.project_id = $3
           )
           OR u.id = (SELECT owner_id FROM companies WHERE id = $2)
         )`,
      [targetIds, companyId, projectId]
    );
    if (eligible.rows.length !== targetIds.length) {
      await client.query('ROLLBACK');
      return res.status(400).json({ message: 'Todos los usuarios deben ser miembros activos del alcance seleccionado.' });
    }
    for (const targetId of targetIds) {
      const { rows } = await client.query(
        `INSERT INTO overtime_assignments (
           company_id, project_id, team_id, user_id, assigned_by, work_date,
           start_time, end_time, planned_hours, overtime_type, reason
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7::time, $8::time, $9, $10, $11)
         RETURNING id, user_id, status`,
        [
          companyId, projectId, body.team_id || null, targetId, user.sub,
          body.work_date, body.start_time || null, body.end_time || null,
          body.planned_hours, body.overtime_type, body.reason,
        ]
      );
      created.push(rows[0]);
    }
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
  for (const assignment of created) {
    await createNotification(db, {
      companyId,
      projectId,
      userId: assignment.user_id,
      type: NotificationType.OVERTIME_ASSIGNED,
      title: 'Te asignaron horas extras',
      message: `${body.work_date}: ${body.planned_hours} h (${body.overtime_type}). ${body.reason}`,
      entityType: 'OVERTIME_ASSIGNMENT',
      entityId: assignment.id,
      priority: 'HIGH',
    });
  }
  await logAudit(db, req, {
    companyId,
    projectId,
    action: 'OVERTIME_ASSIGNED',
    entityType: 'OVERTIME_ASSIGNMENT',
    after: { assignment_ids: created.map((row) => row.id), user_ids: assignedUserIds, work_date: body.work_date, planned_hours: body.planned_hours },
    severity: AuditSeverity.INFO,
  });
  return res.status(201).json({ message: 'Horas extras asignadas.', data: created });
}

export async function respondToOvertimeAssignment(req: Request, res: Response) {
  const { companyId, assignmentId } = req.params;
  const user = req.user!;
  const parsed = overtimeResponseSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ message: 'Respuesta de horas extras inválida.' });
  const client: PoolClient = await db.connect();
  let updated: Record<string, unknown>;
  let projectId: string | null;
  let beforeStatus: string;
  try {
    await client.query('BEGIN');
    const selected = await client.query(
      `SELECT id, project_id, user_id, status, reason, work_date
       FROM overtime_assignments WHERE id = $1 AND company_id = $2 FOR UPDATE`,
      [assignmentId, companyId]
    );
    if (!selected.rows.length) {
      await client.query('ROLLBACK');
      return res.status(404).json({ message: 'Asignación no encontrada.' });
    }
    const assignment = selected.rows[0];
    if (assignment.user_id !== user.sub) {
      await client.query('ROLLBACK');
      return res.status(403).json({ message: 'Solo la persona asignada puede responder.' });
    }
    const validTransition =
      (assignment.status === 'ASSIGNED' && ['ACCEPTED', 'DECLINED'].includes(parsed.data.status)) ||
      (assignment.status === 'ACCEPTED' && parsed.data.status === 'COMPLETED');
    if (!validTransition) {
      await client.query('ROLLBACK');
      return res.status(409).json({ message: 'La asignación no admite esa transición de estado.' });
    }
    beforeStatus = assignment.status;
    projectId = assignment.project_id;
    const { rows } = await client.query(
      `UPDATE overtime_assignments
       SET status = $1, employee_response_note = $2, updated_at = NOW()
       WHERE id = $3 AND company_id = $4
       RETURNING id, project_id, user_id, work_date, status, employee_response_note, updated_at`,
      [parsed.data.status, parsed.data.employee_response_note || null, assignmentId, companyId]
    );
    updated = rows[0];
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
  await notifySupervisors(companyId, projectId, {
    actorId: user.sub,
    type: NotificationType.OVERTIME_RESPONSE,
    title: 'Respuesta a horas extras',
    message: `${user.email} respondió ${parsed.data.status.toLowerCase()} a la asignación del ${String(updated.work_date || '')}.`,
    entityType: 'OVERTIME_ASSIGNMENT',
    entityId: assignmentId,
  });
  await logAudit(db, req, {
    companyId,
    projectId,
    action: 'OVERTIME_EMPLOYEE_RESPONDED',
    entityType: 'OVERTIME_ASSIGNMENT',
    entityId: assignmentId,
    before: { status: beforeStatus! },
    after: { status: parsed.data.status, employee_response_note: parsed.data.employee_response_note || null },
    severity: AuditSeverity.INFO,
  });
  return res.json({ message: 'Respuesta guardada.', data: updated! });
}

export async function calculateOvertime(req: Request, res: Response) {
  const { companyId } = req.params;
  const parsed = overtimeCalculateSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ message: 'Datos de cálculo de horas extras inválidos.' });
  const { rows } = await db.query(
    `SELECT standard_monthly_hours::float AS standard_monthly_hours,
            weekday_multiplier::float AS weekday_multiplier,
            weekend_multiplier::float AS weekend_multiplier,
            night_multiplier::float AS night_multiplier, currency
     FROM company_overtime_settings WHERE company_id = $1`,
    [companyId]
  );
  const settings = { ...DEFAULT_SETTINGS, ...(rows[0] || {}) };
  const standardMonthlyHours = parsed.data.standard_monthly_hours || settings.standard_monthly_hours;
  const hourlyRate = parsed.data.input_mode === 'HOURLY_RATE'
    ? parsed.data.amount
    : parsed.data.amount / standardMonthlyHours;
  const weekdayTotal = hourlyRate * settings.weekday_multiplier * parsed.data.weekday_hours;
  const nightTotal = hourlyRate * settings.night_multiplier * parsed.data.night_hours;
  const weekendTotal = hourlyRate * settings.weekend_multiplier * parsed.data.weekend_holiday_hours;
  return res.json({
    data: {
      hourly_rate: Number(hourlyRate.toFixed(2)),
      weekday_total: Number(weekdayTotal.toFixed(2)),
      night_total: Number(nightTotal.toFixed(2)),
      weekend_total: Number(weekendTotal.toFixed(2)),
      grand_total: Number((weekdayTotal + nightTotal + weekendTotal).toFixed(2)),
      currency: settings.currency,
      multipliers: {
        weekday: settings.weekday_multiplier,
        night: settings.night_multiplier,
        weekend_holiday: settings.weekend_multiplier,
      },
    },
  });
}
