import { db } from '../../config/db';
import { NotificationType } from '../../constants/enums';
import { createNotification } from '../notifications/notificationHelper';

export interface SupervisorNotificationPayload {
  actorId?: string;
  type: NotificationType;
  title: string;
  message: string;
  entityType: string;
  entityId: string;
}

export async function getSupervisorIds(companyId: string, projectId?: string | null) {
  const { rows } = await db.query(
    projectId
      ? `WITH user_roles AS (
           SELECT ura.user_id, r.id AS role_id, LOWER(r.name) AS role_name
           FROM user_role_assignments ura
           JOIN roles r ON r.id = ura.role_id
           WHERE ura.resource_type = 'PROJECT' AND ura.resource_id = $2

           UNION

           SELECT tm.user_id, r.id AS role_id, LOWER(r.name) AS role_name
           FROM team_members tm
           JOIN teams t ON t.id = tm.team_id
           JOIN roles r ON r.id = t.role_id
           WHERE t.project_id = $2

           UNION

           SELECT tmra.user_id, r.id AS role_id, LOWER(r.name) AS role_name
           FROM team_member_role_assignments tmra
           JOIN team_members tm ON tm.team_id = tmra.team_id AND tm.user_id = tmra.user_id
           JOIN teams t ON t.id = tm.team_id
           JOIN roles r ON r.id = tmra.role_id
           WHERE t.project_id = $2
         ),
         permission_effects AS (
           SELECT ur.user_id, rp.effect
           FROM user_roles ur
           JOIN role_permissions rp ON rp.role_id = ur.role_id
           JOIN permissions p ON p.id = rp.permission_id
           WHERE p.code IN ('supervisor.approve_requests', 'approvals.manage')
         )
         SELECT DISTINCT u.id
         FROM users u
         JOIN companies c ON c.id = $1
         WHERE u.status = 'ACTIVE'
           AND (
             u.id = c.owner_id
             OR (
               u.company_id = $1
               AND
               EXISTS (
                 SELECT 1 FROM permission_effects pe
                 WHERE pe.user_id = u.id AND pe.effect = 'ALLOW'
               )
               AND NOT EXISTS (
                 SELECT 1 FROM permission_effects pe
                 WHERE pe.user_id = u.id AND pe.effect = 'DENY'
               )
             )
           )`
      : `WITH permission_effects AS (
           SELECT ura.user_id, rp.effect
           FROM user_role_assignments ura
           JOIN role_permissions rp ON rp.role_id = ura.role_id
           JOIN permissions p ON p.id = rp.permission_id
           WHERE ura.resource_type = 'COMPANY'
             AND ura.resource_id = $1
             AND p.code IN ('supervisor.approve_requests', 'approvals.manage')
         )
         SELECT DISTINCT u.id
         FROM users u
         JOIN companies c ON c.id = $1
         WHERE u.status = 'ACTIVE'
           AND (
             u.id = c.owner_id
             OR (
               u.company_id = $1
               AND
               EXISTS (
                 SELECT 1 FROM permission_effects pe
                 WHERE pe.user_id = u.id AND pe.effect = 'ALLOW'
               )
               AND NOT EXISTS (
                 SELECT 1 FROM permission_effects pe
                 WHERE pe.user_id = u.id AND pe.effect = 'DENY'
               )
             )
           )`,
    projectId ? [companyId, projectId] : [companyId]
  );
  return rows.map((row) => row.id as string);
}

export async function notifySupervisors(
  companyId: string,
  projectId: string | null,
  payload: SupervisorNotificationPayload
) {
  const supervisorIds = await getSupervisorIds(companyId, projectId);
  for (const userId of supervisorIds) {
    if (userId === payload.actorId) continue;
    await createNotification(db, {
      companyId,
      projectId,
      userId,
      type: payload.type,
      title: payload.title,
      message: payload.message,
      entityType: payload.entityType,
      entityId: payload.entityId,
      priority: 'HIGH',
    });
  }
}

export async function canReviewCompanyApprovals(
  userId: string,
  accountType: string,
  companyId: string,
  projectId?: string | null
) {
  const supervisorIds = await getSupervisorIds(companyId, projectId);
  return supervisorIds.includes(userId);
}
