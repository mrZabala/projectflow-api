import { Request, Response } from 'express';
import { db } from '../../config/db';
import { NotificationType } from '../../constants/enums';
import { userHasCompanyPermission } from '../../utils/permissions';

export async function getMyInbox(req: Request, res: Response) {
  const { companyId } = req.params;
  const user = req.user!;
  const userId = user.sub;

  const isCompanyAdmin = userHasCompanyPermission(
    userId,
    user.account_type,
    companyId,
    'company.edit'
  );

  const [activeRes, suggestionsRes, mentionsRes, unreadRes] = await Promise.all([
    db.query(
      `SELECT wi.id, wi.project_id, wi.backlog_order, wi.type, wi.title, wi.state, wi.priority,
              wi.story_points::float AS story_points, wi.effort::float AS effort,
              wi.is_waiting_client, wi.waiting_client_reason, wi.waiting_client_since,
              wi.total_paused_seconds::int AS total_paused_seconds,
              wi.assigned_by_system, wi.updated_at,
              p.name AS project_name,
              s.name AS sprint_name,
              (
                SELECT COUNT(*)::int
                FROM work_item_links l
                JOIN work_items blk ON blk.id = l.source_item_id
                WHERE l.target_item_id = wi.id
                  AND l.link_type = 'BLOCKS'
                  AND blk.state NOT IN ('RESOLVED', 'CLOSED')
              ) AS blocked_by_count,
              EXISTS (
                SELECT 1
                FROM work_item_links l
                JOIN work_items blk ON blk.id = l.source_item_id
                WHERE l.target_item_id = wi.id
                  AND l.link_type = 'BLOCKS'
                  AND blk.state NOT IN ('RESOLVED', 'CLOSED')
              ) AS is_blocked
       FROM work_items wi
       JOIN projects p ON p.id = wi.project_id
       LEFT JOIN sprints s ON s.id = wi.sprint_id
       WHERE wi.company_id = $1
         AND wi.assigned_to = $2
         AND wi.state IN ('NEW', 'TO_DO', 'ACTIVE')
         AND p.status = 'ACTIVE'
       ORDER BY wi.priority ASC, wi.updated_at DESC
       LIMIT 100`,
      [companyId, userId]
    ),
    isCompanyAdmin.then((hasCompanyAdminAccess) => db.query(
      `SELECT l.id, l.user_id, l.work_item_id, l.project_id, l.reason, l.status, l.created_at,
              u.full_name AS user_name,
              u.full_name AS suggested_user_name,
              p.name AS project_name,
              wi.backlog_order, wi.type AS item_type, wi.title AS item_title,
              wi.priority AS item_priority,
              wi.estimated_hours::float AS estimated_hours,
              wi.story_points::float AS story_points,
              COALESCE(wi.effort, wi.story_points, 0)::float AS item_points
       FROM auto_assign_logs l
       JOIN users u ON u.id = l.user_id
       JOIN projects p ON p.id = l.project_id
       JOIN work_items wi ON wi.id = l.work_item_id
       WHERE l.company_id = $1
         AND l.status = 'SUGGESTED'
         AND ($3::boolean = TRUE OR l.user_id = $2)
       ORDER BY l.created_at DESC
       LIMIT 10`,
      [companyId, userId, hasCompanyAdminAccess]
    )),
    db.query(
      `SELECT n.id, n.project_id, n.type, n.title, n.message, n.entity_type, n.entity_id,
              n.is_read, n.created_at, p.name AS project_name,
              wi.backlog_order, wi.title AS item_title,
              NULL::text AS actor_name
       FROM notifications n
       LEFT JOIN projects p ON p.id = n.project_id
       LEFT JOIN work_items wi ON n.entity_type = 'WORK_ITEM' AND wi.id = n.entity_id
       WHERE n.company_id = $1
         AND n.user_id = $2
         AND n.type = ANY($3::text[])
       ORDER BY n.created_at DESC
       LIMIT 15`,
      [
        companyId,
        userId,
        [
          NotificationType.MENTION,
          NotificationType.DEPENDENCY_UNBLOCKED,
          NotificationType.AUTO_ASSIGNED,
          NotificationType.AUTOPILOT_REBALANCED,
        ],
      ]
    ),
    db.query(
      `SELECT COUNT(*)::int AS unread_count
       FROM notifications
       WHERE company_id = $1 AND user_id = $2 AND is_read = FALSE`,
      [companyId, userId]
    ),
  ]);

  const myActiveItems = activeRes.rows;
  const myBlockedItems = myActiveItems.filter((i) => i.is_blocked || i.is_waiting_client);
  const blockedCount = myActiveItems.filter((i) => i.is_blocked).length;
  const waitingClientCount = myActiveItems.filter((i) => i.is_waiting_client).length;

  return res.json({
    summary: {
      active_count: myActiveItems.length,
      blocked_count: blockedCount,
      waiting_client_count: waitingClientCount,
      unread_notifications: unreadRes.rows[0]?.unread_count ?? 0,
    },
    my_active_items: myActiveItems,
    my_blocked_items: myBlockedItems,
    pending_suggestions: suggestionsRes.rows,
    recent_mentions: mentionsRes.rows,
  });
}
