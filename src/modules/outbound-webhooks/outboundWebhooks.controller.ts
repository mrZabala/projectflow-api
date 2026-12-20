import { Request, Response } from 'express';
import { AccountType, AuditSeverity } from '../../constants/enums';
import { db } from '../../config/db';
import { evaluateProjectPermission } from '../../middlewares/permission.middleware';
import { logAudit } from '../../utils/auditLogger';
import {
  createOutboundWebhookSchema,
  updateOutboundWebhookSchema,
} from './outboundWebhooks.schemas';
import {
  decryptOutboundUrl,
  encryptOutboundUrl,
  sendWebhookTest,
  validateOutboundUrl,
} from './outboundWebhooks.service';

async function canManageWebhook(req: Request, projectId: string | null) {
  const user = req.user!;
  if (!projectId) return user.account_type === AccountType.OWNER;
  return evaluateProjectPermission(
    user.sub,
    user.account_type,
    user.access_level,
    req.params.companyId,
    projectId,
    'project.edit'
  );
}

function webhookView(row: Record<string, unknown>) {
  const url = decryptOutboundUrl(String(row.target_url || ''));
  let targetHost: string | null = null;
  if (url) {
    try {
      targetHost = new URL(url).hostname;
    } catch {
      targetHost = null;
    }
  }
  const { target_url: _targetUrl, ...safeRow } = row;
  return { ...safeRow, target_host: targetHost, has_target_url: Boolean(url) };
}

async function getWebhook(req: Request, includeUrl = false) {
  const { rows } = await db.query(
    `SELECT id, company_id, project_id, name, provider, target_url,
            events, is_enabled, created_by, created_at
     FROM outbound_webhooks
     WHERE id = $1 AND company_id = $2`,
    [req.params.webhookId, req.params.companyId]
  );
  if (!rows[0]) return null;
  if (includeUrl) return rows[0];
  return webhookView(rows[0]);
}

export async function listOutboundWebhooks(req: Request, res: Response) {
  const { companyId } = req.params;
  const projectId = typeof req.query.project_id === 'string' ? req.query.project_id : null;
  const user = req.user!;
  if (projectId) {
    const permitted = await evaluateProjectPermission(
      user.sub,
      user.account_type,
      user.access_level,
      companyId,
      projectId,
      'project.view'
    );
    if (!permitted) return res.status(403).json({ message: 'No tienes acceso a este proyecto.' });
  }
  const { rows } = await db.query(
    `SELECT id, company_id, project_id, name, provider, target_url,
            events, is_enabled, created_by, created_at
     FROM outbound_webhooks
     WHERE company_id = $1
       AND ($2::uuid IS NULL OR project_id = $2 OR project_id IS NULL)
     ORDER BY project_id NULLS FIRST, created_at DESC`,
    [companyId, projectId]
  );
  const visible = [];
  for (const row of rows) {
    if (row.project_id === null) {
      if (user.account_type === AccountType.OWNER) visible.push(webhookView(row));
      continue;
    }
    if (
      user.account_type === AccountType.OWNER ||
      (await evaluateProjectPermission(
        user.sub,
        user.account_type,
        user.access_level,
        companyId,
        row.project_id,
        'project.view'
      ))
    ) {
      visible.push(webhookView(row));
    }
  }
  return res.json({ data: visible });
}

export async function createOutboundWebhook(req: Request, res: Response) {
  const parsed = createOutboundWebhookSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({
      message: 'Datos del webhook inválidos.',
      errors: parsed.error.flatten().fieldErrors,
    });
  }
  const { companyId } = req.params;
  const body = parsed.data;
  const projectId = body.project_id || null;
  if (!(await canManageWebhook(req, projectId))) {
    return res.status(403).json({ message: 'No tienes permiso para crear este webhook.' });
  }
  if (projectId) {
    const project = await db.query(
      `SELECT 1 FROM projects WHERE id = $1 AND company_id = $2`,
      [projectId, companyId]
    );
    if (!project.rows.length) return res.status(404).json({ message: 'Proyecto no encontrado.' });
  }
  let validatedUrl: URL;
  try {
    validatedUrl = await validateOutboundUrl(body.target_url);
  } catch (error) {
    return res.status(400).json({ message: (error as Error).message });
  }
  const { rows } = await db.query(
    `INSERT INTO outbound_webhooks
       (company_id, project_id, name, provider, target_url, events, is_enabled, created_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
     RETURNING id, company_id, project_id, name, provider, target_url,
               events, is_enabled, created_by, created_at`,
    [
      companyId,
      projectId,
      body.name,
      body.provider,
      encryptOutboundUrl(validatedUrl.toString()),
      body.events,
      body.is_enabled,
      req.user!.sub,
    ]
  );
  await logAudit(db, req, {
    companyId,
    projectId,
    action: 'OUTBOUND_WEBHOOK_CREATED',
    entityType: 'OUTBOUND_WEBHOOK',
    entityId: rows[0].id,
    after: {
      name: body.name,
      provider: body.provider,
      target_host: validatedUrl.hostname,
      events: body.events,
      is_enabled: body.is_enabled,
    },
    severity: AuditSeverity.INFO,
  });
  return res.status(201).json({ message: 'Webhook creado.', data: webhookView(rows[0]) });
}

