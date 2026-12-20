import { Request, Response } from 'express';
import { db } from '../../config/db';
import {
  AccountType,
  AuditSeverity,
  NotificationType,
  WorkItemLinkType,
  WorkItemState,
} from '../../constants/enums';
import { logAudit } from '../../utils/auditLogger';
import { evaluateProjectPermission } from '../../middlewares/permission.middleware';
import { dispatchOutboundWebhook } from '../outbound-webhooks/outboundWebhooks.service';
import { listDependenciesQuerySchema } from './dependencies.schemas';

const RESOLVED_STATES = [WorkItemState.RESOLVED, WorkItemState.CLOSED];

/**
 * Checks whether adding edge `blockerId -> blockedId` (link_type = 'BLOCKS')
 * would create a cycle in the project's blocking graph.
 * A cycle exists iff `blockerId` is already reachable from `blockedId`.
 */
export async function wouldCreateCycle(
  blockerId: string,
  blockedId: string,
  projectId: string
): Promise<boolean> {
  if (blockerId === blockedId) return true;
  const { rows } = await db.query(
    `WITH RECURSIVE graph(node_id, path, is_cycle) AS (
       SELECT l.target_item_id, ARRAY[l.source_item_id, l.target_item_id], l.target_item_id = l.source_item_id
       FROM work_item_links l
       JOIN work_items wi ON wi.id = l.target_item_id
       WHERE l.source_item_id = $1
         AND l.link_type = $3
         AND wi.project_id = $4
       UNION ALL
       SELECT l.target_item_id, g.path || l.target_item_id, l.target_item_id = ANY(g.path)
       FROM work_item_links l
       JOIN graph g ON g.node_id = l.source_item_id
       JOIN work_items wi ON wi.id = l.target_item_id
       WHERE l.link_type = $3
         AND wi.project_id = $4
         AND NOT g.is_cycle
     )
     SELECT 1 FROM graph WHERE node_id = $2 LIMIT 1`,
    [blockedId, blockerId, WorkItemLinkType.BLOCKS, projectId]
  );
  return rows.length > 0;
}

