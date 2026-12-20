import { Request, Response } from 'express';
import { randomUUID } from 'crypto';
import { PoolClient } from 'pg';
import { db } from '../../config/db';
import { AccountType, AuditSeverity, NotificationType } from '../../constants/enums';
import { buildPaginatedResponse } from '../../utils/pagination';
import { logAudit } from '../../utils/auditLogger';
import { createNotification } from '../notifications/notificationHelper';
import {
  canReviewCompanyApprovals,
  notifySupervisors,
} from '../supervisor-inbox/supervisor-inbox.service';
import {
  deletePrivateObject,
  downloadPrivateObject,
  uploadPrivateObject,
} from '../../utils/supabaseStorage';
import {
  createEmployeeRequestSchema,
  listEmployeeRequestsSchema,
  reviewEmployeeRequestSchema,
} from './requests.schemas';

const evidenceBucket = () => process.env.SUPABASE_EMPLOYEE_EVIDENCE_BUCKET || 'employee-evidence';
const evidenceTypes: Record<string, string> = {
  'application/pdf': 'pdf',
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/webp': 'webp',
  'text/plain': 'txt',
};

async function getRequestAccess(
  userId: string,
  accountType: AccountType,
  companyId: string,
  requestId: string
) {
  const { rows } = await db.query(
    `SELECT id, company_id, user_id, request_type, subject, description, incident_date,
            evidence_url, status, reviewed_by, resolution_note, reviewed_at, created_at, updated_at
     FROM employee_requests WHERE id = $1 AND company_id = $2`,
    [requestId, companyId]
  );
  const request = rows[0];
  if (!request) return { request: null, allowed: false };
  const allowed =
    request.user_id === userId ||
    (await canReviewCompanyApprovals(userId, accountType, companyId));
  return { request, allowed };
}

export async function listEmployeeRequests(req: Request, res: Response) {
  const { companyId } = req.params;
  const user = req.user!;
  const parsed = listEmployeeRequestsSchema.safeParse(req.query);
  if (!parsed.success) return res.status(400).json({ message: 'Filtros de solicitudes inválidos.' });
  const isSupervisor = await canReviewCompanyApprovals(user.sub, user.account_type, companyId);
  const { status, type, page, limit } = parsed.data;
  const conditions = ['r.company_id = $1'];
  const values: unknown[] = [companyId];
  let index = 2;
  if (!isSupervisor) {
    conditions.push(`r.user_id = $${index++}`);
    values.push(user.sub);
  }
  if (status) {
    conditions.push(`r.status = $${index++}`);
    values.push(status);
  }
  if (type) {
    conditions.push(`r.request_type = $${index++}`);
    values.push(type);
  }
  const where = conditions.join(' AND ');
  const count = await db.query(
    `SELECT COUNT(*)::int AS total FROM employee_requests r WHERE ${where}`,
    values
  );
  const { rows } = await db.query(
    `SELECT r.id, r.user_id, u.full_name AS user_name, u.email AS user_email,
            r.request_type, r.subject, r.description, r.incident_date,
            (r.evidence_url IS NOT NULL) AS has_evidence, r.status, r.reviewed_by,
            r.resolution_note, r.reviewed_at, r.created_at, r.updated_at
     FROM employee_requests r
     JOIN users u ON u.id = r.user_id
     WHERE ${where}
     ORDER BY CASE r.status WHEN 'PENDING' THEN 0 WHEN 'IN_REVIEW' THEN 1 ELSE 2 END,
              r.created_at DESC
     LIMIT $${index} OFFSET $${index + 1}`,
    [...values, limit, (page - 1) * limit]
  );
  return res.json(buildPaginatedResponse(rows, count.rows[0].total, page, limit));
}

