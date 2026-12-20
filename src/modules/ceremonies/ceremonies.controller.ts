import { Request, Response } from 'express';
import { db } from '../../config/db';
import { AuditSeverity, NotificationType } from '../../constants/enums';
import { logAudit } from '../../utils/auditLogger';
import { createNotification } from '../../utils/notificationLogger';
import { dispatchOutboundWebhook } from '../outbound-webhooks/outboundWebhooks.service';
import {
  createCeremonySchema,
  updateCeremonySchema,
  ceremonyStatusUpdateSchema,
  ceremonyTypeSchema,
  ceremonyStatusSchema,
} from './ceremonies.schemas';

export async function listCeremonies(req: Request, res: Response) {
  const { companyId, projectId } = req.params;
  const sprintId = typeof req.query.sprint_id === 'string' ? req.query.sprint_id : undefined;
  const typeResult = req.query.type
    ? ceremonyTypeSchema.safeParse(req.query.type)
    : { success: true as const, data: undefined };
  const statusResult = req.query.status
    ? ceremonyStatusSchema.safeParse(req.query.status)
    : { success: true as const, data: undefined };
  if (!typeResult.success || !statusResult.success) {
    return res.status(400).json({ message: 'Filtros de ceremonia inválidos.' });
  }

  const conditions = ['c.company_id = $1', 'c.project_id = $2'];
  const values: unknown[] = [companyId, projectId];
  if (sprintId) {
    values.push(sprintId);
    conditions.push(`c.sprint_id = $${values.length}`);
  }
  if (typeResult.success && typeResult.data) {
    values.push(typeResult.data);
    conditions.push(`c.ceremony_type = $${values.length}`);
  }
  if (statusResult.success && statusResult.data) {
    values.push(statusResult.data);
    conditions.push(`c.status = $${values.length}`);
  }

  const { rows } = await db.query(
    `SELECT c.*, u.full_name AS facilitator_name
     FROM scrum_ceremonies c
     LEFT JOIN users u ON u.id = c.facilitator_id
     WHERE ${conditions.join(' AND ')}
     ORDER BY c.scheduled_at DESC, c.created_at DESC`,
    values
  );
  return res.json({ data: rows });
}

export async function createCeremony(req: Request, res: Response) {
  const { companyId, projectId } = req.params;
  const user = req.user!;
  const parsed = createCeremonySchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({
      message: 'Datos de ceremonia inválidos.',
      errors: parsed.error.flatten().fieldErrors,
    });
  }
  const body = parsed.data;

  if (body.sprint_id) {
    const sprint = await db.query(
      `SELECT id FROM sprints WHERE id = $1 AND project_id = $2`,
      [body.sprint_id, projectId]
    );
    if (sprint.rows.length === 0) {
      return res.status(400).json({ message: 'El Sprint no pertenece a este proyecto.' });
    }
  }

  const participants = body.participants_ids || [];
  for (const participantId of participants) {
    const member = await db.query(
      `SELECT 1 FROM users u
       WHERE u.id = $1 AND u.company_id = $2
       UNION
       SELECT 1 FROM team_members tm
       JOIN teams t ON t.id = tm.team_id
       JOIN users u ON u.id = tm.user_id
       WHERE tm.user_id = $1 AND t.project_id = $3`,
      [participantId, companyId, projectId]
    );
    if (member.rows.length === 0) {
      return res.status(400).json({ message: 'Todos los participantes deben pertenecer al proyecto.' });
    }
  }

  const { rows } = await db.query(
    `INSERT INTO scrum_ceremonies (
       company_id, project_id, sprint_id, ceremony_type, title, status,
       facilitator_id, scheduled_at, duration_minutes, participants_ids, notes, action_items, created_by
     ) VALUES ($1,$2,$3,$4,$5,'SCHEDULED',$6,$7,$8,$9,$10,$11::jsonb,$12)
     RETURNING *`,
    [
      companyId, projectId, body.sprint_id || null, body.ceremony_type, body.title,
      body.facilitator_id || null, body.scheduled_at, body.duration_minutes || null,
      participants, body.notes || null, JSON.stringify(body.action_items || []), user.sub,
    ]
  );
  const ceremony = rows[0];

  await logAudit(db, req, {
    companyId, projectId, actorId: user.sub, actorRole: user.account_type,
    actorEmail: user.email, action: 'CEREMONY_CREATED', entityType: 'CEREMONY',
    entityId: ceremony.id, after: ceremony, severity: AuditSeverity.INFO,
  });
  for (const participantId of participants) {
    await createNotification({
      companyId, projectId, userId: participantId, type: NotificationType.PULL_REQUEST_UPDATED,
      title: 'Nueva ceremonia Scrum programada',
      message: `${body.title} · ${new Date(body.scheduled_at).toLocaleString()}`,
      entityType: 'CEREMONY', entityId: ceremony.id,
    });
  }
  return res.status(201).json({ data: ceremony });
}

