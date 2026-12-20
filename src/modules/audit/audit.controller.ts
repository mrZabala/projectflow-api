import { Request, Response } from 'express';
import { z } from 'zod';
import * as XLSX from 'xlsx';
import { db } from '../../config/db';
import { AccountType, AuditSeverity } from '../../constants/enums';
import { buildPaginatedResponse } from '../../utils/pagination';
import { userHasCompanyPermission } from '../../utils/permissions';
import { evaluateProjectPermission } from '../../middlewares/permission.middleware';

const listAuditQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(15),
  company_id: z.string().uuid().optional(),
  project_id: z.string().uuid().optional(),
  actor_id: z.string().uuid().optional(),
  action: z.string().trim().optional(),
  entity_type: z.string().trim().optional(),
  severity: z.nativeEnum(AuditSeverity).optional(),
  from: z.string().trim().optional(),
  to: z.string().trim().optional(),
  search: z.string().trim().optional().default(''),
});

async function canReadCompanyAudit(req: Request, companyId: string, projectId?: string): Promise<boolean> {
  const user = req.user!;
  if (user.account_type === AccountType.SUPER_ADMIN || user.account_type === AccountType.OWNER) {
    return true;
  }
  const hasCompanyPerm = await userHasCompanyPermission(
    user.sub,
    user.account_type,
    companyId,
    'company.edit'
  );
  if (hasCompanyPerm) return true;

  if (!projectId) {
    // Non-owners without company.edit must scope audit queries to a specific project they administer
    return false;
  }

  const hasProjPerm = await evaluateProjectPermission(
    user.sub,
    user.account_type,
    user.access_level,
    companyId,
    projectId,
    'project.manage_permissions'
  );
  if (hasProjPerm) return true;

  const adminRes = await db.query(
    `SELECT 1
     FROM (
       SELECT ura.user_id, ura.resource_id AS project_id, ura.role_id
       FROM user_role_assignments ura
       WHERE ura.user_id = $1 AND ura.resource_type = 'PROJECT' AND ura.resource_id = $2
       UNION
       SELECT tmra.user_id, t.project_id, tmra.role_id
       FROM team_member_role_assignments tmra
       JOIN teams t ON t.id = tmra.team_id
       WHERE tmra.user_id = $1 AND t.project_id = $2
       UNION
       SELECT tm.user_id, t.project_id, t.role_id
       FROM team_members tm
       JOIN teams t ON t.id = tm.team_id
       WHERE tm.user_id = $1 AND t.project_id = $2 AND t.role_id IS NOT NULL
     ) assigned_roles
     JOIN roles r ON r.id = assigned_roles.role_id
     JOIN projects p ON p.id = assigned_roles.project_id
     WHERE p.company_id = $3
       AND LOWER(r.name) IN ('project admin', 'project administrators')
     LIMIT 1`,
    [user.sub, projectId, companyId]
  );
  return adminRes.rows.length > 0;
}

function buildWhere(scopeCompanyId: string | null, q: z.infer<typeof listAuditQuerySchema>) {
  const conditions: string[] = [];
  const values: unknown[] = [];
  let idx = 1;

  if (scopeCompanyId !== null) {
    conditions.push(`a.company_id = $${idx++}`);
    values.push(scopeCompanyId);
  } else if (q.company_id) {
    conditions.push(`a.company_id = $${idx++}`);
    values.push(q.company_id);
  }

  if (q.project_id) {
    conditions.push(`a.project_id = $${idx++}`);
    values.push(q.project_id);
  }
  if (q.actor_id) {
    conditions.push(`a.actor_id = $${idx++}`);
    values.push(q.actor_id);
  }
  if (q.action) {
    conditions.push(`a.action = $${idx++}`);
    values.push(q.action);
  }
  if (q.entity_type) {
    conditions.push(`a.entity_type = $${idx++}`);
    values.push(q.entity_type);
  }
  if (q.severity) {
    conditions.push(`a.severity = $${idx++}`);
    values.push(q.severity);
  }
  if (q.from && /^\d{4}-\d{2}-\d{2}$/.test(q.from)) {
    conditions.push(`a.created_at >= $${idx++}::date`);
    values.push(q.from);
  }
  if (q.to && /^\d{4}-\d{2}-\d{2}$/.test(q.to)) {
    conditions.push(`a.created_at < ($${idx++}::date + INTERVAL '1 day')`);
    values.push(q.to);
  }
  if (q.search) {
    conditions.push(
      `(a.action ILIKE $${idx} OR a.entity_type ILIKE $${idx} OR COALESCE(a.actor_email, '') ILIKE $${idx} OR COALESCE(u.full_name, '') ILIKE $${idx} OR COALESCE(a.metadata->>'entity_label', '') ILIKE $${idx} OR COALESCE(a.metadata->>'ip', '') ILIKE $${idx})`
    );
    values.push(`%${q.search}%`);
    idx++;
  }

  return {
    where: conditions.length > 0 ? conditions.join(' AND ') : 'TRUE',
    values,
    nextIdx: idx,
  };
}

