import { Pool, PoolClient } from 'pg';
import { NotificationType } from '../../constants/enums';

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

/**
 * Inserts an in-app notification for a user. Never throws so calling flows stay resilient.
 */
export async function createNotification(
  dbOrClient: Queryable,
  payload: CreateNotificationPayload
): Promise<void> {
  try {
    await dbOrClient.query(
      `INSERT INTO notifications (
         company_id, project_id, user_id, type, title, message, entity_type, entity_id, priority
       )
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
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
  } catch (err) {
    console.error('[notifications] Failed to create notification:', err);
  }
}
