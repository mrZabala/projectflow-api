import { randomUUID } from 'crypto';
import { Request, Response } from 'express';
import { PoolClient } from 'pg';
import { db } from '../../config/db';
import { AccountType, AuditSeverity, NotificationType } from '../../constants/enums';
import { evaluateProjectPermission } from '../../middlewares/permission.middleware';
import { buildPaginatedResponse } from '../../utils/pagination';
import { deletePrivateObject, downloadPrivateObject, uploadPrivateObject } from '../../utils/supabaseStorage';
import { logAudit } from '../../utils/auditLogger';
import { createNotification } from '../notifications/notificationHelper';
import { canReviewCompanyApprovals, getSupervisorIds, notifySupervisors } from '../supervisor-inbox/supervisor-inbox.service';
import {
  adhocListSchema,
  convertAdhocActivitySchema,
  createAdhocActivitySchema,
  reviewAdhocActivitySchema,
} from './adhoc-activities.schemas';

const evidenceBucket = () => process.env.SUPABASE_ADHOC_EVIDENCE_BUCKET || 'employee-evidence';
const evidenceExtensions: Record<string, string> = {
  'application/pdf': 'pdf',
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/webp': 'webp',
  'text/plain': 'txt',
  'text/csv': 'csv',
};

async function getVisibleSupervisorProjects(companyId: string, userId: string) {
  const { rows } = await db.query(
    `SELECT id FROM projects WHERE company_id = $1 AND status <> 'ARCHIVED'`,
    [companyId]
  );
  const visible: string[] = [];
  for (const project of rows) {
    if ((await getSupervisorIds(companyId, project.id)).includes(userId)) {
      visible.push(project.id);
    }
  }
  return visible;
}

