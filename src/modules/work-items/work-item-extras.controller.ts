import { randomUUID } from 'crypto';
import { Request, Response } from 'express';
import { z } from 'zod';
import { db } from '../../config/db';
import { emitToCompany } from '../../utils/realtimeHub';
import {
  deletePrivateObject,
  downloadPrivateObject,
  uploadPrivateObject,
} from '../../utils/supabaseStorage';

const attachmentsBucket = () => process.env.SUPABASE_PROJECT_DOCUMENTS_BUCKET || 'work-item-attachments';

const allowedMimeTypes = new Set([
  'application/pdf',
  'application/msword',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.ms-excel',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'text/plain',
  'text/markdown',
  'text/csv',
  'image/png',
  'image/jpeg',
  'image/webp',
  'image/gif',
]);

async function assertWorkItemExists(companyId: string, projectId: string, itemId: string) {
  const { rows } = await db.query(
    `SELECT id, title, original_estimate_hours, start_date, due_date
     FROM work_items WHERE id = $1 AND project_id = $2 AND company_id = $3`,
    [itemId, projectId, companyId]
  );
  return rows[0] || null;
}

// =========================================================================
// TIME TRACKING (Timer Start/Stop + Manual Entry + Estimate/Schedule Dates)
// =========================================================================

export async function listWorkItemTimeLogs(req: Request, res: Response) {
  const { companyId, projectId, itemId } = req.params;
  const item = await assertWorkItemExists(companyId, projectId, itemId);
  if (!item) return res.status(404).json({ message: 'Work Item no encontrado.' });

  const { rows } = await db.query(
    `SELECT l.id, l.work_item_id, l.user_id, u.full_name AS user_name,
            l.started_at, l.ended_at, l.duration_minutes::float AS duration_minutes,
            l.is_billable, l.description, l.created_at
     FROM work_item_time_logs l
     JOIN users u ON u.id = l.user_id
     WHERE l.company_id = $1 AND l.project_id = $2 AND l.work_item_id = $3
     ORDER BY l.started_at DESC`,
    [companyId, projectId, itemId]
  );

  const activeTimer = rows.find((r) => !r.ended_at && r.user_id === req.user!.sub) || null;
  const totalMinutes = rows.reduce((sum, r) => {
    if (r.ended_at) return sum + Number(r.duration_minutes || 0);
    const liveMin = Math.max(0, (Date.now() - new Date(r.started_at).getTime()) / 60000);
    return sum + liveMin;
  }, 0);

  return res.json({
    data: rows,
    active_timer: activeTimer,
    total_minutes: Math.round(totalMinutes * 100) / 100,
    total_hours: Math.round((totalMinutes / 60) * 100) / 100,
    original_estimate_hours: item.original_estimate_hours != null ? Number(item.original_estimate_hours) : null,
    start_date: item.start_date,
    due_date: item.due_date,
  });
}

export async function startWorkItemTimer(req: Request, res: Response) {
  const { companyId, projectId, itemId } = req.params;
  const userId = req.user!.sub;
  const item = await assertWorkItemExists(companyId, projectId, itemId);
  if (!item) return res.status(404).json({ message: 'Work Item no encontrado.' });

  // Stop any previously running timer for this user in this company
  await db.query(
    `UPDATE work_item_time_logs
     SET ended_at = NOW(),
         duration_minutes = ROUND(GREATEST(1, EXTRACT(EPOCH FROM (NOW() - started_at)) / 60.0)::numeric, 2)
     WHERE company_id = $1 AND user_id = $2 AND ended_at IS NULL`,
    [companyId, userId]
  );

  const isBillable = req.body?.is_billable !== false;
  const description = typeof req.body?.description === 'string' ? req.body.description.trim() : null;

  const { rows } = await db.query(
    `INSERT INTO work_item_time_logs (company_id, project_id, work_item_id, user_id, started_at, is_billable, description)
     VALUES ($1, $2, $3, $4, NOW(), $5, $6)
     RETURNING id, work_item_id, user_id, started_at, ended_at, duration_minutes::float AS duration_minutes, is_billable, description`,
    [companyId, projectId, itemId, userId, isBillable, description]
  );

  emitToCompany(companyId, 'board_updated', { projectId, itemId, action: 'timer_started' });
  return res.status(201).json({ message: 'Cronómetro iniciado.', data: rows[0] });
}

