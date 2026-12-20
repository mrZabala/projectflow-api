import { Request, Response } from 'express';
import { PoolClient } from 'pg';
import { db } from '../../config/db';
import { AuditSeverity } from '../../constants/enums';
import { canManageCompanyPeople } from '../../utils/companyPermissions';
import { buildPaginatedResponse } from '../../utils/pagination';
import { logAudit } from '../../utils/auditLogger';
import {
  attendanceEventSchema,
  attendanceHistorySchema,
  attendanceSettingsSchema,
  clockInSchema,
} from './attendance.schemas';

const DEFAULT_SETTINGS = {
  daily_work_hours: 8,
  allowed_break_minutes: 30,
  allow_multiple_breaks: true,
  require_work_mode: true,
};

async function readSettings(companyId: string) {
  const { rows } = await db.query(
    `SELECT company_id, daily_work_hours::float AS daily_work_hours,
            allowed_break_minutes, allow_multiple_breaks, require_work_mode, updated_at
     FROM company_attendance_settings WHERE company_id = $1`,
    [companyId]
  );
  return rows[0] || { company_id: companyId, ...DEFAULT_SETTINGS, updated_at: null };
}

export async function getAttendanceSettings(req: Request, res: Response) {
  return res.json({ data: await readSettings(req.params.companyId) });
}

export async function updateAttendanceSettings(req: Request, res: Response) {
  const { companyId } = req.params;
  const user = req.user!;
  if (!(await canManageCompanyPeople(user.sub, user.account_type, companyId))) {
    return res.status(403).json({ message: 'Solo OWNER, PMO o supervisores pueden cambiar la jornada.' });
  }
  const parsed = attendanceSettingsSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ message: 'Configuración de jornada inválida.', errors: parsed.error.flatten().fieldErrors });
  }
  const settings = parsed.data;
  const before = await readSettings(companyId);
  const { rows } = await db.query(
    `INSERT INTO company_attendance_settings (
       company_id, daily_work_hours, allowed_break_minutes,
       allow_multiple_breaks, require_work_mode, updated_at
     )
     VALUES ($1, $2, $3, $4, $5, NOW())
     ON CONFLICT (company_id) DO UPDATE SET
       daily_work_hours = EXCLUDED.daily_work_hours,
       allowed_break_minutes = EXCLUDED.allowed_break_minutes,
       allow_multiple_breaks = EXCLUDED.allow_multiple_breaks,
       require_work_mode = EXCLUDED.require_work_mode,
       updated_at = NOW()
     RETURNING company_id, daily_work_hours::float AS daily_work_hours,
               allowed_break_minutes, allow_multiple_breaks, require_work_mode, updated_at`,
    [
      companyId,
      settings.daily_work_hours,
      settings.allowed_break_minutes,
      settings.allow_multiple_breaks,
      settings.require_work_mode,
    ]
  );
  await logAudit(db, req, {
    companyId,
    action: 'ATTENDANCE_SETTINGS_UPDATED',
    entityType: 'COMPANY',
    entityId: companyId,
    before,
    after: rows[0],
    severity: AuditSeverity.INFO,
  });
  return res.json({ message: 'Configuración de jornada actualizada.', data: rows[0] });
}

export async function getAttendanceToday(req: Request, res: Response) {
  const { companyId } = req.params;
  const user = req.user!;
  const [sessionRes, settings, isSupervisor] = await Promise.all([
    db.query(
      `SELECT id, company_id, user_id, work_date, work_mode, current_status,
              clock_in_at, clock_out_at, created_at
       FROM attendance_sessions
       WHERE company_id = $1 AND user_id = $2 AND work_date = CURRENT_DATE`,
      [companyId, user.sub]
    ),
    readSettings(companyId),
    canManageCompanyPeople(user.sub, user.account_type, companyId),
  ]);
  const session = sessionRes.rows[0] || null;
  const [eventsRes, teamRes] = await Promise.all([
    session
      ? db.query(
          `SELECT id, event_type, event_at, note
           FROM attendance_events WHERE session_id = $1 ORDER BY event_at`,
          [session.id]
        )
      : Promise.resolve({ rows: [] }),
    isSupervisor
      ? db.query(
          `SELECT u.id AS user_id, u.full_name, s.work_mode,
                  COALESCE(s.current_status, 'NOT_CLOCKED_IN') AS current_status,
                  s.clock_in_at, s.clock_out_at
           FROM users u
           LEFT JOIN attendance_sessions s
             ON s.user_id = u.id AND s.company_id = $1 AND s.work_date = CURRENT_DATE
           WHERE u.status = 'ACTIVE'
             AND (u.company_id = $1 OR u.id = (SELECT owner_id FROM companies WHERE id = $1))
           ORDER BY CASE COALESCE(s.current_status, 'NOT_CLOCKED_IN')
             WHEN 'WORKING' THEN 1 WHEN 'ON_BREAK' THEN 2
             WHEN 'RESTROOM' THEN 3 WHEN 'NOT_CLOCKED_IN' THEN 4 ELSE 5 END, u.full_name`,
          [companyId]
        )
      : Promise.resolve({ rows: [] }),
  ]);
  return res.json({
    data: session,
    events: eventsRes.rows,
    settings,
    team: isSupervisor ? teamRes.rows : undefined,
  });
}