export async function listDependencies(req: Request, res: Response) {
  const { companyId, projectId } = req.params;
  const parsed = listDependenciesQuerySchema.safeParse(req.query);
  if (!parsed.success) {
    return res.status(400).json({
      message: 'Parámetros de consulta inválidos.',
      errors: parsed.error.flatten().fieldErrors,
    });
  }

  const { status, sprint_id, assigned_to, search } = parsed.data;

  const { rows } = await db.query(
    `SELECT l.id AS link_id,
            l.created_at,
            -- Blocker (predecessor)
            b.id AS blocker_id,
            b.backlog_order AS blocker_order,
            b.title AS blocker_title,
            b.type AS blocker_type,
            b.state AS blocker_state,
            b.sprint_id AS blocker_sprint_id,
            bs.name AS blocker_sprint_name,
            b.assigned_to AS blocker_assigned_to,
            bu.full_name AS blocker_assignee_name,
            bu.email AS blocker_assignee_email,
            -- Blocked (successor)
            t.id AS blocked_id,
            t.backlog_order AS blocked_order,
            t.title AS blocked_title,
            t.type AS blocked_type,
            t.state AS blocked_state,
            t.sprint_id AS blocked_sprint_id,
            ts.name AS blocked_sprint_name,
            t.assigned_to AS blocked_assigned_to,
            tu.full_name AS blocked_assignee_name,
            tu.email AS blocked_assignee_email
     FROM work_item_links l
     JOIN work_items b ON b.id = l.source_item_id
     JOIN work_items t ON t.id = l.target_item_id
     LEFT JOIN users bu ON bu.id = b.assigned_to
     LEFT JOIN users tu ON tu.id = t.assigned_to
     LEFT JOIN sprints bs ON bs.id = b.sprint_id
     LEFT JOIN sprints ts ON ts.id = t.sprint_id
     WHERE l.link_type = $1
       AND b.company_id = $2
       AND b.project_id = $3
       AND t.company_id = $2
       AND t.project_id = $3
     ORDER BY
       CASE WHEN b.state NOT IN ('RESOLVED', 'CLOSED') THEN 0 ELSE 1 END ASC,
       l.created_at DESC`,
    [WorkItemLinkType.BLOCKS, companyId, projectId]
  );

  const mapped = rows.map((r) => {
    const isActiveBlock = !RESOLVED_STATES.includes(r.blocker_state);
    return {
      id: r.link_id,
      link_id: r.link_id,
      is_active_block: isActiveBlock,
      created_at: r.created_at,
      blocker: {
        id: r.blocker_id,
        backlog_order: r.blocker_order,
        title: r.blocker_title,
        type: r.blocker_type,
        state: r.blocker_state,
        sprint_id: r.blocker_sprint_id,
        sprint_name: r.blocker_sprint_name,
        assigned_to: r.blocker_assigned_to,
        assigned_user: r.blocker_assigned_to
          ? { id: r.blocker_assigned_to, full_name: r.blocker_assignee_name, email: r.blocker_assignee_email }
          : null,
      },
      blocked: {
        id: r.blocked_id,
        backlog_order: r.blocked_order,
        title: r.blocked_title,
        type: r.blocked_type,
        state: r.blocked_state,
        sprint_id: r.blocked_sprint_id,
        sprint_name: r.blocked_sprint_name,
        assigned_to: r.blocked_assigned_to,
        assigned_user: r.blocked_assigned_to
          ? { id: r.blocked_assigned_to, full_name: r.blocked_assignee_name, email: r.blocked_assignee_email }
          : null,
      },
    };
  });

  const totalDependencies = mapped.length;
  const activeBlocks = mapped.filter((d) => d.is_active_block).length;
  const unblockedCount = totalDependencies - activeBlocks;

  let filtered = mapped;
  if (status === 'BLOCKED') {
    filtered = filtered.filter((d) => d.is_active_block);
  } else if (status === 'UNBLOCKED') {
    filtered = filtered.filter((d) => !d.is_active_block);
  }

  if (sprint_id && sprint_id !== 'all') {
    if (sprint_id === 'none') {
      filtered = filtered.filter((d) => !d.blocker.sprint_id && !d.blocked.sprint_id);
    } else {
      filtered = filtered.filter(
        (d) => d.blocker.sprint_id === sprint_id || d.blocked.sprint_id === sprint_id
      );
    }
  }

  if (assigned_to) {
    const targetUserId = assigned_to === 'me' ? req.user!.sub : assigned_to;
    filtered = filtered.filter(
      (d) => d.blocker.assigned_to === targetUserId || d.blocked.assigned_to === targetUserId
    );
  }

  if (search) {
    const q = search.toLowerCase();
    filtered = filtered.filter(
      (d) =>
        d.blocker.title.toLowerCase().includes(q) ||
        d.blocked.title.toLowerCase().includes(q) ||
        `#${d.blocker.backlog_order}`.includes(q) ||
        `#${d.blocked.backlog_order}`.includes(q) ||
        (d.blocker.assigned_user?.full_name || '').toLowerCase().includes(q) ||
        (d.blocked.assigned_user?.full_name || '').toLowerCase().includes(q)
    );
  }

  return res.json({
    summary: {
      total_dependencies: totalDependencies,
      active_blocks: activeBlocks,
      unblocked_count: unblockedCount,
    },
    data: filtered,
  });
}

export async function createDependency(req: Request, res: Response) {
  const { companyId, projectId } = req.params;
  const { blocker_item_id, blocked_item_id } = req.body as {
    blocker_item_id: string;
    blocked_item_id: string;
  };

  if (blocker_item_id === blocked_item_id) {
    return res.status(400).json({ message: 'Una tarea no puede bloquearse a sí misma.' });
  }

  const check = await db.query(
    `SELECT id FROM work_items
     WHERE id = ANY($1::uuid[]) AND project_id = $2 AND company_id = $3`,
    [[blocker_item_id, blocked_item_id], projectId, companyId]
  );
  if (check.rows.length !== 2) {
    return res.status(404).json({ message: 'Ambas tareas deben existir y pertenecer a este proyecto.' });
  }

  const dup = await db.query(
    `SELECT 1 FROM work_item_links
     WHERE source_item_id = $1 AND target_item_id = $2 AND link_type = $3
     LIMIT 1`,
    [blocker_item_id, blocked_item_id, WorkItemLinkType.BLOCKS]
  );
  if (dup.rows.length > 0) {
    return res.status(409).json({ message: 'Esta dependencia ya existe.' });
  }

  const cycle = await wouldCreateCycle(blocker_item_id, blocked_item_id, projectId);
  if (cycle) {
    return res.status(400).json({ message: 'Esta dependencia crea un bloqueo circular.' });
  }

  try {
    const { rows } = await db.query(
      `INSERT INTO work_item_links (source_item_id, target_item_id, link_type)
       VALUES ($1, $2, $3)
       RETURNING id AS link_id, source_item_id, target_item_id, link_type, created_at`,
      [blocker_item_id, blocked_item_id, WorkItemLinkType.BLOCKS]
    );
    await logAudit(db, req, {
      action: 'DEPENDENCY_CREATED',
      entityType: 'DEPENDENCY',
      entityId: rows[0].link_id,
      severity: AuditSeverity.WARNING,
      after: { blocker_item_id, blocked_item_id, link_type: WorkItemLinkType.BLOCKS },
    });
    return res.status(201).json({
      message: 'Dependencia creada correctamente.',
      data: rows[0],
    });
  } catch (err: any) {
    if (err?.code === '23505') {
      return res.status(409).json({ message: 'Esta dependencia ya existe.' });
    }
    throw err;
  }
}