export async function stopWorkItemTimer(req: Request, res: Response) {
  const { companyId, projectId, itemId } = req.params;
  const userId = req.user!.sub;

  const { rows } = await db.query(
    `UPDATE work_item_time_logs
     SET ended_at = NOW(),
         duration_minutes = ROUND(GREATEST(1, EXTRACT(EPOCH FROM (NOW() - started_at)) / 60.0)::numeric, 2)
     WHERE company_id = $1 AND project_id = $2 AND work_item_id = $3 AND user_id = $4 AND ended_at IS NULL
     RETURNING id, work_item_id, user_id, started_at, ended_at, duration_minutes::float AS duration_minutes, is_billable, description`,
    [companyId, projectId, itemId, userId]
  );

  if (!rows.length) {
    return res.status(404).json({ message: 'No tienes un cronómetro activo en esta tarea.' });
  }

  emitToCompany(companyId, 'board_updated', { projectId, itemId, action: 'timer_stopped' });
  return res.json({ message: 'Cronómetro detenido y tiempo registrado.', data: rows[0] });
}

const manualTimeSchema = z.object({
  duration_minutes: z.coerce.number().min(1).max(24 * 60),
  is_billable: z.boolean().optional().default(true),
  description: z.string().max(500).optional().nullable(),
  started_at: z.string().optional(),
});

export async function addManualTimeLog(req: Request, res: Response) {
  const { companyId, projectId, itemId } = req.params;
  const userId = req.user!.sub;
  const item = await assertWorkItemExists(companyId, projectId, itemId);
  if (!item) return res.status(404).json({ message: 'Work Item no encontrado.' });

  const parsed = manualTimeSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ message: 'Duración inválida (1 a 1440 minutos).' });
  }
  const { duration_minutes, is_billable, description, started_at } = parsed.data;
  const startDate = started_at && !Number.isNaN(Date.parse(started_at)) ? new Date(started_at) : new Date();
  const endDate = new Date(startDate.getTime() + duration_minutes * 60_000);

  const { rows } = await db.query(
    `INSERT INTO work_item_time_logs
       (company_id, project_id, work_item_id, user_id, started_at, ended_at, duration_minutes, is_billable, description)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
     RETURNING id, work_item_id, user_id, started_at, ended_at, duration_minutes::float AS duration_minutes, is_billable, description`,
    [companyId, projectId, itemId, userId, startDate, endDate, duration_minutes, is_billable, description || null]
  );

  return res.status(201).json({ message: 'Tiempo registrado.', data: rows[0] });
}

export async function deleteTimeLog(req: Request, res: Response) {
  const { companyId, projectId, itemId, logId } = req.params;
  const { rowCount } = await db.query(
    `DELETE FROM work_item_time_logs
     WHERE id = $1 AND company_id = $2 AND project_id = $3 AND work_item_id = $4`,
    [logId, companyId, projectId, itemId]
  );
  if (!rowCount) return res.status(404).json({ message: 'Registro de tiempo no encontrado.' });
  return res.json({ message: 'Registro de tiempo eliminado.' });
}

const planningFieldsSchema = z.object({
  original_estimate_hours: z.coerce.number().min(0).max(5000).nullable().optional(),
  start_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
  due_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
});

