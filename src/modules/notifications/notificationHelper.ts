import { Pool, PoolClient } from 'pg';
import { NotificationType } from '../../constants/enums';
import { emitToUser } from '../../utils/realtimeHub';
import { dispatchExternalNotification } from '../../utils/notificationLogger';

export type Queryable = Pick<Pool, 'query'> | Pick<PoolClient, 'query'>;

export interface CreateNotificationPayload {
  companyId: string;
  projectId?: string | null;
  userId: string;
  type: NotificationType;
  title: string;
  message: string;
  entityType?: string | null;
  entityId?: string | null;
  priority?: 'NORMAL' | 'HIGH';
}

export async function createNotification(
  dbOrClient: Queryable,
  payload: CreateNotificationPayload
): Promise<void> {
  try {
    const { rows } = await dbOrClient.query(
      `INSERT INTO notifications (
         company_id, project_id, user_id, type, title, message, entity_type, entity_id, priority
       )
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
       RETURNING id, company_id, project_id, user_id, type, title, message, priority, entity_type, entity_id, is_read, created_at`,
      [
        payload.companyId,
        payload.projectId || null,
        payload.userId,
        payload.type,
        payload.title.slice(0, 200),
        payload.message,
        payload.entityType || null,
        payload.entityId || null,
        payload.priority || 'NORMAL',
      ]
    );
    if (rows[0]) {
      emitToUser(payload.companyId, payload.userId, 'notification', rows[0]);
      void dispatchExternalNotification(payload.companyId, payload.title, payload.message);
    }
  } catch (err) {
    console.error('[notifications] Failed to create notification:', err);
  }
}
