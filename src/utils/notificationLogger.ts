import { db } from '../config/db';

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

export async function createNotification(payload: NotificationPayload): Promise<void> {
  try {
    await db.query(
      `INSERT INTO notifications
       (company_id, project_id, user_id, type, title, message, entity_type, entity_id, actor_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
      [
        payload.companyId,
        payload.projectId || null,
        payload.userId,
        payload.type,
        payload.title,
        payload.message,
        payload.entityType || null,
        payload.entityId || null,
        payload.actorId || null,
      ]
    );
  } catch (err) {
    console.error('[notificationLogger] Failed to create notification:', err);
  }
}