export async function updateWorkItemPlanning(req: Request, res: Response) {
  const { companyId, projectId, itemId } = req.params;
  const parsed = planningFieldsSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ message: 'Fechas o estimado inválidos.' });

  const { original_estimate_hours, start_date, due_date } = parsed.data;
  const { rows } = await db.query(
    `UPDATE work_items
     SET original_estimate_hours = COALESCE($4, original_estimate_hours),
         start_date = CASE WHEN $5::text = '__KEEP__' THEN start_date ELSE $5::date END,
         due_date = CASE WHEN $6::text = '__KEEP__' THEN due_date ELSE $6::date END,
         updated_at = NOW()
     WHERE id = $1 AND project_id = $2 AND company_id = $3
     RETURNING id, original_estimate_hours::float AS original_estimate_hours, start_date, due_date`,
    [
      itemId,
      projectId,
      companyId,
      original_estimate_hours !== undefined ? original_estimate_hours : null,
      start_date === undefined ? '__KEEP__' : start_date,
      due_date === undefined ? '__KEEP__' : due_date,
    ]
  );
  if (!rows.length) return res.status(404).json({ message: 'Work Item no encontrado.' });
  return res.json({ message: 'Planificación actualizada.', data: rows[0] });
}

// =========================================================================
// WEEKLY TIMESHEET (Company-wide + CSV Export)
// =========================================================================