export async function deleteDependency(req: Request, res: Response) {
  const { companyId, projectId, linkId } = req.params;
  const { rowCount } = await db.query(
    `DELETE FROM work_item_links l
     USING work_items wi
     WHERE l.id = $1
       AND l.link_type = $2
       AND wi.id = l.source_item_id
       AND wi.project_id = $3
       AND wi.company_id = $4`,
    [linkId, WorkItemLinkType.BLOCKS, projectId, companyId]
  );

  if (!rowCount) {
    return res.status(404).json({ message: 'Dependencia no encontrada en este proyecto.' });
  }

  await logAudit(db, req, {
    action: 'DEPENDENCY_REMOVED',
    entityType: 'DEPENDENCY',
    entityId: linkId,
    severity: AuditSeverity.INFO,
  });

  return res.json({ message: 'Dependencia eliminada correctamente.' });
}

export async function nudgeBlocker(req: Request, res: Response) {
  const { companyId, projectId, itemId } = req.params;
  const user = req.user!;
  const { blocker_item_id: blockerId } = req.body as { blocker_item_id: string };
  const customMessage = typeof req.body.message === 'string' ? req.body.message.trim() : '';
  const client = await db.connect();

  try {
    await client.query('BEGIN');
    await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [
      `${user.sub}:${itemId}:${blockerId}`,
    ]);

    const dependency = await client.query(
      `SELECT blocker.id AS blocker_id, blocker.backlog_order AS blocker_order,
              blocker.title AS blocker_title, blocker.state AS blocker_state,
              blocker.assigned_to AS blocker_assignee_id,
              blocker_user.full_name AS blocker_assignee_name,
              blocked.backlog_order AS blocked_order, blocked.title AS blocked_title,
              blocked.assigned_to AS blocked_assignee_id
       FROM work_item_links link
       JOIN work_items blocker ON blocker.id = link.source_item_id
       JOIN work_items blocked ON blocked.id = link.target_item_id
       LEFT JOIN users blocker_user ON blocker_user.id = blocker.assigned_to
       WHERE link.source_item_id = $1 AND link.target_item_id = $2
         AND link.link_type = $3
         AND blocker.company_id = $4 AND blocker.project_id = $5
         AND blocked.company_id = $4 AND blocked.project_id = $5
       FOR SHARE OF blocker, blocked`,
      [blockerId, itemId, WorkItemLinkType.BLOCKS, companyId, projectId]
    );
    if (!dependency.rows.length) {
      await client.query('ROLLBACK');
      return res.status(404).json({ message: 'La dependencia no existe en este proyecto.' });
    }

    const blocker = dependency.rows[0];
    if (RESOLVED_STATES.includes(blocker.blocker_state)) {
      await client.query('ROLLBACK');
      return res.status(409).json({ message: 'La tarea bloqueadora ya está resuelta.' });
    }
    const actorResult = await client.query(
      `SELECT full_name FROM users WHERE id = $1`,
      [user.sub]
    );
    const actorName = actorResult.rows[0]?.full_name || user.email;

    const isLeader = await client.query(
      `SELECT 1
       FROM (
         SELECT r.name
         FROM user_role_assignments ura
         JOIN roles r ON r.id = ura.role_id
         WHERE ura.user_id = $1 AND ura.resource_type = 'PROJECT' AND ura.resource_id = $2
         UNION ALL
         SELECT r.name
         FROM team_members tm
         JOIN teams t ON t.id = tm.team_id
         JOIN roles r ON r.id = t.role_id
         WHERE tm.user_id = $1 AND t.project_id = $2
         UNION ALL
         SELECT r.name
         FROM team_member_role_assignments tmra
         JOIN teams t ON t.id = tmra.team_id
         JOIN roles r ON r.id = tmra.role_id
         WHERE tmra.user_id = $1 AND t.project_id = $2
       ) project_roles
       WHERE LOWER(name) IN ('project admin', 'project administrators', 'team leader', 'scrum master')
       LIMIT 1`,
      [user.sub, projectId]
    );
    const canEdit = await evaluateProjectPermission(
      user.sub,
      user.account_type,
      user.access_level,
      companyId,
      projectId,
      'workitem.edit'
    );
    if (
      user.account_type !== AccountType.OWNER &&
      blocker.blocked_assignee_id !== user.sub &&
      !isLeader.rows.length &&
      !canEdit
    ) {
      await client.query('ROLLBACK');
      return res.status(403).json({ message: 'Solo quien está bloqueado o un líder del proyecto puede enviar el toque.' });
    }

    const recent = await client.query(
      `SELECT created_at
       FROM audit_logs
       WHERE action = 'DEPENDENCY_BLOCKER_NUDGED'
         AND actor_id = $1
         AND metadata->>'blocked_item_id' = $2
         AND metadata->>'blocker_item_id' = $3
         AND created_at > NOW() - INTERVAL '2 hours'
       ORDER BY created_at DESC
       LIMIT 1`,
      [user.sub, itemId, blockerId]
    );
    if (recent.rows.length) {
      const retryAfterSeconds = Math.max(
        1,
        Math.ceil(
          (new Date(recent.rows[0].created_at).getTime() + 2 * 60 * 60 * 1000 - Date.now()) /
            1000
        )
      );
      await client.query('ROLLBACK');
      return res.status(429).json({
        message: 'Ya enviaste un recordatorio por esta dependencia recientemente.',
        retry_after_seconds: retryAfterSeconds,
      });
    }

    let recipients: string[] = blocker.blocker_assignee_id
      ? [blocker.blocker_assignee_id]
      : [];
    if (!recipients.length) {
      const leads = await client.query(
        `SELECT DISTINCT u.id
         FROM users u
         JOIN companies c ON c.id = $1
         WHERE u.status = 'ACTIVE'
           AND (u.id = c.owner_id OR EXISTS (
             SELECT 1
             FROM (
               SELECT ura.user_id, r.name
               FROM user_role_assignments ura
               JOIN roles r ON r.id = ura.role_id
               WHERE ura.resource_type = 'PROJECT' AND ura.resource_id = $2
               UNION ALL
               SELECT tm.user_id, r.name
               FROM team_members tm
               JOIN teams t ON t.id = tm.team_id
               JOIN roles r ON r.id = t.role_id
               WHERE t.project_id = $2
               UNION ALL
               SELECT tmra.user_id, r.name
               FROM team_member_role_assignments tmra
               JOIN teams t ON t.id = tmra.team_id
               JOIN roles r ON r.id = tmra.role_id
               WHERE t.project_id = $2
             ) assigned_roles
             WHERE assigned_roles.user_id = u.id
               AND LOWER(assigned_roles.name) IN ('project admin', 'project administrators', 'team leader')
           ))`,
        [companyId, projectId]
      );
      recipients = leads.rows.map((row) => row.id as string);
    }

    const message =
      customMessage ||
      `${blocker.blocker_assignee_name || 'Hola'}, tu tarea #${blocker.blocker_order} está bloqueando #${blocker.blocked_order}. ¿Cómo vas?`;
    const comment =
      `[Recordatorio de bloqueo sobre #${blocker.blocked_order}] ${message}`;
    await client.query(
      `INSERT INTO work_item_comments (work_item_id, user_id, content)
       VALUES ($1, $2, $3)`,
      [blockerId, user.sub, comment]
    );
    if (recipients.length) {
      await client.query(
        `INSERT INTO notifications (
           company_id, project_id, user_id, type, title, message, entity_type, entity_id, priority
         )
         SELECT $1, $2, recipient.user_id, $3, $4, $5, 'WORK_ITEM', $6, 'HIGH'
         FROM unnest($7::uuid[]) AS recipient(user_id)`,
        [
          companyId,
          projectId,
          NotificationType.BLOCKER_NUDGE,
          `Recordatorio de bloqueo #${blocker.blocker_order}`,
          `${actorName} te recuerda que #${blocker.blocker_order} bloquea #${blocker.blocked_order}: ${message}`,
          blockerId,
          recipients,
        ]
      );
    }
    await logAudit(client, req, {
      action: 'DEPENDENCY_BLOCKER_NUDGED',
      entityType: 'WORK_ITEM',
      entityId: blockerId,
      severity: AuditSeverity.WARNING,
      metadata: {
        blocker_item_id: blockerId,
        blocked_item_id: itemId,
        recipients,
      },
    });
    await client.query('COMMIT');

    void dispatchOutboundWebhook(companyId, projectId, 'BLOCKER_NUDGE', {
      blocker_item_id: blockerId,
      blocker_order: blocker.blocker_order,
      blocked_item_id: itemId,
      blocked_order: blocker.blocked_order,
      message,
    });
    return res.status(201).json({
      message: 'Toque enviado y registrado en la tarea bloqueadora.',
      retry_after_seconds: 2 * 60 * 60,
    });
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}