export async function updateCeremony(req: Request, res: Response) {
  const { companyId, projectId, ceremonyId } = req.params;
  const user = req.user!;
  const parsed = updateCeremonySchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ message: 'Datos de ceremonia inválidos.', errors: parsed.error.flatten().fieldErrors });
  }
  const body = parsed.data;
  if (body.sprint_id) {
    const sprint = await db.query(`SELECT id FROM sprints WHERE id = $1 AND project_id = $2`, [body.sprint_id, projectId]);
    if (sprint.rows.length === 0) return res.status(400).json({ message: 'El Sprint no pertenece a este proyecto.' });
  }

  const beforeRes = await db.query(`SELECT * FROM scrum_ceremonies WHERE id = $1 AND company_id = $2 AND project_id = $3`, [ceremonyId, companyId, projectId]);
  if (beforeRes.rows.length === 0) return res.status(404).json({ message: 'Ceremonia no encontrada.' });
  const before = beforeRes.rows[0];

  const { rows } = await db.query(
    `UPDATE scrum_ceremonies SET
       title = COALESCE($1, title),
       sprint_id = CASE WHEN $2::boolean THEN $3 ELSE sprint_id END,
       ceremony_type = COALESCE($4, ceremony_type),
       facilitator_id = CASE WHEN $5::boolean THEN $6 ELSE facilitator_id END,
       scheduled_at = COALESCE($7, scheduled_at),
       participants_ids = COALESCE($8, participants_ids),
       duration_minutes = CASE WHEN $9::boolean THEN $10 ELSE duration_minutes END,
       notes = CASE WHEN $11::boolean THEN $12 ELSE notes END,
       action_items = CASE WHEN $13::boolean THEN $14::jsonb ELSE action_items END,
       updated_at = NOW()
     WHERE id = $15 AND company_id = $16 AND project_id = $17
     RETURNING *`,
    [
      body.title ?? null, body.sprint_id !== undefined, body.sprint_id ?? null,
      body.ceremony_type ?? null, body.facilitator_id !== undefined, body.facilitator_id ?? null,
      body.scheduled_at ?? null, body.participants_ids ?? null,
      body.duration_minutes !== undefined, body.duration_minutes ?? null,
      body.notes !== undefined, body.notes ?? null,
      body.action_items !== undefined, JSON.stringify(body.action_items || []),
      ceremonyId, companyId, projectId,
    ]
  );
  await logAudit(db, req, {
    companyId, projectId, actorId: user.sub, actorRole: user.account_type,
    actorEmail: user.email, action: 'CEREMONY_UPDATED', entityType: 'CEREMONY',
    entityId: ceremonyId, before, after: rows[0], severity: AuditSeverity.INFO,
  });
  return res.json({ data: rows[0] });
}

export async function updateCeremonyStatus(req: Request, res: Response) {
  const { companyId, projectId, ceremonyId } = req.params;
  const user = req.user!;
  const parsed = ceremonyStatusUpdateSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ message: 'Estado de ceremonia inválido.' });
  const beforeRes = await db.query(`SELECT * FROM scrum_ceremonies WHERE id = $1 AND company_id = $2 AND project_id = $3`, [ceremonyId, companyId, projectId]);
  if (beforeRes.rows.length === 0) return res.status(404).json({ message: 'Ceremonia no encontrada.' });
  const before = beforeRes.rows[0];

  const status = parsed.data.status;
  const { rows } = await db.query(
    `UPDATE scrum_ceremonies SET
       status = $1,
       started_at = CASE WHEN $1 = 'IN_PROGRESS' AND started_at IS NULL THEN NOW() ELSE started_at END,
       ended_at = CASE WHEN $1 = 'COMPLETED' THEN NOW() ELSE ended_at END,
       duration_minutes = CASE WHEN $1 = 'COMPLETED'
         THEN GREATEST(1, CEIL(EXTRACT(EPOCH FROM (NOW() - COALESCE(started_at, NOW()))) / 60)::int)
         ELSE duration_minutes END,
       updated_at = NOW()
     WHERE id = $2 AND company_id = $3 AND project_id = $4
     RETURNING *`,
    [status, ceremonyId, companyId, projectId]
  );
  await logAudit(db, req, {
    companyId, projectId, actorId: user.sub, actorRole: user.account_type,
    actorEmail: user.email, action: 'CEREMONY_STATUS_UPDATED', entityType: 'CEREMONY',
    entityId: ceremonyId, before, after: rows[0], severity: AuditSeverity.INFO,
  });
  if (status === 'IN_PROGRESS' && before.status !== 'IN_PROGRESS') {
    for (const participantId of rows[0].participants_ids || []) {
      await createNotification({
        companyId, projectId, userId: participantId, type: NotificationType.PULL_REQUEST_UPDATED,
        title: 'Ceremonia Scrum iniciada',
        message: rows[0].title,
        entityType: 'CEREMONY', entityId: ceremonyId,
      });
    }
    void dispatchOutboundWebhook(companyId, projectId, 'CEREMONY_STARTED', {
      ceremony_id: rows[0].id,
      title: rows[0].title,
      ceremony_type: rows[0].ceremony_type,
      scheduled_at: rows[0].scheduled_at,
    });
  }
  return res.json({ data: rows[0] });
}

export async function deleteCeremony(req: Request, res: Response) {
  const { companyId, projectId, ceremonyId } = req.params;
  const user = req.user!;
  const beforeRes = await db.query(`SELECT * FROM scrum_ceremonies WHERE id = $1 AND company_id = $2 AND project_id = $3`, [ceremonyId, companyId, projectId]);
  if (beforeRes.rows.length === 0) return res.status(404).json({ message: 'Ceremonia no encontrada.' });
  await db.query(`DELETE FROM scrum_ceremonies WHERE id = $1 AND company_id = $2 AND project_id = $3`, [ceremonyId, companyId, projectId]);
  await logAudit(db, req, {
    companyId, projectId, actorId: user.sub, actorRole: user.account_type,
    actorEmail: user.email, action: 'CEREMONY_DELETED', entityType: 'CEREMONY',
    entityId: ceremonyId, before: beforeRes.rows[0], severity: AuditSeverity.WARNING,
  });
  return res.json({ message: 'Ceremonia eliminada.' });
}