export async function listAdhocActivities(req: Request, res: Response) {
  const { companyId } = req.params;
  const user = req.user!;
  const parsed = adhocListSchema.safeParse(req.query);
  if (!parsed.success) return res.status(400).json({ message: 'Filtros de actividades inválidos.' });
  const { project_id, user_id, status, category, from, to, page, limit } = parsed.data;
  const companySupervisor = await canReviewCompanyApprovals(user.sub, user.account_type, companyId);
  const supervisedProjects = companySupervisor
    ? null
    : await getVisibleSupervisorProjects(companyId, user.sub);

  const visibilityConditions = ['a.company_id = $1'];
  const visibilityValues: unknown[] = [companyId];
  if (!companySupervisor) {
    if (supervisedProjects?.length) {
      visibilityValues.push(user.sub, supervisedProjects);
      visibilityConditions.push(
        `(a.user_id = $${visibilityValues.length - 1} OR a.project_id = ANY($${visibilityValues.length}::uuid[]))`
      );
    } else {
      visibilityValues.push(user.sub);
      visibilityConditions.push(`a.user_id = $${visibilityValues.length}`);
    }
  }
  const conditions = [...visibilityConditions];
  const values: unknown[] = [...visibilityValues];
  if (project_id) {
    values.push(project_id);
    conditions.push(`a.project_id = $${values.length}`);
  }
  if (user_id && (companySupervisor || supervisedProjects?.length)) {
    values.push(user_id);
    conditions.push(`a.user_id = $${values.length}`);
  }
  if (status) {
    values.push(status);
    conditions.push(`a.status = $${values.length}`);
  }
  if (category) {
    values.push(category);
    conditions.push(`a.category = $${values.length}`);
  }
  if (from) {
    values.push(from);
    conditions.push(`a.work_date >= $${values.length}::date`);
  }
  if (to) {
    values.push(to);
    conditions.push(`a.work_date <= $${values.length}::date`);
  }
  const where = conditions.join(' AND ');
  const count = await db.query(
    `SELECT COUNT(*)::int AS total FROM adhoc_activities a WHERE ${where}`,
    values
  );
  const { rows } = await db.query(
    `SELECT a.id, a.company_id, a.project_id, p.name AS project_name,
            a.user_id, u.full_name AS user_name, a.title, a.description,
            a.category, a.work_date, a.hours_spent::float AS hours_spent,
            (a.evidence_url IS NOT NULL) AS has_evidence,
            CASE WHEN a.evidence_url LIKE 'external:%' THEN SUBSTRING(a.evidence_url FROM 10) ELSE NULL END AS evidence_link,
            a.status, a.reviewed_by, reviewer.full_name AS reviewed_by_name,
            a.review_note, a.converted_work_item_id, a.reviewed_at,
            a.created_at, a.updated_at
     FROM adhoc_activities a
     LEFT JOIN projects p ON p.id = a.project_id AND p.company_id = a.company_id
     JOIN users u ON u.id = a.user_id
     LEFT JOIN users reviewer ON reviewer.id = a.reviewed_by
     WHERE ${where}
     ORDER BY CASE a.status WHEN 'PENDING_REVIEW' THEN 0 ELSE 1 END,
              a.work_date DESC, a.created_at DESC
     LIMIT $${values.length + 1} OFFSET $${values.length + 2}`,
    [...values, limit, (page - 1) * limit]
  );
  const summary = await db.query(
    `SELECT
       COUNT(*) FILTER (WHERE status = 'PENDING_REVIEW')::int AS pending_count,
       COALESCE(SUM(hours_spent) FILTER (
         WHERE work_date >= DATE_TRUNC('week', CURRENT_DATE)::date
           AND status <> 'REJECTED'
       ), 0)::float AS hours_this_week,
       COUNT(*) FILTER (WHERE status = 'ACKNOWLEDGED')::int AS acknowledged_count
     FROM adhoc_activities a
     WHERE ${visibilityConditions.join(' AND ')}`,
    visibilityValues
  );
  const visibleRows = await Promise.all(rows.map(async (row) => {
    const canReview = Boolean(
      companySupervisor || (row.project_id && supervisedProjects?.includes(row.project_id))
    );
    const canCreateTask = Boolean(
      companySupervisor ||
      (row.project_id && supervisedProjects?.includes(row.project_id)) ||
      (row.project_id && await evaluateProjectPermission(
        user.sub, user.account_type, user.access_level, companyId, row.project_id, 'workitem.create'
      ))
    );
    return { ...row, can_review: canReview, can_convert: canCreateTask };
  }));
  return res.json({
    ...buildPaginatedResponse(visibleRows, count.rows[0].total, page, limit),
    summary: summary.rows[0],
  });
}