export async function getCompanyTimesheet(req: Request, res: Response) {
  const { companyId } = req.params;
  const from = typeof req.query.from === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(req.query.from)
    ? req.query.from
    : new Date(Date.now() - 6 * 86400_000).toISOString().slice(0, 10);
  const to = typeof req.query.to === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(req.query.to)
    ? req.query.to
    : new Date().toISOString().slice(0, 10);
  const projectId = typeof req.query.project_id === 'string' && req.query.project_id ? req.query.project_id : null;
  const userIdFilter = typeof req.query.user_id === 'string' && req.query.user_id ? req.query.user_id : null;
  const format = String(req.query.format || 'json').toLowerCase();

  const { rows } = await db.query(
    `SELECT l.id, l.started_at, l.ended_at,
            l.duration_minutes::float AS duration_minutes,
            ROUND((l.duration_minutes / 60.0)::numeric, 2)::float AS hours,
            l.is_billable, l.description,
            u.id AS user_id, u.full_name AS user_name, u.email AS user_email,
            p.id AS project_id, p.name AS project_name,
            wi.id AS work_item_id, wi.backlog_order, wi.title AS work_item_title, wi.type AS work_item_type
     FROM work_item_time_logs l
     JOIN users u ON u.id = l.user_id
     JOIN projects p ON p.id = l.project_id
     JOIN work_items wi ON wi.id = l.work_item_id
     WHERE l.company_id = $1
       AND l.started_at >= $2::date
       AND l.started_at < ($3::date + INTERVAL '1 day')
       AND ($4::uuid IS NULL OR l.project_id = $4::uuid)
       AND ($5::uuid IS NULL OR l.user_id = $5::uuid)
     ORDER BY l.started_at DESC`,
    [companyId, from, to, projectId, userIdFilter]
  );

  if (format === 'csv') {
    const header = 'Fecha,Colaborador,Proyecto,Tarea,Horas,Facturable,Nota';
    const csvRows = rows.map((r) => {
      const esc = (v: unknown) => `"${String(v ?? '').replace(/"/g, '""')}"`;
      return [
        esc(new Date(r.started_at).toISOString().slice(0, 10)),
        esc(r.user_name),
        esc(r.project_name),
        esc(`#${r.backlog_order} ${r.work_item_title}`),
        r.hours,
        r.is_billable ? 'Si' : 'No',
        esc(r.description || ''),
      ].join(',');
    });
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="timesheet_${from}_${to}.csv"`);
    return res.send([header, ...csvRows].join('\n'));
  }

  const totalHours = Math.round(rows.reduce((s, r) => s + Number(r.hours || 0), 0) * 100) / 100;
  const billableHours = Math.round(
    rows.filter((r) => r.is_billable).reduce((s, r) => s + Number(r.hours || 0), 0) * 100
  ) / 100;

  return res.json({
    range: { from, to },
    summary: {
      total_entries: rows.length,
      total_hours: totalHours,
      billable_hours: billableHours,
      non_billable_hours: Math.round((totalHours - billableHours) * 100) / 100,
    },
    data: rows,
  });
}

// =========================================================================
// CHECKLISTS / SUBTASKS
// =========================================================================

export async function listWorkItemChecklists(req: Request, res: Response) {
  const { companyId, projectId, itemId } = req.params;
  const { rows } = await db.query(
    `SELECT c.id, c.work_item_id, c.title, c.is_completed, c.position,
            c.assigned_to, u.full_name AS assigned_to_name, c.created_at
     FROM work_item_checklists c
     LEFT JOIN users u ON u.id = c.assigned_to
     WHERE c.company_id = $1 AND c.project_id = $2 AND c.work_item_id = $3
     ORDER BY c.position ASC, c.created_at ASC`,
    [companyId, projectId, itemId]
  );
  const completed = rows.filter((r) => r.is_completed).length;
  return res.json({
    data: rows,
    progress: { total: rows.length, completed, percentage: rows.length ? Math.round((completed / rows.length) * 100) : 0 },
  });
}

export async function createChecklistItem(req: Request, res: Response) {
  const { companyId, projectId, itemId } = req.params;
  const title = typeof req.body?.title === 'string' ? req.body.title.trim() : '';
  if (!title || title.length > 300) return res.status(400).json({ message: 'Título de subtarea requerido.' });

  const item = await assertWorkItemExists(companyId, projectId, itemId);
  if (!item) return res.status(404).json({ message: 'Work Item no encontrado.' });

  const posRes = await db.query(
    `SELECT COALESCE(MAX(position), -1) + 1 AS next_pos FROM work_item_checklists WHERE work_item_id = $1`,
    [itemId]
  );
  const { rows } = await db.query(
    `INSERT INTO work_item_checklists (company_id, project_id, work_item_id, title, position, created_by)
     VALUES ($1, $2, $3, $4, $5, $6)
     RETURNING id, work_item_id, title, is_completed, position, created_at`,
    [companyId, projectId, itemId, title, posRes.rows[0].next_pos, req.user!.sub]
  );
  emitToCompany(companyId, 'board_updated', { projectId, itemId, action: 'checklist_added' });
  return res.status(201).json({ data: rows[0] });
}

export async function updateChecklistItem(req: Request, res: Response) {
  const { companyId, projectId, itemId, checkId } = req.params;
  const { title, is_completed } = req.body as { title?: string; is_completed?: boolean };
  const { rows } = await db.query(
    `UPDATE work_item_checklists
     SET title = COALESCE($5, title),
         is_completed = COALESCE($6, is_completed)
     WHERE id = $1 AND company_id = $2 AND project_id = $3 AND work_item_id = $4
     RETURNING id, work_item_id, title, is_completed, position, created_at`,
    [
      checkId,
      companyId,
      projectId,
      itemId,
      typeof title === 'string' && title.trim() ? title.trim() : null,
      typeof is_completed === 'boolean' ? is_completed : null,
    ]
  );
  if (!rows.length) return res.status(404).json({ message: 'Ítem de checklist no encontrado.' });
  emitToCompany(companyId, 'board_updated', { projectId, itemId, action: 'checklist_updated' });
  return res.json({ data: rows[0] });
}

export async function deleteChecklistItem(req: Request, res: Response) {
  const { companyId, projectId, itemId, checkId } = req.params;
  const { rowCount } = await db.query(
    `DELETE FROM work_item_checklists
     WHERE id = $1 AND company_id = $2 AND project_id = $3 AND work_item_id = $4`,
    [checkId, companyId, projectId, itemId]
  );
  if (!rowCount) return res.status(404).json({ message: 'Ítem de checklist no encontrado.' });
  emitToCompany(companyId, 'board_updated', { projectId, itemId, action: 'checklist_deleted' });
  return res.json({ message: 'Subtarea eliminada.' });
}

// =========================================================================
// DIRECT WORK ITEM ATTACHMENTS (Supabase Storage or Local Disk Fallback)
// =========================================================================

export async function listWorkItemAttachments(req: Request, res: Response) {
  const { companyId, projectId, itemId } = req.params;
  const { rows } = await db.query(
    `SELECT a.id, a.work_item_id, a.file_name, a.mime_type, a.file_size_bytes,
            a.uploaded_by, u.full_name AS uploaded_by_name, a.created_at
     FROM work_item_attachments a
     JOIN users u ON u.id = a.uploaded_by
     WHERE a.company_id = $1 AND a.project_id = $2 AND a.work_item_id = $3
     ORDER BY a.created_at DESC`,
    [companyId, projectId, itemId]
  );
  return res.json({ data: rows });
}

export async function uploadWorkItemAttachment(req: Request, res: Response) {
  const { companyId, projectId, itemId } = req.params;
  const file = req.file;
  if (!file) return res.status(400).json({ message: 'Selecciona un archivo.' });
  if (file.size < 1 || file.size > 15 * 1024 * 1024) {
    return res.status(400).json({ message: 'El archivo debe pesar máximo 15 MB.' });
  }
  if (!allowedMimeTypes.has(file.mimetype)) {
    return res.status(400).json({ message: 'Tipo de archivo no permitido.' });
  }
  const item = await assertWorkItemExists(companyId, projectId, itemId);
  if (!item) return res.status(404).json({ message: 'Work Item no encontrado.' });

  const attId = randomUUID();
  const safeName = (file.originalname.split(/[\\/]/).pop() || 'archivo').slice(0, 255);
  const ext = safeName.match(/\.[a-zA-Z0-9]{1,10}$/)?.[0].toLowerCase() || '';
  const objectPath = `${companyId}/${projectId}/${itemId}/${attId}${ext}`;

  await uploadPrivateObject(attachmentsBucket(), objectPath, file.buffer, file.mimetype);

  const { rows } = await db.query(
    `INSERT INTO work_item_attachments
       (company_id, project_id, work_item_id, file_name, mime_type, file_size_bytes, storage_url, uploaded_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
     RETURNING id, work_item_id, file_name, mime_type, file_size_bytes, uploaded_by, created_at`,
    [companyId, projectId, itemId, safeName, file.mimetype, file.size, objectPath, req.user!.sub]
  );

  return res.status(201).json({ message: 'Archivo adjuntado.', data: rows[0] });
}

export async function downloadWorkItemAttachment(req: Request, res: Response) {
  const { companyId, projectId, itemId, attachmentId } = req.params;
  const { rows } = await db.query(
    `SELECT file_name, mime_type, storage_url FROM work_item_attachments
     WHERE id = $1 AND company_id = $2 AND project_id = $3 AND work_item_id = $4`,
    [attachmentId, companyId, projectId, itemId]
  );
  if (!rows.length) return res.status(404).json({ message: 'Adjunto no encontrado.' });

  const { file, contentType } = await downloadPrivateObject(attachmentsBucket(), rows[0].storage_url);
  res.setHeader('Content-Type', rows[0].mime_type || contentType);
  res.setHeader('Content-Disposition', `attachment; filename="${encodeURIComponent(rows[0].file_name)}"`);
  return res.send(file);
}

export async function deleteWorkItemAttachment(req: Request, res: Response) {
  const { companyId, projectId, itemId, attachmentId } = req.params;
  const { rows } = await db.query(
    `DELETE FROM work_item_attachments
     WHERE id = $1 AND company_id = $2 AND project_id = $3 AND work_item_id = $4
     RETURNING storage_url`,
    [attachmentId, companyId, projectId, itemId]
  );
  if (!rows.length) return res.status(404).json({ message: 'Adjunto no encontrado.' });
  await deletePrivateObject(attachmentsBucket(), rows[0].storage_url).catch(() => undefined);
  return res.json({ message: 'Adjunto eliminado.' });
}
