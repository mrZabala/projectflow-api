import { Request, Response } from 'express';
import { z } from 'zod';
import { db } from '../../config/db';
import { buildPaginatedResponse } from '../../utils/pagination';
import { subscribeSse } from '../../utils/realtimeHub';

const listNotificationsQuerySchema = z.object({
  unread_only: z
    .enum(['true', 'false'])
    .optional()
    .transform((v) => v === 'true'),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});

export async function listNotifications(req: Request, res: Response) {
  const { companyId } = req.params;
  const userId = req.user!.sub;

  const parsed = listNotificationsQuerySchema.safeParse(req.query);
  if (!parsed.success) {
    return res.status(400).json({ message: 'Parámetros de consulta inválidos.' });
  }
  const { unread_only, page, limit } = parsed.data;
  const offset = (page - 1) * limit;

  const conditions = ['n.company_id = $1', 'n.user_id = $2'];
  const values: unknown[] = [companyId, userId];
  if (unread_only) {
    conditions.push('n.is_read = FALSE');
  }
  const where = conditions.join(' AND ');

  const [countRes, unreadRes, rowsRes] = await Promise.all([
    db.query(`SELECT COUNT(*)::int AS total FROM notifications n WHERE ${where}`, values),
    db.query(
      `SELECT COUNT(*)::int AS unread_count
       FROM notifications
       WHERE company_id = $1 AND user_id = $2 AND is_read = FALSE`,
      [companyId, userId]
    ),
    db.query(
      `SELECT n.id, n.company_id, n.project_id, n.user_id, n.type, n.title, n.message,
              n.priority,
              n.entity_type, n.entity_id, n.is_read, n.read_at, n.created_at,
              p.name AS project_name
       FROM notifications n
       LEFT JOIN projects p ON p.id = n.project_id
       WHERE ${where}
       ORDER BY n.created_at DESC
       LIMIT $3 OFFSET $4`,
      [...values, limit, offset]
    ),
  ]);

  const paginated = buildPaginatedResponse(rowsRes.rows, countRes.rows[0].total, page, limit);
  return res.json({
    ...paginated,
    unread_count: unreadRes.rows[0]?.unread_count ?? 0,
  });
}

export async function markNotificationRead(req: Request, res: Response) {
  const { companyId, notificationId } = req.params;
  const userId = req.user!.sub;

  const { rows } = await db.query(
    `UPDATE notifications
     SET is_read = TRUE, read_at = COALESCE(read_at, NOW())
     WHERE id = $1 AND company_id = $2 AND user_id = $3
     RETURNING id, is_read, read_at`,
    [notificationId, companyId, userId]
  );

  if (rows.length === 0) {
    return res.status(404).json({ message: 'Notificación no encontrada.' });
  }
  return res.json({ message: 'Notificación marcada como leída.', data: rows[0] });
}

export async function markAllNotificationsRead(req: Request, res: Response) {
  const { companyId } = req.params;
  const userId = req.user!.sub;

  const { rowCount } = await db.query(
    `UPDATE notifications
     SET is_read = TRUE, read_at = NOW()
     WHERE company_id = $1 AND user_id = $2 AND is_read = FALSE`,
    [companyId, userId]
  );

  return res.json({
    message: 'Todas las notificaciones fueron marcadas como leídas.',
    updated_count: rowCount || 0,
  });
}

export function streamNotifications(req: Request, res: Response) {
  const { companyId } = req.params;
  const userId = req.user!.sub;
  subscribeSse(companyId, userId, res);
}

export async function getNotificationChannels(req: Request, res: Response) {
  const { companyId } = req.params;
  const { rows } = await db.query(
    `SELECT company_id, slack_webhook_url, teams_webhook_url, smtp_enabled, updated_at
     FROM company_notification_channels WHERE company_id = $1`,
    [companyId]
  );
  return res.json({
    data: rows[0] || {
      company_id: companyId,
      slack_webhook_url: '',
      teams_webhook_url: '',
      smtp_enabled: false,
    },
  });
}

const channelsSchema = z.object({
  slack_webhook_url: z.string().url().or(z.literal('')).optional().nullable(),
  teams_webhook_url: z.string().url().or(z.literal('')).optional().nullable(),
  smtp_enabled: z.boolean().optional(),
});

export async function upsertNotificationChannels(req: Request, res: Response) {
  const { companyId } = req.params;
  const parsed = channelsSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ message: 'URLs de webhook inválidas.' });
  }
  const { slack_webhook_url, teams_webhook_url, smtp_enabled } = parsed.data;
  const { rows } = await db.query(
    `INSERT INTO company_notification_channels (company_id, slack_webhook_url, teams_webhook_url, smtp_enabled, updated_at)
     VALUES ($1, $2, $3, $4, NOW())
     ON CONFLICT (company_id) DO UPDATE SET
       slack_webhook_url = EXCLUDED.slack_webhook_url,
       teams_webhook_url = EXCLUDED.teams_webhook_url,
       smtp_enabled = EXCLUDED.smtp_enabled,
       updated_at = NOW()
     RETURNING company_id, slack_webhook_url, teams_webhook_url, smtp_enabled, updated_at`,
    [companyId, slack_webhook_url || null, teams_webhook_url || null, Boolean(smtp_enabled)]
  );
  return res.json({ message: 'Canales de notificación guardados.', data: rows[0] });
}