export async function updateOutboundWebhook(req: Request, res: Response) {
  const parsed = updateOutboundWebhookSchema.safeParse(req.body);
  if (!parsed.success || Object.keys(parsed.success ? parsed.data : {}).length === 0) {
    return res.status(400).json({
      message: 'Indica al menos un campo válido para actualizar.',
      errors: parsed.success ? undefined : parsed.error.flatten().fieldErrors,
    });
  }
  const current = await getWebhook(req, true);
  if (!current) return res.status(404).json({ message: 'Webhook no encontrado.' });
  if (!(await canManageWebhook(req, current.project_id))) {
    return res.status(403).json({ message: 'No tienes permiso para editar este webhook.' });
  }
  let encryptedUrl: string | null = null;
  let targetHost: string | null = null;
  if (parsed.data.target_url) {
    try {
      const validatedUrl = await validateOutboundUrl(parsed.data.target_url);
      encryptedUrl = encryptOutboundUrl(validatedUrl.toString());
      targetHost = validatedUrl.hostname;
    } catch (error) {
      return res.status(400).json({ message: (error as Error).message });
    }
  }
  const before = webhookView(current);
  const { rows } = await db.query(
    `UPDATE outbound_webhooks
     SET name = COALESCE($1, name),
         provider = COALESCE($2, provider),
         target_url = COALESCE($3, target_url),
         events = COALESCE($4, events),
         is_enabled = COALESCE($5, is_enabled)
     WHERE id = $6 AND company_id = $7
     RETURNING id, company_id, project_id, name, provider, target_url,
               events, is_enabled, created_by, created_at`,
    [
      parsed.data.name ?? null,
      parsed.data.provider ?? null,
      encryptedUrl,
      parsed.data.events ?? null,
      parsed.data.is_enabled ?? null,
      req.params.webhookId,
      req.params.companyId,
    ]
  );
  await logAudit(db, req, {
    companyId: req.params.companyId,
    projectId: current.project_id,
    action: 'OUTBOUND_WEBHOOK_UPDATED',
    entityType: 'OUTBOUND_WEBHOOK',
    entityId: String(current.id),
    before,
    after: { ...webhookView(rows[0]), ...(targetHost ? { target_host: targetHost } : {}) },
    severity: AuditSeverity.INFO,
  });
  return res.json({ message: 'Webhook actualizado.', data: webhookView(rows[0]) });
}

export async function deleteOutboundWebhook(req: Request, res: Response) {
  const current = await getWebhook(req, true);
  if (!current) return res.status(404).json({ message: 'Webhook no encontrado.' });
  if (!(await canManageWebhook(req, current.project_id))) {
    return res.status(403).json({ message: 'No tienes permiso para eliminar este webhook.' });
  }
  await db.query(
    `DELETE FROM outbound_webhooks WHERE id = $1 AND company_id = $2`,
    [current.id, req.params.companyId]
  );
  await logAudit(db, req, {
    companyId: req.params.companyId,
    projectId: current.project_id,
    action: 'OUTBOUND_WEBHOOK_DELETED',
    entityType: 'OUTBOUND_WEBHOOK',
    entityId: String(current.id),
    before: webhookView(current),
    severity: AuditSeverity.WARNING,
  });
  return res.json({ message: 'Webhook eliminado.' });
}

export async function testOutboundWebhook(req: Request, res: Response) {
  const current = await getWebhook(req, true);
  if (!current) return res.status(404).json({ message: 'Webhook no encontrado.' });
  if (!(await canManageWebhook(req, current.project_id))) {
    return res.status(403).json({ message: 'No tienes permiso para probar este webhook.' });
  }
  try {
    await sendWebhookTest(current);
    return res.json({ message: 'La prueba se envió correctamente.' });
  } catch (error) {
    console.error(`[outboundWebhook] Test failed for webhook ${current.id}:`, error);
    return res.status(502).json({ message: 'No se pudo entregar el mensaje de prueba.' });
  }
}
