import { AuditSeverity } from '../../constants/enums';
import { db } from '../../config/db';
import { logAudit } from '../../utils/auditLogger';
import { createNotification } from '../../utils/notificationLogger';
import { dispatchOutboundWebhook } from '../outbound-webhooks/outboundWebhooks.service';

type AutomationRule = {
  id: string;
  action_type: string;
};

async function getActiveRules(companyId: string, projectId: string, trigger: string) {
  const { rows } = await db.query<AutomationRule>(
    `SELECT id, action_type FROM project_automation_rules
     WHERE company_id = $1 AND project_id = $2
       AND trigger_type = $3 AND is_enabled = TRUE`,
    [companyId, projectId, trigger]
  );
  return rows;
}

async function getTeamLeader(companyId: string, projectId: string) {
  const { rows } = await db.query(
    `WITH project_roles AS (
       SELECT ura.user_id, COALESCE(project_role.id, r.id) AS role_id
       FROM user_role_assignments ura
       JOIN roles r ON r.id = ura.role_id
       LEFT JOIN roles project_role
         ON project_role.project_id = $2 AND LOWER(project_role.name) = LOWER(r.name)
       WHERE ura.resource_type = 'PROJECT' AND ura.resource_id = $2
       UNION
       SELECT tm.user_id, COALESCE(project_role.id, r.id)
       FROM team_members tm
       JOIN teams t ON t.id = tm.team_id AND t.project_id = $2
       JOIN roles r ON r.id = t.role_id
       LEFT JOIN roles project_role
         ON project_role.project_id = $2 AND LOWER(project_role.name) = LOWER(r.name)
       UNION
       SELECT tmra.user_id, COALESCE(project_role.id, r.id)
       FROM team_member_role_assignments tmra
       JOIN teams t ON t.id = tmra.team_id AND t.project_id = $2
       JOIN roles r ON r.id = tmra.role_id
       LEFT JOIN roles project_role
         ON project_role.project_id = $2 AND LOWER(project_role.name) = LOWER(r.name)
     )
     SELECT u.id, u.full_name
     FROM project_roles pr
     JOIN roles r ON r.id = pr.role_id
     JOIN users u ON u.id = pr.user_id
     WHERE u.status = 'ACTIVE'
       AND (u.company_id = $1 OR u.id = (SELECT owner_id FROM companies WHERE id = $1))
       AND LOWER(r.name) = 'team leader'
     ORDER BY u.id LIMIT 1`,
    [companyId, projectId]
  );
  return rows[0] as { id: string; full_name: string } | undefined;
}

async function safelyRun(label: string, operation: () => Promise<void>) {
  try {
    await operation();
  } catch (error) {
    console.error(`[automationEngine] ${label} failed:`, error);
  }
}

export async function onCriticalBugCreated(
  companyId: string,
  projectId: string,
  item: { id: string; title: string; backlog_order: number; priority: number }
) {
  if (item.priority !== 1) return;
  void dispatchOutboundWebhook(companyId, projectId, 'CRITICAL_BLOCKER', {
    item_id: item.id,
    title: item.title,
    backlog_order: item.backlog_order,
    priority: item.priority,
  });
  await safelyRun('critical bug automation', async () => {
    const [rules, leader] = await Promise.all([
      getActiveRules(companyId, projectId, 'CRITICAL_BUG_CREATED'),
      getTeamLeader(companyId, projectId),
    ]);
    if (!leader || rules.length === 0) return;

    const shouldAssign = rules.some((rule) => rule.action_type === 'ASSIGN_TO_TEAM_LEADER');
    if (shouldAssign) {
      const { rows } = await db.query(
        `UPDATE work_items
         SET assigned_to = $1, assigned_by_system = TRUE, auto_assigned_at = NOW(), updated_at = NOW()
         WHERE id = $2 AND company_id = $3 AND project_id = $4
         RETURNING assigned_to`,
        [leader.id, item.id, companyId, projectId]
      );
      if (rows.length) {
        await logAudit(db, null, {
          companyId,
          projectId,
          actorId: null,
          actorRole: 'SYSTEM',
          actorEmail: 'system@projectflow.app',
          action: 'CRITICAL_BUG_ASSIGNED_TO_TEAM_LEADER',
          entityType: 'WORK_ITEM',
          entityId: item.id,
          after: { assigned_to: leader.id },
          severity: AuditSeverity.WARNING,
        });
      }
    }

    if (shouldAssign || rules.some((rule) => rule.action_type === 'NOTIFY_TEAM_LEADER')) {
      await createNotification({
        companyId,
        projectId,
        userId: leader.id,
        type: 'CRITICAL_BLOCKER',
        title: 'Bug crítico creado',
        message: `#${item.backlog_order} ${item.title} requiere atención.`,
        entityType: 'WORK_ITEM',
        entityId: item.id,
      });
    }
  });
}