export async function createAdhocActivity(req: Request, res: Response) {
  const { companyId } = req.params;
  const user = req.user!;
  const parsed = createAdhocActivitySchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({
      message: 'Datos de la actividad inválidos.',
      errors: parsed.error.flatten().fieldErrors,
    });
  }
  const file = req.file;
  if (file && (file.size < 1 || file.size > 15 * 1024 * 1024)) {
    return res.status(400).json({ message: 'La evidencia debe pesar entre 1 byte y 15 MB.' });
  }
  if (file && !evidenceExtensions[file.mimetype]) {
    return res.status(400).json({ message: 'La evidencia debe ser PDF, PNG, JPG, WEBP, TXT o CSV.' });
  }
  if (file && parsed.data.evidence_url) {
    return res.status(400).json({ message: 'Adjunta un archivo o incluye un enlace, pero no ambos.' });
  }
  const projectId = parsed.data.project_id || null;
  if (projectId) {
    const project = await db.query(
      `SELECT 1 FROM projects WHERE id = $1 AND company_id = $2`,
      [projectId, companyId]
    );
    if (!project.rows.length) return res.status(404).json({ message: 'Proyecto no encontrado en esta empresa.' });
    const canView = await evaluateProjectPermission(
      user.sub, user.account_type, user.access_level, companyId, projectId, 'project.view'
    );
    if (!canView) return res.status(403).json({ message: 'No tienes acceso a este proyecto.' });
  }

  const id = randomUUID();
  const extension = file ? evidenceExtensions[file.mimetype] : null;
  const objectPath = file ? `${companyId}/adhoc/${id}/evidence.${extension}` : null;
  if (file && objectPath) {
    await uploadPrivateObject(evidenceBucket(), objectPath, file.buffer, file.mimetype);
  }
  const evidenceValue = objectPath ? `storage:${objectPath}` : parsed.data.evidence_url ? `external:${parsed.data.evidence_url}` : null;
  let saved: Record<string, unknown>;
  try {
    const { rows } = await db.query(
      `INSERT INTO adhoc_activities (
         id, company_id, project_id, user_id, title, description, category,
         work_date, hours_spent, evidence_url
       )
       VALUES ($1, $2, $3, $4, $5, $6, $7, COALESCE($8::date, CURRENT_DATE), $9, $10)
       RETURNING id, project_id, user_id, title, description, category, work_date,
                 hours_spent::float AS hours_spent, (evidence_url IS NOT NULL) AS has_evidence,
                 status, created_at`,
      [
        id,
        companyId,
        projectId,
        user.sub,
        parsed.data.title,
        parsed.data.description,
        parsed.data.category,
        parsed.data.work_date || null,
        parsed.data.hours_spent,
        evidenceValue,
      ]
    );
    saved = rows[0];
  } catch (error) {
    if (objectPath) {
      try {
        await deletePrivateObject(evidenceBucket(), objectPath);
      } catch (cleanupError) {
        console.error('[adhoc-activities] Evidence cleanup failed:', cleanupError);
      }
    }
    throw error;
  }

  await notifySupervisors(companyId, projectId, {
    actorId: user.sub,
    type: NotificationType.ADHOC_ACTIVITY_REPORTED,
    title: 'Nueva actividad fuera de tarea',
    message: `${user.email} reportó "${parsed.data.title}" (${parsed.data.hours_spent} h).`,
    entityType: 'ADHOC_ACTIVITY',
    entityId: id,
  });
  await logAudit(db, req, {
    companyId,
    projectId,
    action: 'ADHOC_ACTIVITY_REPORTED',
    entityType: 'ADHOC_ACTIVITY',
    entityId: id,
    after: { title: parsed.data.title, category: parsed.data.category, hours_spent: parsed.data.hours_spent },
    severity: AuditSeverity.INFO,
  });
  return res.status(201).json({ message: 'Actividad reportada para revisión.', data: saved });
}