export async function createEmployeeRequest(req: Request, res: Response) {
  const { companyId } = req.params;
  const user = req.user!;
  const normalizedBody = {
    ...req.body,
    incident_date: req.body.incident_date || null,
  };
  const parsed = createEmployeeRequestSchema.safeParse(normalizedBody);
  if (!parsed.success) {
    return res.status(400).json({
      message: 'Datos de la solicitud inválidos.',
      errors: parsed.error.flatten().fieldErrors,
    });
  }
  const file = req.file;
  if (file && file.size === 0) {
    return res.status(400).json({ message: 'La evidencia adjunta no puede estar vacía.' });
  }
  const extension = file ? evidenceTypes[file.mimetype] : undefined;
  if (file && !extension) {
    return res.status(400).json({ message: 'La evidencia debe ser PDF, PNG, JPG, WEBP o TXT.' });
  }

  const requestId = randomUUID();
  const objectPath = file
    ? `${companyId}/requests/${requestId}/evidence.${extension}`
    : null;
  if (file && objectPath) {
    await uploadPrivateObject(evidenceBucket(), objectPath, file.buffer, file.mimetype);
  }

  let saved: Record<string, unknown>;
  try {
    const { rows } = await db.query(
      `INSERT INTO employee_requests (
         id, company_id, user_id, request_type, subject, description, incident_date, evidence_url
       )
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
       RETURNING id, user_id, request_type, subject, description, incident_date,
                 (evidence_url IS NOT NULL) AS has_evidence, status, created_at`,
      [
        requestId,
        companyId,
        user.sub,
        parsed.data.request_type,
        parsed.data.subject,
        parsed.data.description,
        parsed.data.incident_date || null,
        objectPath,
      ]
    );
    saved = rows[0];
  } catch (error) {
    if (objectPath) {
      try {
        await deletePrivateObject(evidenceBucket(), objectPath);
      } catch (cleanupError) {
        console.error('[requests] Evidence cleanup failed after request insert failure:', cleanupError);
      }
    }
    throw error;
  }

  await notifySupervisors(companyId, null, {
    actorId: user.sub,
    type: NotificationType.EMPLOYEE_REQUEST_CREATED,
    title: 'Nueva solicitud de empleado',
    message: `${parsed.data.subject} requiere revisión.`,
    entityType: 'EMPLOYEE_REQUEST',
    entityId: requestId,
  });
  await logAudit(db, req, {
    companyId,
    action: 'EMPLOYEE_REQUEST_CREATED',
    entityType: 'EMPLOYEE_REQUEST',
    entityId: requestId,
    after: { request_type: parsed.data.request_type, status: 'PENDING' },
    severity: AuditSeverity.INFO,
  });
  return res.status(201).json({ message: 'Solicitud enviada correctamente.', data: saved });
}

export async function downloadRequestEvidence(req: Request, res: Response) {
  const { companyId, requestId } = req.params;
  const user = req.user!;
  const { request, allowed } = await getRequestAccess(user.sub, user.account_type, companyId, requestId);
  if (!request) return res.status(404).json({ message: 'Solicitud no encontrada.' });
  if (!allowed) return res.status(403).json({ message: 'No tienes permiso para consultar esta evidencia.' });
  if (!request.evidence_url) return res.status(404).json({ message: 'La solicitud no tiene evidencia adjunta.' });
  const bucket = evidenceBucket();
  const { file, contentType } = await downloadPrivateObject(bucket, request.evidence_url);
  res.setHeader('Content-Type', contentType);
  res.setHeader('Content-Length', file.byteLength);
  res.setHeader('Content-Disposition', 'attachment; filename="evidencia"');
  return res.send(file);
}

export async function reviewEmployeeRequest(req: Request, res: Response) {
  const { companyId, requestId } = req.params;
  const user = req.user!;
  if (!(await canReviewCompanyApprovals(user.sub, user.account_type, companyId))) {
    return res.status(403).json({ message: 'No tienes permiso para revisar solicitudes de esta empresa.' });
  }
  const parsed = reviewEmployeeRequestSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ message: 'Estado o respuesta inválidos.' });

  const client: PoolClient = await db.connect();
  let updated: Record<string, unknown>;
  let employeeId: string;
  let before: Record<string, unknown>;
  try {
    await client.query('BEGIN');
    const current = await client.query(
      `SELECT id, user_id, status, resolution_note
       FROM employee_requests WHERE id = $1 AND company_id = $2 FOR UPDATE`,
      [requestId, companyId]
    );
    if (!current.rows.length) {
      await client.query('ROLLBACK');
      return res.status(404).json({ message: 'Solicitud no encontrada.' });
    }
    if (current.rows[0].status === 'APPROVED' || current.rows[0].status === 'REJECTED') {
      await client.query('ROLLBACK');
      return res.status(409).json({ message: 'La solicitud ya fue resuelta y no puede volver a revisarse.' });
    }
    before = current.rows[0];
    employeeId = current.rows[0].user_id;
    const result = await client.query(
      `UPDATE employee_requests
       SET status = $1, resolution_note = $2, reviewed_by = $3,
           reviewed_at = CASE WHEN $1 IN ('APPROVED', 'REJECTED') THEN NOW() ELSE NULL END,
           updated_at = NOW()
       WHERE id = $4 AND company_id = $5
       RETURNING id, user_id, status, resolution_note, reviewed_at, updated_at`,
      [
        parsed.data.status,
        parsed.data.resolution_note || null,
        user.sub,
        requestId,
        companyId,
      ]
    );
    updated = result.rows[0];
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
  await logAudit(db, req, {
    companyId,
    action: 'EMPLOYEE_REQUEST_REVIEWED',
    entityType: 'EMPLOYEE_REQUEST',
    entityId: requestId,
    before,
    after: { status: parsed.data.status, resolution_note: parsed.data.resolution_note },
    severity: AuditSeverity.INFO,
  });
  await createNotification(db, {
    companyId,
    userId: employeeId!,
    type: NotificationType.EMPLOYEE_REQUEST_REVIEWED,
    title: 'Actualización de tu solicitud',
    message: `Tu solicitud ahora está ${parsed.data.status}.`,
    entityType: 'EMPLOYEE_REQUEST',
    entityId: requestId,
  });
  return res.json({ message: 'Revisión guardada.', data: updated! });
}