export async function onWorkItemResolved(
  companyId: string,
  projectId: string,
  itemId: string
) {
  await safelyRun('all subtasks resolved automation', async () => {
    const rules = await getActiveRules(companyId, projectId, 'ALL_SUBTASKS_RESOLVED');
    if (!rules.some((rule) => rule.action_type === 'RESOLVE_PARENT_STORY')) return;
    const parentResult = await db.query(
      `SELECT parent.id, parent.title, parent.state
       FROM work_items child
       JOIN work_items parent
         ON parent.id = child.parent_id AND parent.company_id = child.company_id
       WHERE child.id = $1 AND child.company_id = $2 AND child.project_id = $3
         AND parent.type = 'USER_STORY'
         AND NOT EXISTS (
           SELECT 1 FROM work_items sibling
           WHERE sibling.parent_id = parent.id
             AND sibling.company_id = parent.company_id
             AND sibling.project_id = parent.project_id
             AND sibling.state NOT IN ('RESOLVED', 'CLOSED')
         )
       LIMIT 1`,
      [itemId, companyId, projectId]
    );
    const parent = parentResult.rows[0];
    if (!parent || parent.state === 'RESOLVED' || parent.state === 'CLOSED') return;
    const updated = await db.query(
      `UPDATE work_items
       SET state = 'RESOLVED', reason = 'All subtasks resolved',
           completed_at = COALESCE(completed_at, NOW()),
           started_at = COALESCE(started_at, NOW()), updated_at = NOW()
       WHERE id = $1 AND company_id = $2 AND project_id = $3
         AND state NOT IN ('RESOLVED', 'CLOSED')
       RETURNING id, state`,
      [parent.id, companyId, projectId]
    );
    if (!updated.rows.length) return;
    await logAudit(db, null, {
      companyId,
      projectId,
      actorId: null,
      actorRole: 'SYSTEM',
      actorEmail: 'system@projectflow.app',
      action: 'AUTOMATION_PARENT_STORY_RESOLVED',
      entityType: 'WORK_ITEM',
      entityId: parent.id,
      before: { state: parent.state },
      after: { state: 'RESOLVED', reason: 'All subtasks resolved' },
      severity: AuditSeverity.INFO,
    });
  });
}

export async function onPullRequestMergedToDefault(
  companyId: string,
  projectId: string,
  itemId: string,
  pullRequestTitle: string
) {
  await safelyRun('merged pull request automation', async () => {
    const rules = await getActiveRules(companyId, projectId, 'PR_MERGED_TO_DEFAULT');
    if (!rules.some((rule) => rule.action_type === 'RESOLVE_WORK_ITEM')) return;
    const { rows } = await db.query(
      `UPDATE work_items
       SET state = 'RESOLVED', reason = 'Pull Request merged to default branch',
           completed_at = COALESCE(completed_at, NOW()),
           started_at = COALESCE(started_at, NOW()), updated_at = NOW()
       WHERE id = $1 AND company_id = $2 AND project_id = $3
         AND state NOT IN ('RESOLVED', 'CLOSED')
       RETURNING id, state`,
      [itemId, companyId, projectId]
    );
    if (!rows.length) return;
    await logAudit(db, null, {
      companyId,
      projectId,
      actorId: null,
      actorRole: 'SYSTEM',
      actorEmail: 'system@projectflow.app',
      action: 'AUTOMATION_WORK_ITEM_RESOLVED_FROM_PR',
      entityType: 'WORK_ITEM',
      entityId: itemId,
      after: { state: 'RESOLVED', pull_request: pullRequestTitle },
      severity: AuditSeverity.INFO,
    });
  });
}

export async function checkStaleWorkItems(companyId: string, projectId: string) {
  const rules = await getActiveRules(companyId, projectId, 'STALE_ACTIVE_48H');
  if (!rules.length) return { checked: 0, notified: 0 };
  const leader = await getTeamLeader(companyId, projectId);
  if (!leader) return { checked: 0, notified: 0 };

  const { rows } = await db.query(
    `SELECT wi.id, wi.title, wi.backlog_order, wi.assigned_to
     FROM work_items wi
     WHERE wi.company_id = $1 AND wi.project_id = $2 AND wi.state = 'ACTIVE'
       AND wi.updated_at < NOW() - INTERVAL '48 hours'
       AND NOT EXISTS (
         SELECT 1 FROM user_daily_worklogs wl
         WHERE wl.company_id = wi.company_id AND wl.work_item_id = wi.id
           AND wl.created_at >= NOW() - INTERVAL '48 hours'
       )
       AND NOT EXISTS (
         SELECT 1 FROM work_item_dev_links dl
         WHERE dl.company_id = wi.company_id AND dl.work_item_id = wi.id
           AND dl.link_type = 'COMMIT' AND dl.created_at >= NOW() - INTERVAL '48 hours'
       )
       AND NOT EXISTS (
         SELECT 1 FROM audit_logs audit
         WHERE audit.company_id = wi.company_id AND audit.entity_id = wi.id
           AND audit.action = 'AUTOMATION_STALE_ITEM_NOTIFIED'
           AND audit.created_at >= NOW() - INTERVAL '48 hours'
       )
     ORDER BY wi.updated_at ASC LIMIT 500`,
    [companyId, projectId]
  );

  for (const item of rows) {
    if (rules.some((rule) => rule.action_type === 'ASSIGN_TO_TEAM_LEADER')) {
      await db.query(
        `UPDATE work_items
         SET assigned_to = $1, assigned_by_system = TRUE, auto_assigned_at = NOW(), updated_at = NOW()
         WHERE id = $2 AND company_id = $3 AND project_id = $4`,
        [leader.id, item.id, companyId, projectId]
      );
    }
    await createNotification({
      companyId,
      projectId,
      userId: leader.id,
      type: 'STALE_WORK_ITEM',
      title: 'Tarea activa sin actividad',
      message: `#${item.backlog_order} ${item.title} no registra horas ni commits en más de 48 horas.`,
      entityType: 'WORK_ITEM',
      entityId: item.id,
    });
    await logAudit(db, null, {
      companyId,
      projectId,
      actorId: null,
      actorRole: 'SYSTEM',
      actorEmail: 'system@projectflow.app',
      action: 'AUTOMATION_STALE_ITEM_NOTIFIED',
      entityType: 'WORK_ITEM',
      entityId: item.id,
      metadata: { assigned_to_team_leader: rules.some((rule) => rule.action_type === 'ASSIGN_TO_TEAM_LEADER') },
      severity: AuditSeverity.WARNING,
    });
  }
  return { checked: rows.length, notified: rows.length };
}