export async function reviewAdhocActivity(req: Request, res: Response) {
  const { companyId, activityId } = req.params;
  const user = req.user!;
  const parsed = reviewAdhocActivitySchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ message: 'Estado o nota de revisión inválidos.' });

  const client: PoolClient = await db.connect();
  let updated: Record<string, unknown>;
  let ownerId: string;
  let activityProjectId: string | null;
  try {
    await client.query('BEGIN');
    const selected = await client.query(
      `SELECT id, project_id, user_id, status, review_note
       FROM adhoc_activities
       WHERE id = $1 AND company_id = $2
       FOR UPDATE`,
      [activityId, companyId]
    );
    if (!selected.rows.length) {
      await client.query('ROLLBACK');
      return res.status(404).json({ message: 'Actividad no encontrada.' });
    }
    const activity = selected.rows[0];
    if (!(await canReviewCompanyApprovals(user.sub, user.account_type, companyId, activity.project_id))) {
      await client.query('ROLLBACK');
      return res.status(403).json({ message: 'No tienes permiso para revisar esta actividad.' });
    }
    if (activity.status !== 'PENDING_REVIEW') {
      await client.query('ROLLBACK');
      return res.status(409).json({ message: 'La actividad ya fue revisada.' });
    }
    ownerId = activity.user_id;
    activityProjectId = activity.project_id;
    const { rows } = await client.query(
      `UPDATE adhoc_activities
       SET status = $1, review_note = $2, reviewed_by = $3,
           reviewed_at = NOW(), updated_at = NOW()
       WHERE id = $4 AND company_id = $5
       RETURNING id, status, review_note, reviewed_by, reviewed_at`,
      [parsed.data.status, parsed.data.review_note || null, user.sub, activityId, companyId]
    );
    updated = rows[0];
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }

  await createNotification(db, {
    companyId,
    projectId: activityProjectId!,
    userId: ownerId!,
    type: NotificationType.ADHOC_ACTIVITY_REVIEWED,
    title: 'Tu actividad fue revisada',
    message: `La actividad quedó ${parsed.data.status === 'ACKNOWLEDGED' ? 'validada' : 'rechazada'}.${parsed.data.review_note ? ` Nota: ${parsed.data.review_note}` : ''}`,
    entityType: 'ADHOC_ACTIVITY',
    entityId: activityId,
  });
  await logAudit(db, req, {
    companyId,
    projectId: activityProjectId!,
    action: 'ADHOC_ACTIVITY_REVIEWED',
    entityType: 'ADHOC_ACTIVITY',
    entityId: activityId,
    after: { status: parsed.data.status, review_note: parsed.data.review_note || null },
    severity: AuditSeverity.INFO,
  });
  return res.json({ message: 'Revisión guardada.', data: updated! });
}

