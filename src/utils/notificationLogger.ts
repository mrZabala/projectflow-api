import { db } from '../config/db';
import { emitToUser } from './realtimeHub';

export interface NotificationPayload {
  companyId: string;
  projectId?: string | null;
  userId: string;
  type: string;
  title: string;
  message: string;
  entityType?: string | null;
  entityId?: string | null;
  actorId?: string | null;
}

export async function dispatchExternalNotification(
  companyId: string,
  title: string,
  message: string
): Promise<void> {
  try {
    const { rows } = await db.query(
      `SELECT slack_webhook_url, teams_webhook_url FROM company_notification_channels WHERE company_id = $1`,
      [companyId]
    );
    const ch = rows[0];
    if (!ch) return;

    const tasks: Promise<unknown>[] = [];
    if (ch.slack_webhook_url) {
      tasks.push(
        fetch(ch.slack_webhook_url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ text: `*${title}*\n${message}` }),
          signal: AbortSignal.timeout(4000),
        }).catch(() => undefined)
      );
    }
    if (ch.teams_webhook_url) {
      tasks.push(
        fetch(ch.teams_webhook_url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ title, text: message }),
          signal: AbortSignal.timeout(4000),
        }).catch(() => undefined)
      );
    }
    if (tasks.length > 0) await Promise.allSettled(tasks);
  } catch {
    // non-fatal
  }
}

export async function createNotification(payload: NotificationPayload): Promise<void> {
  try {
    const { rows } = await db.query(
      `INSERT INTO notifications
       (company_id, project_id, user_id, type, title, message, entity_type, entity_id, actor_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
       RETURNING id, company_id, project_id, user_id, type, title, message, entity_type, entity_id, is_read, created_at`,
      [
        payload.companyId,
        payload.projectId || null,
        payload.userId,
        payload.type,
        payload.title.slice(0, 200),
        payload.message,
        payload.entityType || null,
        payload.entityId || null,
        payload.actorId || null,
      ]
    );
    if (rows[0]) {
      emitToUser(payload.companyId, payload.userId, 'notification', rows[0]);
      void dispatchExternalNotification(payload.companyId, payload.title, payload.message);
    }
  } catch (err) {
    console.error('[notificationLogger] Failed to create notification:', err);
  }
}