export async function clockIn(req: Request, res: Response) {
  const parsed = clockInSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ message: 'Modalidad de trabajo inválida.' });
  const { companyId } = req.params;
  const user = req.user!;
  const settings = await readSettings(companyId);
  if (settings.require_work_mode && !parsed.data.work_mode) {
    return res.status(400).json({ message: 'Selecciona la modalidad de trabajo para iniciar la jornada.' });
  }
  const client: PoolClient = await db.connect();
  try {
    await client.query('BEGIN');
    const inserted = await client.query(
      `INSERT INTO attendance_sessions (company_id, user_id, work_mode, current_status)
       VALUES ($1, $2, $3, 'WORKING')
       ON CONFLICT (company_id, user_id, work_date) DO NOTHING
       RETURNING id, company_id, user_id, work_date, work_mode, current_status, clock_in_at, clock_out_at`,
      [companyId, user.sub, parsed.data.work_mode || null]
    );
    if (!inserted.rows.length) {
      await client.query('ROLLBACK');
      return res.status(409).json({ message: 'Ya existe una jornada registrada para hoy.' });
    }
    await client.query(
      `INSERT INTO attendance_events (session_id, company_id, user_id, event_type)
       VALUES ($1, $2, $3, 'CLOCK_IN')`,
      [inserted.rows[0].id, companyId, user.sub]
    );
    await client.query('COMMIT');
    await logAudit(db, req, {
      companyId,
      action: 'ATTENDANCE_CLOCK_IN',
      entityType: 'ATTENDANCE_SESSION',
      entityId: inserted.rows[0].id,
      after: { work_mode: parsed.data.work_mode || null, current_status: 'WORKING' },
      severity: AuditSeverity.INFO,
    });
    return res.status(201).json({ message: 'Entrada registrada.', data: inserted.rows[0] });
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

async function getConsumedBreakMinutes(client: PoolClient, sessionId: string) {
  const { rows } = await client.query(
    `SELECT COALESCE(SUM(EXTRACT(EPOCH FROM (finish.event_at - start.event_at)) / 60), 0)::float AS minutes
     FROM attendance_events start
     JOIN LATERAL (
       SELECT event_at FROM attendance_events
       WHERE session_id = start.session_id
         AND event_type = 'BREAK_END' AND event_at > start.event_at
       ORDER BY event_at LIMIT 1
     ) finish ON TRUE
     WHERE start.session_id = $1 AND start.event_type = 'BREAK_START'`,
    [sessionId]
  );
  return Number(rows[0]?.minutes || 0);
}

export async function recordAttendanceEvent(req: Request, res: Response) {
  const parsed = attendanceEventSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ message: 'Evento de jornada inválido.' });
  const { companyId } = req.params;
  const user = req.user!;
  const client: PoolClient = await db.connect();
  try {
    await client.query('BEGIN');
    const sessionRes = await client.query(
      `SELECT id, current_status FROM attendance_sessions
       WHERE company_id = $1 AND user_id = $2 AND work_date = CURRENT_DATE
       FOR UPDATE`,
      [companyId, user.sub]
    );
    if (!sessionRes.rows.length || sessionRes.rows[0].current_status === 'CLOCKED_OUT') {
      await client.query('ROLLBACK');
      return res.status(409).json({ message: 'No hay una jornada activa para registrar este evento.' });
    }
    const session = sessionRes.rows[0];
    const eventType = parsed.data.event_type;
    const allowedFrom: Record<string, string> = {
      BREAK_START: 'WORKING',
      BREAK_END: 'ON_BREAK',
      RESTROOM_START: 'WORKING',
      RESTROOM_END: 'RESTROOM',
    };
    if (session.current_status !== allowedFrom[eventType]) {
      await client.query('ROLLBACK');
      return res.status(409).json({ message: 'El evento no coincide con el estado actual de la jornada.' });
    }

    if (eventType === 'BREAK_START') {
      const settings = await readSettings(companyId);
      const consumedMinutes = await getConsumedBreakMinutes(client, session.id);
      if (settings.allowed_break_minutes === 0 || consumedMinutes >= settings.allowed_break_minutes) {
        await client.query('ROLLBACK');
        return res.status(400).json({ message: 'Ya se alcanzó el tiempo de descanso permitido.' });
      }
      if (!settings.allow_multiple_breaks) {
        const count = await client.query(
          `SELECT COUNT(*)::int AS count FROM attendance_events
           WHERE session_id = $1 AND event_type = 'BREAK_START'`,
          [session.id]
        );
        if (count.rows[0].count > 0) {
          await client.query('ROLLBACK');
          return res.status(400).json({ message: 'La configuración permite un solo break por jornada.' });
        }
      }
    }

    const nextStatus =
      eventType === 'BREAK_START' ? 'ON_BREAK' :
      eventType === 'RESTROOM_START' ? 'RESTROOM' :
      'WORKING';
    await client.query(
      `INSERT INTO attendance_events (session_id, company_id, user_id, event_type, note)
       VALUES ($1, $2, $3, $4, $5)`,
      [session.id, companyId, user.sub, eventType, parsed.data.note || null]
    );
    await client.query(
      `UPDATE attendance_sessions SET current_status = $1 WHERE id = $2`,
      [nextStatus, session.id]
    );
    await client.query('COMMIT');
    await logAudit(db, req, {
      companyId,
      action: 'ATTENDANCE_EVENT_RECORDED',
      entityType: 'ATTENDANCE_SESSION',
      entityId: session.id,
      after: { event_type: eventType, current_status: nextStatus },
      severity: AuditSeverity.INFO,
    });
    return res.json({ message: 'Evento de jornada registrado.', data: { current_status: nextStatus } });
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

export async function clockOut(req: Request, res: Response) {
  const { companyId } = req.params;
  const user = req.user!;
  const client = await db.connect();
  try {
    await client.query('BEGIN');
    const { rows } = await client.query(
      `SELECT id, current_status FROM attendance_sessions
       WHERE company_id = $1 AND user_id = $2 AND work_date = CURRENT_DATE
       FOR UPDATE`,
      [companyId, user.sub]
    );
    if (!rows.length || rows[0].current_status !== 'WORKING') {
      await client.query('ROLLBACK');
      return res.status(409).json({ message: 'Finaliza el break o el seguimiento informativo antes de marcar salida.' });
    }
    await client.query(
      `UPDATE attendance_sessions SET current_status = 'CLOCKED_OUT', clock_out_at = NOW()
       WHERE id = $1`,
      [rows[0].id]
    );
    await client.query(
      `INSERT INTO attendance_events (session_id, company_id, user_id, event_type)
       VALUES ($1, $2, $3, 'CLOCK_OUT')`,
      [rows[0].id, companyId, user.sub]
    );
    await client.query('COMMIT');
    await logAudit(db, req, {
      companyId,
      action: 'ATTENDANCE_CLOCK_OUT',
      entityType: 'ATTENDANCE_SESSION',
      entityId: rows[0].id,
      after: { current_status: 'CLOCKED_OUT' },
      severity: AuditSeverity.INFO,
    });
    return res.json({ message: 'Salida registrada.' });
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

export async function listAttendanceHistory(req: Request, res: Response) {
  const { companyId } = req.params;
  const user = req.user!;
  const parsed = attendanceHistorySchema.safeParse(req.query);
  if (!parsed.success) return res.status(400).json({ message: 'Filtros de historial inválidos.' });
  const filters = parsed.data;
  if (filters.from && filters.to && filters.from > filters.to) {
    return res.status(400).json({ message: 'La fecha inicial debe ser anterior a la fecha final.' });
  }
  const requestedUserId = filters.user_id || user.sub;
  if (requestedUserId !== user.sub && !(await canManageCompanyPeople(user.sub, user.account_type, companyId))) {
    return res.status(403).json({ message: 'Solo puedes consultar tu historial de jornada.' });
  }
  const conditions = ['s.company_id = $1', 's.user_id = $2'];
  const values: unknown[] = [companyId, requestedUserId];
  let index = 3;
  if (filters.from) {
    conditions.push(`s.work_date >= $${index++}::date`);
    values.push(filters.from);
  }
  if (filters.to) {
    conditions.push(`s.work_date <= $${index++}::date`);
    values.push(filters.to);
  }
  const where = conditions.join(' AND ');
  const count = await db.query(
    `SELECT COUNT(*)::int AS total FROM attendance_sessions s WHERE ${where}`,
    values
  );
  const { rows } = await db.query(
    `SELECT s.id, s.user_id, u.full_name, s.work_date, s.work_mode, s.current_status,
            s.clock_in_at, s.clock_out_at,
            COALESCE(json_agg(json_build_object(
              'event_type', e.event_type, 'event_at', e.event_at, 'note', e.note
            ) ORDER BY e.event_at) FILTER (WHERE e.id IS NOT NULL), '[]'::json) AS events
     FROM attendance_sessions s
     JOIN users u ON u.id = s.user_id
     LEFT JOIN attendance_events e ON e.session_id = s.id
     WHERE ${where}
     GROUP BY s.id, u.full_name
     ORDER BY s.work_date DESC
     LIMIT $${index} OFFSET $${index + 1}`,
    [...values, filters.limit, (filters.page - 1) * filters.limit]
  );
  return res.json(buildPaginatedResponse(rows, count.rows[0].total, filters.page, filters.limit));
}