export async function convertAdhocActivityToTask(req: Request, res: Response) {
  const { companyId, activityId } = req.params;
  const user = req.user!;
  const parsed = convertAdhocActivitySchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ message: 'Proyecto de destino inválido.' });

  const client: PoolClient = await db.connect();
  let workItem: Record<string, unknown>;
  let projectId: string;
  let activityUserId: string;
  let workDate: string;
  let hoursSpent: number;
  try {
    await client.query('BEGIN');
    const selected = await client.query(
      `SELECT id, project_id, user_id, title, description, work_date,
              hours_spent::float AS hours_spent, status
       FROM adhoc_activities
       WHERE id = $1 AND company_id = $2
       FOR UPDATE`,
      [activityId, companyId]
    );
    if (!selected.rows.length) {
      await client.query('ROLLBACK');
      return res.status(404).json({ message: 'Actividad no encontrada.' });
    }
    const activity = selected.rows[0];
    projectId = parsed.data.project_id || activity.project_id;
    if (!projectId) {
      await client.query('ROLLBACK');
      return res.status(400).json({ message: 'Selecciona un proyecto para convertir esta actividad en tarea.' });
    }
    const canManage = await canReviewCompanyApprovals(user.sub, user.account_type, companyId, projectId);
    const canCreate = await evaluateProjectPermission(
      user.sub, user.account_type, user.access_level, companyId, projectId, 'workitem.create'
    );
    if (!canManage && !canCreate) {
      await client.query('ROLLBACK');
      return res.status(403).json({ message: 'No tienes permiso para convertir actividades en tareas.' });
    }
    if (activity.status === 'CONVERTED_TO_TASK') {
      await client.query('ROLLBACK');
      return res.status(409).json({ message: 'Esta actividad ya fue convertida en tarea.' });
    }
    if (activity.status === 'REJECTED') {
      await client.query('ROLLBACK');
      return res.status(409).json({ message: 'No se puede convertir una actividad rechazada.' });
    }
    const project = await client.query(
      `SELECT id FROM projects WHERE id = $1 AND company_id = $2 FOR UPDATE`,
      [projectId, companyId]
    );
    if (!project.rows.length) {
      await client.query('ROLLBACK');
      return res.status(404).json({ message: 'Proyecto no encontrado en esta empresa.' });
    }
    const order = await client.query(
      `SELECT COALESCE(MAX(backlog_order), 0) + 1 AS next_order
       FROM work_items WHERE company_id = $1 AND project_id = $2`,
      [companyId, projectId]
    );
    const created = await client.query(
      `INSERT INTO work_items (
         company_id, project_id, created_by, assigned_to, type, title, description,
         state, priority, estimated_hours, remaining_hours, backlog_order, completed_at
       )
       VALUES ($1, $2, $3, $4, 'TASK', $5, $6, 'CLOSED', 2, $7, 0, $8, NOW())
       RETURNING id, backlog_order, title, state, assigned_to, estimated_hours`,
      [
        companyId,
        projectId,
        user.sub,
        activity.user_id,
        activity.title,
        activity.description,
        activity.hours_spent,
        order.rows[0].next_order,
      ]
    );
    workItem = created.rows[0];
    activityUserId = activity.user_id;
    workDate = activity.work_date;
    hoursSpent = activity.hours_spent;
    await client.query(
      `INSERT INTO user_daily_worklogs (
         company_id, project_id, user_id, work_item_id, work_date, hours_logged, note
       )
       VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [
        companyId, projectId, activity.user_id, workItem.id,
        activity.work_date, activity.hours_spent,
        `Actividad operativa convertida: ${activity.title}`,
      ]
    );
    await client.query(
      `UPDATE adhoc_activities
       SET status = 'CONVERTED_TO_TASK', reviewed_by = $1, reviewed_at = NOW(),
           converted_work_item_id = $2, updated_at = NOW()
       WHERE id = $3 AND company_id = $4`,
      [user.sub, workItem.id, activityId, companyId]
    );
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }

  await createNotification(db, {
    companyId,
    projectId,
    userId: activityUserId!,
    type: NotificationType.ADHOC_ACTIVITY_REVIEWED,
    title: 'Actividad convertida en tarea',
    message: `"${String(workItem.title)}" se convirtió en tarea #${String(workItem.backlog_order)}.`,
    entityType: 'WORK_ITEM',
    entityId: String(workItem.id),
  });
  await logAudit(db, req, {
    companyId,
    projectId,
    action: 'ADHOC_ACTIVITY_CONVERTED',
    entityType: 'ADHOC_ACTIVITY',
    entityId: activityId,
    after: {
      work_item_id: workItem.id,
      work_date: workDate!,
      hours_spent: hoursSpent!,
    },
    severity: AuditSeverity.INFO,
  });
  return res.status(201).json({ message: 'Actividad convertida en Work Item.', data: workItem });
}

export async function downloadAdhocEvidence(req: Request, res: Response) {
  const { companyId, activityId } = req.params;
  const user = req.user!;
  const selected = await db.query(
    `SELECT id, user_id, project_id, evidence_url
     FROM adhoc_activities WHERE id = $1 AND company_id = $2`,
    [activityId, companyId]
  );
  if (!selected.rows.length) return res.status(404).json({ message: 'Actividad no encontrada.' });
  const activity = selected.rows[0];
  if (activity.user_id !== user.sub &&
      !(await canReviewCompanyApprovals(user.sub, user.account_type, companyId, activity.project_id))) {
    return res.status(403).json({ message: 'No tienes permiso para consultar esta evidencia.' });
  }
  if (activity.evidence_url?.startsWith('external:https://')) {
    return res.redirect(activity.evidence_url.slice('external:'.length));
  }
  const prefix = `${companyId}/adhoc/${activityId}/`;
  const objectPath = String(activity.evidence_url || '').replace(/^storage:/, '');
  if (!objectPath.startsWith(prefix)) return res.status(404).json({ message: 'La actividad no tiene evidencia adjunta.' });
  const { file, contentType } = await downloadPrivateObject(evidenceBucket(), objectPath);
  res.setHeader('Content-Type', contentType);
  res.setHeader('Content-Length', file.byteLength);
  res.setHeader('Content-Disposition', 'attachment; filename="evidencia"');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  return res.send(file);
}