async function queryAuditLogs(scopeCompanyId: string | null, req: Request, res: Response) {
  const parsed = listAuditQuerySchema.safeParse(req.query);
  if (!parsed.success) {
    return res.status(400).json({ message: 'Parámetros de auditoría inválidos.' });
  }
  const q = parsed.data;
  const offset = (q.page - 1) * q.limit;

  const { where, values, nextIdx } = buildWhere(scopeCompanyId, q);

  const [countRes, rowsRes, summaryRes] = await Promise.all([
    db.query(
      `SELECT COUNT(*)::int AS total
       FROM audit_logs a
       LEFT JOIN users u ON u.id = a.actor_id
       WHERE ${where}`,
      values
    ),
    db.query(
      `SELECT a.id, a.company_id, a.project_id, a.actor_id, a.actor_role, a.actor_email,
              a.action, a.entity_type, a.entity_id, a.changes_json, a.metadata, a.severity, a.created_at,
              u.full_name AS actor_name,
              c.name AS company_name,
              p.name AS project_name
       FROM audit_logs a
       LEFT JOIN users u ON u.id = a.actor_id
       LEFT JOIN companies c ON c.id = a.company_id
       LEFT JOIN projects p ON p.id = a.project_id
       WHERE ${where}
       ORDER BY a.created_at DESC
       LIMIT $${nextIdx} OFFSET $${nextIdx + 1}`,
      [...values, q.limit, offset]
    ),
    db.query(
      `SELECT COUNT(*)::int AS total_logs,
              COUNT(*) FILTER (WHERE a.severity = 'CRITICAL')::int AS critical_count,
              COUNT(*) FILTER (WHERE a.severity = 'WARNING')::int AS warning_count,
              COUNT(*) FILTER (WHERE a.created_at >= CURRENT_DATE)::int AS today_count
       FROM audit_logs a
       LEFT JOIN users u ON u.id = a.actor_id
       WHERE ${where}`,
      values
    ),
  ]);

  const paginated = buildPaginatedResponse(rowsRes.rows, countRes.rows[0].total, q.page, q.limit);
  return res.json({
    ...paginated,
    summary: summaryRes.rows[0] || {
      total_logs: 0,
      critical_count: 0,
      warning_count: 0,
      today_count: 0,
    },
  });
}

async function exportAuditLogs(scopeCompanyId: string | null, req: Request, res: Response) {
  const format = req.query.format === 'xlsx' ? 'xlsx' : 'csv';
  const parsed = listAuditQuerySchema.safeParse({ ...req.query, page: 1, limit: 100 });
  if (!parsed.success) {
    return res.status(400).json({ message: 'Parámetros de exportación inválidos.' });
  }
  const { where, values } = buildWhere(scopeCompanyId, parsed.data);

  const { rows } = await db.query(
    `SELECT a.created_at, a.severity, a.action, a.entity_type,
            COALESCE(a.metadata->>'entity_label', a.entity_id::text, '') AS entity_label,
            COALESCE(u.full_name, CASE WHEN a.actor_role = 'SYSTEM' THEN 'Sistema' ELSE 'Desconocido' END) AS actor_name,
            a.actor_email, a.actor_role,
            COALESCE(a.metadata->>'ip', '') AS ip,
            COALESCE(c.name, 'Global') AS company_name,
            COALESCE(p.name, '') AS project_name,
            COALESCE(a.changes_json::text, '') AS changes
     FROM audit_logs a
     LEFT JOIN users u ON u.id = a.actor_id
     LEFT JOIN companies c ON c.id = a.company_id
     LEFT JOIN projects p ON p.id = a.project_id
     WHERE ${where}
     ORDER BY a.created_at DESC
     LIMIT 5000`,
    values
  );

  const sheetData = rows.map((r) => ({
    Fecha: new Date(r.created_at).toISOString(),
    Severidad: r.severity,
    Accion: r.action,
    Entidad: r.entity_type,
    Detalle: r.entity_label,
    Actor: r.actor_name,
    Correo: r.actor_email || '',
    Rol: r.actor_role,
    IP: r.ip,
    Empresa: r.company_name,
    Proyecto: r.project_name,
    Cambios: r.changes,
  }));

  const wb = XLSX.utils.book_new();
  const ws = XLSX.utils.json_to_sheet(sheetData);
  XLSX.utils.book_append_sheet(wb, ws, 'AuditLogs');

  if (format === 'xlsx') {
    const buf = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
    res.setHeader(
      'Content-Type',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
    );
    res.setHeader('Content-Disposition', 'attachment; filename="audit-logs.xlsx"');
    return res.send(buf);
  }

  const csv = XLSX.utils.sheet_to_csv(ws);
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', 'attachment; filename="audit-logs.csv"');
  return res.send(csv);
}

export async function listBackofficeAuditLogs(req: Request, res: Response) {
  return queryAuditLogs(null, req, res);
}

export async function exportBackofficeAuditLogs(req: Request, res: Response) {
  return exportAuditLogs(null, req, res);
}

export async function listCompanyAuditLogs(req: Request, res: Response) {
  const { companyId } = req.params;
  const projectId = typeof req.query.project_id === 'string' ? req.query.project_id : undefined;
  if (!(await canReadCompanyAudit(req, companyId, projectId))) {
    return res.status(403).json({
      message: 'Acceso denegado: no tienes permisos para consultar el registro de auditoría.',
    });
  }
  return queryAuditLogs(companyId, req, res);
}

export async function exportCompanyAuditLogs(req: Request, res: Response) {
  const { companyId } = req.params;
  const projectId = typeof req.query.project_id === 'string' ? req.query.project_id : undefined;
  if (!(await canReadCompanyAudit(req, companyId, projectId))) {
    return res.status(403).json({
      message: 'Acceso denegado: no tienes permisos para exportar el registro de auditoría.',
    });
  }
  return exportAuditLogs(companyId, req, res);
}
