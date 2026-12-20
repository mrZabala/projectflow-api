import { Request, Response } from 'express';
import { db } from '../../config/db';
import {
  AccountType,
  AuditSeverity,
  UserStatus,
  WorkItemLinkType,
  WorkItemState,
  WorkItemType,
} from '../../constants/enums';
import { evaluateProjectPermission } from '../../middlewares/permission.middleware';
import { buildPaginatedResponse } from '../../utils/pagination';
import { logAudit } from '../../utils/auditLogger';
import { wouldCreateCycle } from '../dependencies/dependencies.controller';
import {
  AutoAssignResultItem,
  evaluateAndAssignNextTasks,
} from '../auto-assign/autoAssignService';
import {
  bulkCreateWorkItemsSchema,
  listWorkItemsQuerySchema,
  moveBacklogToSprintSchema,
} from './work-items.schemas';
import { createNotification } from '../../utils/notificationLogger';
import { onCriticalBugCreated, onWorkItemResolved } from '../automations/automationEngine';

function defaultReasonForTransition(prevState: string | null, nextState: WorkItemState): string {
  if (nextState === WorkItemState.ACTIVE) {
    if (prevState === WorkItemState.RESOLVED || prevState === WorkItemState.CLOSED) {
      return 'Reactivated';
    }
    return 'In Progress';
  }
  if (nextState === WorkItemState.RESOLVED) return 'Resolved';
  if (nextState === WorkItemState.CLOSED) return 'Completed';
  if (nextState === WorkItemState.TO_DO) return 'Moved to To Do';
  return 'New';
}

async function validateAssigneeInProject(
  userId: string,
  companyId: string,
  projectId: string
): Promise<boolean> {
  const { rows } = await db.query(
    `SELECT 1
     FROM users u
     WHERE u.id = $1
       AND u.status = $4
       AND (
         (u.account_type = $2 AND u.id = (SELECT owner_id FROM companies WHERE id = $3))
         OR EXISTS (
           SELECT 1 FROM user_role_assignments ura
           WHERE ura.user_id = u.id
             AND ura.resource_type = 'PROJECT'
             AND ura.resource_id = $5
         )
         OR EXISTS (
           SELECT 1
           FROM team_members tm
           JOIN teams t ON t.id = tm.team_id
           WHERE tm.user_id = u.id AND t.project_id = $5
         )
       )
     LIMIT 1`,
    [userId, AccountType.OWNER, companyId, UserStatus.ACTIVE, projectId]
  );
  return rows.length > 0;
}

async function validateProjectRelations(
  companyId: string,
  projectId: string,
  fields: {
    parent_id?: string | null;
    area_path_id?: string | null;
    sprint_id?: string | null;
    assigned_to?: string | null;
  }
): Promise<string | null> {
  if (fields.parent_id) {
    const r = await db.query(
      `SELECT 1 FROM work_items WHERE id = $1 AND project_id = $2 AND company_id = $3`,
      [fields.parent_id, projectId, companyId]
    );
    if (r.rows.length === 0) return 'El ítem padre no pertenece a este proyecto.';
  }
  if (fields.area_path_id) {
    const r = await db.query(
      `SELECT 1 FROM area_paths WHERE id = $1 AND project_id = $2`,
      [fields.area_path_id, projectId]
    );
    if (r.rows.length === 0) return 'El Area Path seleccionado no pertenece a este proyecto.';
  }
  if (fields.sprint_id) {
    const r = await db.query(
      `SELECT 1 FROM sprints WHERE id = $1 AND project_id = $2`,
      [fields.sprint_id, projectId]
    );
    if (r.rows.length === 0) return 'El Sprint seleccionado no pertenece a este proyecto.';
  }
  if (fields.assigned_to) {
    const ok = await validateAssigneeInProject(fields.assigned_to, companyId, projectId);
    if (!ok) return 'El usuario seleccionado no es miembro de este proyecto.';
  }
  return null;
}

export async function listWorkItems(req: Request, res: Response) {
  const { companyId, projectId } = req.params;
  const parsed = listWorkItemsQuerySchema.safeParse(req.query);
  if (!parsed.success) {
    return res.status(400).json({
      message: 'Parámetros de consulta inválidos.',
      errors: parsed.error.flatten().fieldErrors,
    });
  }

  const {
    sprint_id,
    backlog_id,
    area_path_id,
    type,
    state,
    assigned_to,
    search,
    is_blocked,
    page,
    limit: requestedLimit,
  } = parsed.data;
  const conditions: string[] = ['wi.company_id = $1', 'wi.project_id = $2'];
  const values: unknown[] = [companyId, projectId];
  let idx = 3;

  if (sprint_id) {
    if (sprint_id === 'none' || sprint_id === 'backlog') {
      conditions.push('wi.sprint_id IS NULL');
    } else if (sprint_id !== 'all') {
      conditions.push(`wi.sprint_id = $${idx++}`);
      values.push(sprint_id);
    }
  }
  if (backlog_id) {
    if (backlog_id === 'none') {
      conditions.push('wi.backlog_id IS NULL');
    } else if (backlog_id !== 'all') {
      conditions.push(`wi.backlog_id = $${idx++}`);
      values.push(backlog_id);
    }
  }
  if (area_path_id) {
    conditions.push(`wi.area_path_id = $${idx++}`);
    values.push(area_path_id);
  }
  if (type) {
    conditions.push(`wi.type = $${idx++}`);
    values.push(type);
  }
  if (state) {
    conditions.push(`wi.state = $${idx++}`);
    values.push(state);
  }
  if (assigned_to) {
    const targetUserId = assigned_to === 'me' ? req.user!.sub : assigned_to;
    conditions.push(`wi.assigned_to = $${idx++}`);
    values.push(targetUserId);
  }
  if (is_blocked !== undefined) {
    const blockedSql = `EXISTS (
      SELECT 1 FROM work_item_links blocked_link
      JOIN work_items blocker ON blocker.id = blocked_link.source_item_id
      WHERE blocked_link.target_item_id = wi.id
        AND blocked_link.link_type = 'BLOCKS'
        AND blocker.state NOT IN ('RESOLVED','CLOSED')
    )`;
    conditions.push(is_blocked ? blockedSql : `NOT ${blockedSql}`);
  }
  if (search) {
    conditions.push(`(wi.title ILIKE $${idx} OR COALESCE(wi.description, '') ILIKE $${idx})`);
    values.push(`%${search}%`);
    idx++;
  }

  const selectSql =
    `SELECT wi.id, wi.company_id, wi.project_id, wi.parent_id, wi.area_path_id, wi.sprint_id,
            wi.backlog_id, wi.assigned_to, wi.created_by, wi.type, wi.title, wi.description,
            wi.state, wi.reason, wi.priority, wi.story_points::float AS story_points,
            wi.effort::float AS effort,
            wi.estimated_hours::float AS estimated_hours,
            wi.remaining_hours::float AS remaining_hours,
            wi.backlog_order, wi.tags, wi.started_at, wi.completed_at,
            wi.is_waiting_client, wi.waiting_client_reason, wi.waiting_client_since, wi.total_paused_seconds,
            wi.assigned_by_system, wi.auto_assigned_at,
            wi.created_at, wi.updated_at,
            ap.full_path AS area_path,
            s.name AS sprint_name,
            b.name AS backlog_name,
            u.full_name AS assignee_name,
            u.email AS assignee_email,
            (
              SELECT COUNT(*)::int
              FROM work_item_links l
              JOIN work_items blk ON blk.id = l.source_item_id
              WHERE l.target_item_id = wi.id
                AND l.link_type = 'BLOCKS'
                AND blk.state NOT IN ('RESOLVED', 'CLOSED')
            ) AS blocked_by_count,
            (
              SELECT COUNT(*)::int
              FROM work_item_links l
              WHERE l.source_item_id = wi.id
                AND l.link_type = 'BLOCKS'
            ) AS blocking_count,
            EXISTS (
              SELECT 1
              FROM work_item_links l
              JOIN work_items blk ON blk.id = l.source_item_id
              WHERE l.target_item_id = wi.id
                AND l.link_type = 'BLOCKS'
                AND blk.state NOT IN ('RESOLVED', 'CLOSED')
            ) AS is_blocked,
            COALESCE((
              SELECT json_agg(
                json_build_object(
                  'id', blk.id,
                  'title', blk.title,
                  'state', blk.state,
                  'backlog_order', blk.backlog_order,
                  'assigned_to_name', bu.full_name
                ) ORDER BY blk.backlog_order ASC
              )
              FROM work_item_links l
              JOIN work_items blk ON blk.id = l.source_item_id
              LEFT JOIN users bu ON bu.id = blk.assigned_to
              WHERE l.target_item_id = wi.id
                AND l.link_type = 'BLOCKS'
                AND blk.state NOT IN ('RESOLVED', 'CLOSED')
            ), '[]'::json) AS blockers
     FROM work_items wi
     LEFT JOIN area_paths ap ON ap.id = wi.area_path_id
     LEFT JOIN sprints s ON s.id = wi.sprint_id
     LEFT JOIN backlogs b ON b.id = wi.backlog_id
     LEFT JOIN users u ON u.id = wi.assigned_to
     WHERE ${conditions.join(' AND ')}
     ORDER BY wi.backlog_order ASC, wi.created_at DESC`;

  if (page === undefined) {
    const { rows } = await db.query(selectSql, values);
    return res.json({ data: rows });
  }

  const limit = requestedLimit ?? 20;
  const offset = (page - 1) * limit;
  const pageValues = [...values, limit, offset];
  const [countResult, itemResult] = await Promise.all([
    db.query(`SELECT COUNT(*)::int AS total FROM work_items wi WHERE ${conditions.join(' AND ')}`, values),
    db.query(`${selectSql} LIMIT $${pageValues.length - 1} OFFSET $${pageValues.length}`, pageValues),
  ]);
  return res.json(
    buildPaginatedResponse(itemResult.rows, countResult.rows[0].total, page, limit)
  );
}

export async function createWorkItem(req: Request, res: Response) {
  const { companyId, projectId } = req.params;
  const userId = req.user!.sub;
  const body = req.body;

  const relError = await validateProjectRelations(companyId, projectId, body);
  if (relError) return res.status(400).json({ message: relError });

  const orderRes = await db.query(
    `SELECT COALESCE(MAX(backlog_order), 0)::int + 1 AS next_order
     FROM work_items WHERE project_id = $1`,
    [projectId]
  );

  const startedAt = body.state === WorkItemState.ACTIVE ? new Date() : null;
  const completedAt =
    body.state === WorkItemState.RESOLVED || body.state === WorkItemState.CLOSED
      ? new Date()
      : null;

  const { rows } = await db.query(
    `INSERT INTO work_items (
       company_id, project_id, parent_id, area_path_id, sprint_id, backlog_id, assigned_to, created_by,
       type, title, description, state, reason, priority, story_points, effort,
       estimated_hours, remaining_hours, backlog_order, tags, started_at, completed_at
     )
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22)
     RETURNING id, company_id, project_id, parent_id, area_path_id, sprint_id, backlog_id, assigned_to,
               created_by, type, title, description, state, reason, priority,
               story_points::float AS story_points, effort::float AS effort,
               estimated_hours::float AS estimated_hours, remaining_hours::float AS remaining_hours,
               backlog_order, tags, started_at, completed_at, created_at, updated_at`,
    [
      companyId,
      projectId,
      body.parent_id || null,
      body.area_path_id || null,
      body.sprint_id || null,
      body.backlog_id || null,
      body.assigned_to || null,
      userId,
      body.type,
      body.title,
      body.description || null,
      body.state,
      body.reason || defaultReasonForTransition(null, body.state),
      body.priority,
      body.story_points ?? null,
      body.effort ?? null,
      body.estimated_hours ?? null,
      body.remaining_hours ?? body.estimated_hours ?? null,
      orderRes.rows[0].next_order,
      body.tags || [],
      startedAt,
      completedAt,
    ]
  );

  await logAudit(db, req, {
    action: 'WORK_ITEM_CREATED',
    entityType: 'WORK_ITEM',
    entityId: rows[0].id,
    after: {
      type: rows[0].type,
      title: rows[0].title,
      state: rows[0].state,
      priority: rows[0].priority,
    },
    metadata: { entity_label: `${rows[0].type} #${rows[0].backlog_order}: ${rows[0].title}` },
  });

  if (rows[0].type === WorkItemType.BUG && rows[0].priority === 1) {
    await onCriticalBugCreated(companyId, projectId, rows[0]);
    const assigned = await db.query(
      `SELECT assigned_to FROM work_items WHERE id = $1 AND company_id = $2 AND project_id = $3`,
      [rows[0].id, companyId, projectId]
    );
    if (assigned.rows[0]) rows[0].assigned_to = assigned.rows[0].assigned_to;
  }

  return res.status(201).json({ message: 'Work Item creado correctamente.', data: rows[0] });
}

interface WorkItemPrevSnapshot {
  state: WorkItemState;
  reason: string | null;
  started_at: Date | null;
  completed_at: Date | null;
  assigned_to: string | null;
  title: string;
  type: string;
  backlog_order: number;
}

type PreparedTransition =
  | { blocked: true; message: string; blockers: { id: string; title: string; backlog_order: number }[] }
  | {
      blocked: false;
      nextReason: string;
      startedAt: Date | null;
      completedAt: Date | null;
      wasForceUnblocked: boolean;
      isNowCompleted: boolean;
      wasCompleted: boolean;
    };

async function prepareStateTransition(
  req: Request,
  companyId: string,
  projectId: string,
  itemId: string,
  prev: WorkItemPrevSnapshot,
  nextState: WorkItemState,
  reasonInput?: string | null,
  force?: boolean
): Promise<PreparedTransition> {
  let wasForceUnblocked = false;
  if (nextState === WorkItemState.ACTIVE && prev.state !== WorkItemState.ACTIVE) {
    const blockersRes = await db.query(
      `SELECT blk.id, blk.title, blk.backlog_order
       FROM work_item_links l
       JOIN work_items blk ON blk.id = l.source_item_id
       WHERE l.target_item_id = $1
         AND l.link_type = $2
         AND blk.project_id = $3
         AND blk.state NOT IN ('RESOLVED', 'CLOSED')`,
      [itemId, WorkItemLinkType.BLOCKS, projectId]
    );
    if (blockersRes.rows.length > 0) {
      const user = req.user!;
      const canForce =
        Boolean(force) &&
        (user.account_type === AccountType.OWNER ||
          (await evaluateProjectPermission(
            user.sub,
            user.account_type,
            user.access_level,
            companyId,
            projectId,
            'project.manage_permissions'
          )));
      if (!canForce) {
        const titles = blockersRes.rows.map((b) => `#${b.backlog_order} ${b.title}`).join(', ');
        return {
          blocked: true,
          message: `Esta tarea está bloqueada por: ${titles}`,
          blockers: blockersRes.rows,
        };
      }
      wasForceUnblocked = true;
    }
  }

  const nextReason = reasonInput?.trim() || defaultReasonForTransition(prev.state, nextState);
  let startedAt = prev.started_at;
  let completedAt = prev.completed_at;

  if (nextState === WorkItemState.ACTIVE && !startedAt) startedAt = new Date();
  const isNowCompleted = nextState === WorkItemState.RESOLVED || nextState === WorkItemState.CLOSED;
  const wasCompleted = prev.state === WorkItemState.RESOLVED || prev.state === WorkItemState.CLOSED;

  if (isNowCompleted) {
    completedAt = new Date();
    if (!startedAt) startedAt = new Date();
  } else {
    completedAt = null;
  }

  return {
    blocked: false,
    nextReason,
    startedAt,
    completedAt,
    wasForceUnblocked,
    isNowCompleted,
    wasCompleted,
  };
}

async function finalizeStateTransition(
  req: Request,
  companyId: string,
  projectId: string,
  itemId: string,
  prev: WorkItemPrevSnapshot,
  nextState: WorkItemState,
  assigneeForAutoAssign: string | null,
  transition: Extract<PreparedTransition, { blocked: false }>
) {
  let unblockedItems: {
    id: string;
    title: string;
    backlog_order: number;
    assigned_to: string | null;
    assigned_to_name: string | null;
  }[] = [];
  if (transition.isNowCompleted && !transition.wasCompleted) {
    const unblockedRes = await db.query(
      `      SELECT t.id, t.title, t.backlog_order, t.assigned_to,
             u.full_name AS assigned_to_name
       FROM work_item_links l
       JOIN work_items t ON t.id = l.target_item_id
       LEFT JOIN users u ON u.id = t.assigned_to
       WHERE l.source_item_id = $1
         AND l.link_type = $2
         AND t.project_id = $3
         AND NOT EXISTS (
           SELECT 1
           FROM work_item_links l2
           JOIN work_items other_blk ON other_blk.id = l2.source_item_id
           WHERE l2.target_item_id = t.id
             AND l2.link_type = $2
             AND other_blk.state NOT IN ('RESOLVED', 'CLOSED')
         )
       ORDER BY t.backlog_order ASC`,
      [itemId, WorkItemLinkType.BLOCKS, projectId]
    );
    unblockedItems = unblockedRes.rows;
    for (const item of unblockedItems) {
      if (!item.assigned_to) continue;
      await createNotification({
        companyId,
        projectId,
        userId: item.assigned_to,
        actorId: req.user?.sub,
        type: 'DEPENDENCY_UNBLOCKED',
        title: 'Tarea desbloqueada',
        message: `Se completó #${prev.backlog_order}; ya puedes continuar con #${item.backlog_order} ${item.title}.`,
        entityType: 'WORK_ITEM',
        entityId: item.id,
      });
    }
  }

  let autoAssignedItems: AutoAssignResultItem[] = [];
  let suggestedItems: AutoAssignResultItem[] = [];
  if (transition.isNowCompleted && !transition.wasCompleted && assigneeForAutoAssign) {
    try {
      const evalRes = await evaluateAndAssignNextTasks(companyId, assigneeForAutoAssign);
      autoAssignedItems = evalRes.auto_assigned_items;
      suggestedItems = evalRes.suggested_items;
      for (const item of autoAssignedItems) {
        await createNotification({
          companyId,
          projectId,
          userId: assigneeForAutoAssign,
          actorId: req.user?.sub,
          type: 'AUTO_ASSIGNED',
          title: 'Tarea asignada automáticamente',
          message: `Se te asignó #${item.backlog_order} ${item.title}.`,
          entityType: 'WORK_ITEM',
          entityId: item.id,
        });
      }
      for (const item of suggestedItems) {
        await createNotification({
          companyId,
          projectId,
          userId: assigneeForAutoAssign,
          actorId: req.user?.sub,
          type: 'AUTO_ASSIGN_SUGGESTED',
          title: 'Nueva sugerencia de Auto-Assign',
          message: `Revisa la sugerencia para #${item.backlog_order} ${item.title}.`,
          entityType: 'WORK_ITEM',
          entityId: item.id,
        });
      }
    } catch (err) {
      console.error('Auto-assign evaluation error:', err);
    }
  }

  await logAudit(db, req, {
    action: transition.wasForceUnblocked ? 'WORK_ITEM_FORCE_UNBLOCKED' : 'WORK_ITEM_STATE_CHANGED',
    entityType: 'WORK_ITEM',
    entityId: itemId,
    severity: transition.wasForceUnblocked ? AuditSeverity.CRITICAL : AuditSeverity.INFO,
    before: { state: prev.state, reason: prev.reason, started_at: prev.started_at },
    after: { state: nextState, reason: transition.nextReason, started_at: transition.startedAt },
    metadata: {
      entity_label: `${prev.type} #${prev.backlog_order}: ${prev.title}`,
      forced: transition.wasForceUnblocked,
    },
  });

  if (transition.isNowCompleted && !transition.wasCompleted) {
    void onWorkItemResolved(companyId, projectId, itemId);
  }

  return { unblockedItems, autoAssignedItems, suggestedItems };
}

export async function updateWorkItem(req: Request, res: Response) {
  const { companyId, projectId, itemId } = req.params;
  const body = req.body;

  if (body.parent_id === itemId) {
    return res.status(400).json({ message: 'Un Work Item no puede ser padre de sí mismo.' });
  }

  const relError = await validateProjectRelations(companyId, projectId, body);
  if (relError) return res.status(400).json({ message: relError });

  const existingRes = await db.query(
    `SELECT state, reason, started_at, completed_at, assigned_to, title, type, backlog_order
     FROM work_items
     WHERE id = $1 AND project_id = $2 AND company_id = $3`,
    [itemId, projectId, companyId]
  );
  if (existingRes.rows.length === 0) {
    return res.status(404).json({ message: 'Work Item no encontrado en este proyecto.' });
  }
  const prev: WorkItemPrevSnapshot = existingRes.rows[0];
  let nextReason = body.reason;
  let startedAt = prev.started_at;
  let completedAt = prev.completed_at;
  let transition: Extract<PreparedTransition, { blocked: false }> | null = null;
  const stateChanged = Boolean(body.state && body.state !== prev.state);

  if (stateChanged) {
    const prep = await prepareStateTransition(
      req,
      companyId,
      projectId,
      itemId,
      prev,
      body.state,
      body.reason,
      body.force
    );
    if (prep.blocked) {
      return res.status(409).json({ message: prep.message, blockers: prep.blockers });
    }
    transition = prep;
    nextReason = prep.nextReason;
    startedAt = prep.startedAt;
    completedAt = prep.completedAt;
  }

  const { rows } = await db.query(
    `UPDATE work_items
     SET type = COALESCE($1, type),
         title = COALESCE($2, title),
         description = CASE WHEN $3::boolean THEN $4 ELSE description END,
         state = COALESCE($5, state),
         reason = COALESCE($6, reason),
         priority = COALESCE($7, priority),
         parent_id = CASE WHEN $8::boolean THEN $9 ELSE parent_id END,
         area_path_id = CASE WHEN $10::boolean THEN $11 ELSE area_path_id END,
         sprint_id = CASE WHEN $12::boolean THEN $13 ELSE sprint_id END,
         backlog_id = CASE WHEN $14::boolean THEN $15 ELSE backlog_id END,
         assigned_to = CASE WHEN $16::boolean THEN $17 ELSE assigned_to END,
         story_points = CASE WHEN $18::boolean THEN $19 ELSE story_points END,
         effort = CASE WHEN $20::boolean THEN $21 ELSE effort END,
         estimated_hours = CASE WHEN $22::boolean THEN $23 ELSE estimated_hours END,
         remaining_hours = CASE WHEN $24::boolean THEN $25 ELSE remaining_hours END,
         tags = COALESCE($26, tags),
         started_at = $27,
         completed_at = $28,
         updated_at = NOW()
     WHERE id = $29 AND project_id = $30 AND company_id = $31
     RETURNING id, company_id, project_id, parent_id, area_path_id, sprint_id, backlog_id, assigned_to,
               created_by, type, title, description, state, reason, priority,
               story_points::float AS story_points, effort::float AS effort,
               estimated_hours::float AS estimated_hours, remaining_hours::float AS remaining_hours,
               backlog_order, tags, started_at, completed_at, created_at, updated_at`,
    [
      body.type ?? null,
      body.title ?? null,
      body.description !== undefined,
      body.description ?? null,
      body.state ?? null,
      nextReason ?? null,
      body.priority ?? null,
      body.parent_id !== undefined,
      body.parent_id ?? null,
      body.area_path_id !== undefined,
      body.area_path_id ?? null,
      body.sprint_id !== undefined,
      body.sprint_id ?? null,
      body.backlog_id !== undefined,
      body.backlog_id ?? null,
      body.assigned_to !== undefined,
      body.assigned_to ?? null,
      body.story_points !== undefined,
      body.story_points ?? null,
      body.effort !== undefined,
      body.effort ?? null,
      body.estimated_hours !== undefined,
      body.estimated_hours ?? null,
      body.remaining_hours !== undefined,
      body.remaining_hours ?? null,
      body.tags ?? null,
      startedAt,
      completedAt,
      itemId,
      projectId,
      companyId,
    ]
  );

  if (stateChanged && transition) {
    const assigneeForAuto = body.assigned_to !== undefined ? body.assigned_to : prev.assigned_to;
    const { unblockedItems, autoAssignedItems, suggestedItems } = await finalizeStateTransition(
      req,
      companyId,
      projectId,
      itemId,
      prev,
      body.state,
      assigneeForAuto,
      transition
    );
    return res.json({
      message: 'Work Item actualizado correctamente.',
      data: {
        ...rows[0],
        unblocked_items: unblockedItems,
        auto_assigned_items: autoAssignedItems,
        suggested_items: suggestedItems,
      },
      unblocked_items: unblockedItems,
      auto_assigned_items: autoAssignedItems,
      suggested_items: suggestedItems,
    });
  }

  return res.json({ message: 'Work Item actualizado correctamente.', data: rows[0] });
}

export async function updateWorkItemState(req: Request, res: Response) {
  const { companyId, projectId, itemId } = req.params;
  const { state, reason, force } = req.body as {
    state: WorkItemState;
    reason?: string;
    force?: boolean;
  };

  const prevRes = await db.query(
    `SELECT state, reason, started_at, completed_at, assigned_to, title, type, backlog_order FROM work_items
     WHERE id = $1 AND project_id = $2 AND company_id = $3`,
    [itemId, projectId, companyId]
  );
  if (prevRes.rows.length === 0) {
    return res.status(404).json({ message: 'Work Item no encontrado en este proyecto.' });
  }
  const prev: WorkItemPrevSnapshot = prevRes.rows[0];

  const prep = await prepareStateTransition(
    req,
    companyId,
    projectId,
    itemId,
    prev,
    state,
    reason,
    force
  );
  if (prep.blocked) {
    return res.status(409).json({ message: prep.message, blockers: prep.blockers });
  }

  const { rows } = await db.query(
    `UPDATE work_items
     SET state = $1, reason = $2, started_at = $3, completed_at = $4, updated_at = NOW()
     WHERE id = $5 AND project_id = $6 AND company_id = $7
     RETURNING id, state, reason, started_at, completed_at, updated_at`,
    [state, prep.nextReason, prep.startedAt, prep.completedAt, itemId, projectId, companyId]
  );

  const { unblockedItems, autoAssignedItems, suggestedItems } = await finalizeStateTransition(
    req,
    companyId,
    projectId,
    itemId,
    prev,
    state,
    prev.assigned_to,
    prep
  );

  return res.json({
    message: 'Estado actualizado.',
    data: {
      ...rows[0],
      unblocked_items: unblockedItems,
      auto_assigned_items: autoAssignedItems,
      suggested_items: suggestedItems,
    },
    unblocked_items: unblockedItems,
    auto_assigned_items: autoAssignedItems,
    suggested_items: suggestedItems,
  });
}

export async function getWorkItemDetail(req: Request, res: Response) {
  const { companyId, projectId, itemId } = req.params;
  const { rows } = await db.query(
    `SELECT wi.id, wi.company_id, wi.project_id, wi.parent_id, wi.area_path_id, wi.sprint_id,
            wi.backlog_id, wi.assigned_to, wi.created_by, wi.type, wi.title, wi.description,
            wi.state, wi.reason, wi.priority, wi.story_points::float AS story_points,
            wi.effort::float AS effort, wi.estimated_hours::float AS estimated_hours,
            wi.remaining_hours::float AS remaining_hours, wi.backlog_order, wi.tags,
            wi.is_waiting_client, wi.waiting_client_reason, wi.waiting_client_since, wi.total_paused_seconds,
            wi.started_at, wi.completed_at, wi.assigned_by_system, wi.auto_assigned_at,
            wi.created_at, wi.updated_at,
            ap.full_path AS area_path,
            s.name AS sprint_name,
            b.name AS backlog_name,
            u.full_name AS assignee_name,
            u.email AS assignee_email,
            (
              SELECT COUNT(*)::int
              FROM work_item_links l
              JOIN work_items blk ON blk.id = l.source_item_id
              WHERE l.target_item_id = wi.id
                AND l.link_type = 'BLOCKS'
                AND blk.state NOT IN ('RESOLVED', 'CLOSED')
            ) AS blocked_by_count,
            (
              SELECT COUNT(*)::int
              FROM work_item_links l
              WHERE l.source_item_id = wi.id
                AND l.link_type = 'BLOCKS'
            ) AS blocking_count,
            EXISTS (
              SELECT 1
              FROM work_item_links l
              JOIN work_items blk ON blk.id = l.source_item_id
              WHERE l.target_item_id = wi.id
                AND l.link_type = 'BLOCKS'
                AND blk.state NOT IN ('RESOLVED', 'CLOSED')
            ) AS is_blocked,
            COALESCE((
              SELECT json_agg(
                json_build_object(
                  'id', blk.id,
                  'title', blk.title,
                  'state', blk.state,
                  'backlog_order', blk.backlog_order,
                  'assigned_to_name', bu.full_name
                ) ORDER BY blk.backlog_order ASC
              )
              FROM work_item_links l
              JOIN work_items blk ON blk.id = l.source_item_id
              LEFT JOIN users bu ON bu.id = blk.assigned_to
              WHERE l.target_item_id = wi.id
                AND l.link_type = 'BLOCKS'
                AND blk.state NOT IN ('RESOLVED', 'CLOSED')
            ), '[]'::json) AS blockers,
            cu.full_name AS creator_name
     FROM work_items wi
     LEFT JOIN area_paths ap ON ap.id = wi.area_path_id
     LEFT JOIN sprints s ON s.id = wi.sprint_id
     LEFT JOIN backlogs b ON b.id = wi.backlog_id
     LEFT JOIN users u ON u.id = wi.assigned_to
     LEFT JOIN users cu ON cu.id = wi.created_by
     WHERE wi.id = $1 AND wi.project_id = $2 AND wi.company_id = $3`,
    [itemId, projectId, companyId]
  );

  if (rows.length === 0) {
    return res.status(404).json({ message: 'Work Item no encontrado.' });
  }

  const [commentsRes, linksRes, blockedByRes, blockingRes] = await Promise.all([
    db.query(
      `SELECT c.id, c.work_item_id, c.user_id, c.content, c.created_at,
              u.full_name AS author_name, u.email AS author_email
       FROM work_item_comments c
       JOIN users u ON u.id = c.user_id
       WHERE c.work_item_id = $1
       ORDER BY c.created_at ASC`,
      [itemId]
    ),
    db.query(
      `SELECT l.id, l.link_type, l.created_at,
              wi.id AS related_id, wi.type AS related_type, wi.title AS related_title,
              wi.state AS related_state, wi.backlog_order AS related_order
       FROM work_item_links l
       JOIN work_items wi ON wi.id = l.target_item_id
       WHERE l.source_item_id = $1 AND wi.project_id = $2 AND l.link_type <> 'BLOCKS'
       UNION ALL
       SELECT l.id,
              CASE l.link_type WHEN 'PARENT' THEN 'CHILD' WHEN 'CHILD' THEN 'PARENT' ELSE 'RELATED' END AS link_type,
              l.created_at,
              wi.id AS related_id, wi.type AS related_type, wi.title AS related_title,
              wi.state AS related_state, wi.backlog_order AS related_order
       FROM work_item_links l
       JOIN work_items wi ON wi.id = l.source_item_id
       WHERE l.target_item_id = $1 AND wi.project_id = $2 AND l.link_type <> 'BLOCKS'
       ORDER BY created_at DESC`,
      [itemId, projectId]
    ),
    db.query(
      `SELECT l.id AS link_id, wi.id, wi.backlog_order, wi.type, wi.title, wi.state,
              wi.assigned_to AS assignee_id,
              u.full_name AS assignee_name
       FROM work_item_links l
       JOIN work_items wi ON wi.id = l.source_item_id
       LEFT JOIN users u ON u.id = wi.assigned_to
       WHERE l.target_item_id = $1 AND l.link_type = 'BLOCKS' AND wi.project_id = $2
       ORDER BY l.created_at DESC`,
      [itemId, projectId]
    ),
    db.query(
      `SELECT l.id AS link_id, wi.id, wi.backlog_order, wi.type, wi.title, wi.state,
              u.full_name AS assignee_name
       FROM work_item_links l
       JOIN work_items wi ON wi.id = l.target_item_id
       LEFT JOIN users u ON u.id = wi.assigned_to
       WHERE l.source_item_id = $1 AND l.link_type = 'BLOCKS' AND wi.project_id = $2
       ORDER BY l.created_at DESC`,
      [itemId, projectId]
    ),
  ]);

  return res.json({
    data: {
      ...rows[0],
      comments: commentsRes.rows,
      related_items: linksRes.rows,
      blocked_by: blockedByRes.rows,
      blocking: blockingRes.rows,
    },
  });
}

export async function addWorkItemComment(req: Request, res: Response) {
  const { companyId, projectId, itemId } = req.params;
  const userId = req.user!.sub;
  const { content } = req.body as { content: string };

  const check = await db.query(
    `SELECT 1 FROM work_items WHERE id = $1 AND project_id = $2 AND company_id = $3`,
    [itemId, projectId, companyId]
  );
  if (check.rows.length === 0) {
    return res.status(404).json({ message: 'Work Item no encontrado.' });
  }

  const { rows } = await db.query(
    `INSERT INTO work_item_comments (work_item_id, user_id, content)
     VALUES ($1, $2, $3)
     RETURNING id, work_item_id, user_id, content, created_at`,
    [itemId, userId, content]
  );

  const [author, item, projectUsers] = await Promise.all([
    db.query(`SELECT full_name, email FROM users WHERE id = $1`, [userId]),
    db.query(`SELECT title, backlog_order FROM work_items WHERE id=$1`, [itemId]),
    db.query(
      `SELECT DISTINCT u.id, u.full_name, u.email
       FROM users u
       WHERE (u.company_id = $1 OR u.id = (SELECT owner_id FROM companies WHERE id=$1))
         AND u.status = 'ACTIVE' AND u.id <> $2
         AND (
           EXISTS (
             SELECT 1 FROM user_role_assignments ura
             WHERE ura.user_id = u.id AND ura.resource_type = 'PROJECT' AND ura.resource_id = $3
           )
           OR EXISTS (
             SELECT 1 FROM team_members tm JOIN teams t ON t.id = tm.team_id
             WHERE tm.user_id = u.id AND t.project_id = $3
           )
           OR u.id = (SELECT owner_id FROM companies WHERE id = $1)
         )`,
      [companyId, userId, projectId]
    ),
  ]);
  const loweredContent = content.toLocaleLowerCase();
  const mentionedUsers = projectUsers.rows.filter((member) => {
    const nameMention = `@${String(member.full_name || '').toLocaleLowerCase()}`;
    const emailMention = `@${String(member.email || '').toLocaleLowerCase()}`;
    return (
      (member.full_name && loweredContent.includes(nameMention)) ||
      (member.email && loweredContent.includes(emailMention))
    );
  });
  for (const mentioned of mentionedUsers) {
    await createNotification({
      companyId,
      projectId,
      userId: mentioned.id,
      actorId: userId,
      type: 'MENTION',
      title: 'Te mencionaron en un comentario',
      message: `Te mencionaron en #${item.rows[0]?.backlog_order} ${item.rows[0]?.title || 'un Work Item'}.`,
      entityType: 'WORK_ITEM',
      entityId: itemId,
    });
  }
  return res.status(201).json({
    message: 'Comentario agregado.',
    data: {
      ...rows[0],
      author_name: author.rows[0]?.full_name || 'Usuario',
      author_email: author.rows[0]?.email || '',
    },
  });
}

export async function addWorkItemLink(req: Request, res: Response) {
  const { companyId, projectId, itemId } = req.params;
  const { target_item_id, link_type } = req.body as {
    target_item_id: string;
    link_type: WorkItemLinkType;
  };

  if (target_item_id === itemId) {
    return res.status(400).json({ message: 'No puedes vincular un ítem consigo mismo.' });
  }

  const check = await db.query(
    `SELECT id FROM work_items
     WHERE id = ANY($1::uuid[]) AND project_id = $2 AND company_id = $3`,
    [[itemId, target_item_id], projectId, companyId]
  );
  if (check.rows.length !== 2) {
    return res.status(404).json({ message: 'Ambas tareas deben pertenecer a este proyecto.' });
  }

  if (link_type === WorkItemLinkType.BLOCKS) {
    const cycle = await wouldCreateCycle(itemId, target_item_id, projectId);
    if (cycle) {
      return res.status(400).json({ message: 'Esta dependencia crea un bloqueo circular.' });
    }
  }

  try {
    const { rows } = await db.query(
      `INSERT INTO work_item_links (source_item_id, target_item_id, link_type)
       VALUES ($1, $2, $3)
       RETURNING id, source_item_id, target_item_id, link_type, created_at`,
      [itemId, target_item_id, link_type]
    );
    return res.status(201).json({ message: 'Vínculo agregado.', data: rows[0] });
  } catch (err: any) {
    if (err?.code === '23505') {
      return res.status(409).json({ message: 'Ese vínculo ya existe.' });
    }
    throw err;
  }
}

export async function removeWorkItemLink(req: Request, res: Response) {
  const { companyId, projectId, itemId, linkId } = req.params;
  const { rowCount } = await db.query(
    `DELETE FROM work_item_links l
     USING work_items wi
     WHERE l.id = $1
       AND (l.source_item_id = $2 OR l.target_item_id = $2)
       AND wi.id = $2
       AND wi.project_id = $3
       AND wi.company_id = $4`,
    [linkId, itemId, projectId, companyId]
  );
  if (!rowCount) return res.status(404).json({ message: 'Vínculo no encontrado.' });
  return res.json({ message: 'Vínculo eliminado.' });
}

export async function updateWaitingClient(req: Request, res: Response) {
  const { companyId, projectId, itemId } = req.params;
  const { is_waiting_client, reason } = req.body as { is_waiting_client: boolean; reason?: string };
  const client = await db.connect();
  let prev: {
    title: string;
    assigned_to: string | null;
    is_waiting_client: boolean;
    waiting_client_reason: string | null;
    waiting_client_since: Date | null;
    total_paused_seconds: string | number;
  };
  let paused = 0;
  let changed = false;
  let stateChanged = false;
  try {
    await client.query('BEGIN');
    const prevRes = await client.query(
      `SELECT id, title, assigned_to, is_waiting_client, waiting_client_reason,
              waiting_client_since, total_paused_seconds
       FROM work_items WHERE id=$1 AND project_id=$2 AND company_id=$3
       FOR UPDATE`,
      [itemId, projectId, companyId]
    );
    if (!prevRes.rows.length) {
      await client.query('ROLLBACK');
      return res.status(404).json({ message: 'Work Item no encontrado.' });
    }
    prev = prevRes.rows[0];
    stateChanged = prev.is_waiting_client !== is_waiting_client;
    changed =
      stateChanged ||
      (is_waiting_client && (prev.waiting_client_reason || null) !== (reason?.trim() || null));

    if (is_waiting_client && !prev.is_waiting_client) {
      await client.query(
        `UPDATE work_items
         SET is_waiting_client=TRUE, waiting_client_reason=$1, waiting_client_since=NOW(), updated_at=NOW()
         WHERE id=$2`,
        [reason?.trim() || null, itemId]
      );
    } else if (!is_waiting_client && prev.is_waiting_client) {
      await client.query(
        `UPDATE work_items
         SET is_waiting_client=FALSE, waiting_client_reason=NULL, waiting_client_since=NULL,
             total_paused_seconds=total_paused_seconds + CASE
               WHEN waiting_client_since IS NULL THEN 0
               ELSE GREATEST(0, FLOOR(EXTRACT(EPOCH FROM (NOW()-waiting_client_since)))::bigint)
             END,
             updated_at=NOW()
         WHERE id=$1`,
        [itemId]
      );
    } else if (is_waiting_client && changed) {
      await client.query(
        `UPDATE work_items SET waiting_client_reason=$1, updated_at=NOW() WHERE id=$2`,
        [reason?.trim() || null, itemId]
      );
    }
    const current = await client.query(
      `SELECT total_paused_seconds FROM work_items WHERE id=$1`,
      [itemId]
    );
    paused = Number(current.rows[0]?.total_paused_seconds || 0);
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
  if (changed) {
  await logAudit(db, req, {
    companyId, projectId, action: 'WORK_ITEM_WAITING_CLIENT_CHANGED',
    entityType: 'WORK_ITEM', entityId: itemId,
    before: { is_waiting_client: prev.is_waiting_client, waiting_client_reason: prev.waiting_client_reason },
    after: { is_waiting_client, waiting_client_reason: reason?.trim() || null },
  });
  if (stateChanged && prev.assigned_to && prev.assigned_to !== req.user!.sub) {
    await createNotification({
      companyId, projectId, userId: prev.assigned_to,
      actorId: req.user!.sub,
      type: 'WAITING_CLIENT_CHANGED',
      title: is_waiting_client ? 'Tarea esperando al cliente' : 'Tarea reactivada',
      message: is_waiting_client ? `${prev.title} quedó a la espera del cliente.` : `${prev.title} salió de la espera del cliente.`,
      entityType: 'WORK_ITEM', entityId: itemId,
    });
  }
  }
  return res.json({ message: 'Estado WAITING_CLIENT actualizado.', data: { is_waiting_client, reason: reason?.trim() || null, total_paused_seconds: paused } });
}

export async function assignWorkItem(req: Request, res: Response) {
  const { companyId, projectId, itemId } = req.params;
  const { assigned_to } = req.body as { assigned_to: string | null };
  const previous = await db.query(
    `SELECT assigned_to, title FROM work_items WHERE id=$1 AND project_id=$2 AND company_id=$3`,
    [itemId, projectId, companyId]
  );
  if (!previous.rows.length) {
    return res.status(404).json({ message: 'Work Item no encontrado en este proyecto.' });
  }

  if (assigned_to && assigned_to !== previous.rows[0].assigned_to) {
    const ok = await validateAssigneeInProject(assigned_to, companyId, projectId);
    if (!ok) {
      return res.status(400).json({
        message: 'El usuario seleccionado no es miembro de este proyecto.',
      });
    }
  }

  const { rows } = await db.query(
    `UPDATE work_items
     SET assigned_to = $1, updated_at = NOW()
     WHERE id = $2 AND project_id = $3 AND company_id = $4
     RETURNING id, assigned_to, updated_at`,
    [assigned_to, itemId, projectId, companyId]
  );

  if (rows.length === 0) {
    return res.status(404).json({ message: 'Work Item no encontrado en este proyecto.' });
  }
  if (assigned_to && assigned_to !== previous.rows[0].assigned_to) {
    await createNotification({
      companyId, projectId, userId: assigned_to, actorId: req.user!.sub, type: 'WORK_ITEM_ASSIGNED',
      title: 'Nueva tarea asignada',
      message: `Se te asignó ${previous.rows[0].title}.`,
      entityType: 'WORK_ITEM', entityId: itemId,
    });
  }

  return res.json({ message: 'Asignación actualizada.', data: rows[0] });
}

export async function reorderBacklog(req: Request, res: Response) {
  const { companyId, projectId } = req.params;
  const { items } = req.body as {
    items: { id: string; backlog_order: number; sprint_id?: string | null }[];
  };

  const client = await db.connect();
  try {
    await client.query('BEGIN');
    for (const item of items) {
      if (item.sprint_id !== undefined && item.sprint_id !== null) {
        const sCheck = await client.query(
          `SELECT 1 FROM sprints WHERE id = $1 AND project_id = $2`,
          [item.sprint_id, projectId]
        );
        if (sCheck.rows.length === 0) {
          await client.query('ROLLBACK');
          return res.status(400).json({ message: 'Uno de los sprints no pertenece a este proyecto.' });
        }
      }
      await client.query(
        `UPDATE work_items
         SET backlog_order = $1,
             sprint_id = CASE WHEN $2::boolean THEN $3 ELSE sprint_id END,
             updated_at = NOW()
         WHERE id = $4 AND project_id = $5 AND company_id = $6`,
        [
          item.backlog_order,
          item.sprint_id !== undefined,
          item.sprint_id ?? null,
          item.id,
          projectId,
          companyId,
        ]
      );
    }
    await client.query('COMMIT');
    return res.json({ message: 'Backlog reordenado correctamente.' });
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

export async function deleteWorkItem(req: Request, res: Response) {
  const { companyId, projectId, itemId } = req.params;
  const { rowCount } = await db.query(
    `DELETE FROM work_items WHERE id = $1 AND project_id = $2 AND company_id = $3`,
    [itemId, projectId, companyId]
  );

  if (!rowCount) {
    return res.status(404).json({ message: 'Work Item no encontrado en este proyecto.' });
  }

  return res.json({ message: 'Work Item eliminado correctamente.' });
}

export async function bulkCreateWorkItems(req: Request, res: Response) {
  const { companyId, projectId } = req.params;
  const parsed = bulkCreateWorkItemsSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({
      message: 'Datos para creación masiva inválidos.',
      errors: parsed.error.flatten().fieldErrors,
    });
  }
  const input = parsed.data;
  const assignedIds = [...new Set(input.items.map((item) => item.assigned_to).filter((id): id is string => !!id))];

  if (input.backlog_id) {
    const check = await db.query(`SELECT 1 FROM backlogs WHERE id = $1 AND project_id = $2`, [input.backlog_id, projectId]);
    if (!check.rows.length) return res.status(400).json({ message: 'El Backlog no pertenece al proyecto.' });
  }
  if (input.sprint_id) {
    const check = await db.query(`SELECT 1 FROM sprints WHERE id = $1 AND project_id = $2`, [input.sprint_id, projectId]);
    if (!check.rows.length) return res.status(400).json({ message: 'El Sprint no pertenece al proyecto.' });
  }
  if (input.area_path_id) {
    const check = await db.query(`SELECT 1 FROM area_paths WHERE id = $1 AND project_id = $2`, [input.area_path_id, projectId]);
    if (!check.rows.length) return res.status(400).json({ message: 'El Area Path no pertenece al proyecto.' });
  }
  if (assignedIds.length) {
    const valid = await db.query(
      `SELECT u.id FROM users u
       WHERE u.id = ANY($1::uuid[]) AND u.status = 'ACTIVE'
         AND (
           (u.account_type = 'OWNER' AND u.id = (SELECT owner_id FROM companies WHERE id = $2))
           OR EXISTS (
             SELECT 1 FROM user_role_assignments ura
             WHERE ura.user_id = u.id AND ura.resource_type = 'PROJECT' AND ura.resource_id = $3
           )
           OR EXISTS (
             SELECT 1 FROM team_members tm JOIN teams t ON t.id = tm.team_id
             WHERE tm.user_id = u.id AND t.project_id = $3
           )
         )`,
      [assignedIds, companyId, projectId]
    );
    if (valid.rows.length !== assignedIds.length) {
      return res.status(400).json({ message: 'Un asignado no pertenece al proyecto.' });
    }
  }

  const client = await db.connect();
  try {
    await client.query('BEGIN');
    const projectLock = await client.query(`SELECT id FROM projects WHERE id = $1 AND company_id = $2 FOR UPDATE`, [projectId, companyId]);
    if (!projectLock.rows.length) {
      await client.query('ROLLBACK');
      return res.status(404).json({ message: 'Proyecto no encontrado.' });
    }
    const orderRes = await client.query(
      `SELECT COALESCE(MAX(backlog_order), 0)::int + 1 AS next_order FROM work_items WHERE project_id = $1`,
      [projectId]
    );
    let order = Number(orderRes.rows[0].next_order);
    const values: unknown[] = [];
    const tuples = input.items.map((item) => {
      const row = [
        companyId, projectId, null, input.area_path_id || null, input.sprint_id || null,
        input.backlog_id || null, item.assigned_to || null, req.user!.sub,
        item.type || input.default_type, item.title, item.description || null,
        WorkItemState.NEW, 'New', item.priority ?? input.default_priority,
        item.story_points ?? null, null, item.estimated_hours ?? null,
        item.estimated_hours ?? null, order++, [], null, null,
      ];
      const placeholders = row.map((value) => {
        values.push(value);
        const index = values.length;
        return index === 20 ? `$${index}::text[]` : `$${index}`;
      });
      return `(${placeholders.join(',')})`;
    });
    const { rows } = await client.query(
      `INSERT INTO work_items (
        company_id, project_id, parent_id, area_path_id, sprint_id, backlog_id, assigned_to, created_by,
        type, title, description, state, reason, priority, story_points, effort, estimated_hours,
        remaining_hours, backlog_order, tags, started_at, completed_at
      ) VALUES ${tuples.join(',')}
      RETURNING id, type, title, state, priority, story_points::float AS story_points, backlog_order`,
      values
    );
    await client.query('COMMIT');
    await logAudit(db, req, {
      action: 'WORK_ITEMS_BULK_CREATED',
      entityType: 'WORK_ITEM',
      companyId,
      projectId,
      after: { count: rows.length, ids: rows.map((row) => row.id) },
      metadata: { count: rows.length },
    });
    return res.status(201).json({ message: `${rows.length} tareas creadas.`, data: rows });
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

export async function moveBacklogItemsToSprint(req: Request, res: Response) {
  const { companyId, projectId, backlogId } = req.params;
  const parsed = moveBacklogToSprintSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({
      message: 'Datos para planificar el Sprint inválidos.',
      errors: parsed.error.flatten().fieldErrors,
    });
  }
  const input = parsed.data;
  if (input.new_sprint && input.new_sprint.end_date < input.new_sprint.start_date) {
    return res.status(400).json({ message: 'La fecha de fin no puede ser anterior a la de inicio.' });
  }
  const participantIds = [...new Set(input.participant_ids)];
  const client = await db.connect();
  try {
    await client.query('BEGIN');
    if (backlogId) {
      const backlog = await client.query(
        `SELECT id FROM backlogs WHERE id = $1 AND project_id = $2 FOR SHARE`,
        [backlogId, projectId]
      );
      if (!backlog.rows.length) {
        await client.query('ROLLBACK');
        return res.status(404).json({ message: 'Backlog no encontrado en este proyecto.' });
      }
    }
    const items = backlogId
      ? await client.query(
          `SELECT id, assigned_to FROM work_items
           WHERE id = ANY($1::uuid[]) AND company_id = $2 AND project_id = $3 AND backlog_id = $4
           FOR UPDATE`,
          [input.item_ids, companyId, projectId, backlogId]
        )
      : await client.query(
          `SELECT id, assigned_to FROM work_items
           WHERE id = ANY($1::uuid[]) AND company_id = $2 AND project_id = $3
           FOR UPDATE`,
          [input.item_ids, companyId, projectId]
        );
    if (items.rows.length !== input.item_ids.length) {
      await client.query('ROLLBACK');
      return res.status(400).json({
        message: backlogId
          ? 'Una o más tareas no pertenecen a este Backlog.'
          : 'Una o más tareas no pertenecen a este proyecto.',
      });
    }

    if (participantIds.length) {
      const valid = await client.query(
        `SELECT u.id FROM users u
         WHERE u.id = ANY($1::uuid[]) AND u.status = 'ACTIVE' AND u.company_id = $2
           AND (
             EXISTS (SELECT 1 FROM user_role_assignments ura
                     WHERE ura.user_id = u.id AND ura.resource_type = 'PROJECT' AND ura.resource_id = $3)
             OR EXISTS (SELECT 1 FROM team_members tm JOIN teams t ON t.id = tm.team_id
                        WHERE tm.user_id = u.id AND t.project_id = $3)
           )
         UNION
         SELECT owner_id FROM companies WHERE id = $2 AND owner_id = ANY($1::uuid[])`,
        [participantIds, companyId, projectId]
      );
      if (valid.rows.length !== participantIds.length) {
        await client.query('ROLLBACK');
        return res.status(400).json({ message: 'Todos los participantes deben ser miembros activos del proyecto.' });
      }
    }

    let sprintId = input.sprint_id;
    if (input.new_sprint) {
      const created = await client.query(
        `INSERT INTO sprints (project_id, name, goal, start_date, end_date, status)
         VALUES ($1,$2,$3,$4,$5,'PLANNED') RETURNING id`,
        [projectId, input.new_sprint.name, input.new_sprint.goal || null, input.new_sprint.start_date, input.new_sprint.end_date]
      );
      sprintId = created.rows[0].id;
    } else {
      const target = await client.query(
        `SELECT id FROM sprints WHERE id = $1 AND project_id = $2 AND status IN ('PLANNED','ACTIVE')`,
        [sprintId, projectId]
      );
      if (!target.rows.length) {
        await client.query('ROLLBACK');
        return res.status(400).json({ message: 'El Sprint destino debe estar planificado o activo en este proyecto.' });
      }
    }

    const assigneeMap = items.rows.map((item, index) => {
      if (input.assignment_strategy === 'UNASSIGNED') return null;
      if (input.assignment_strategy === 'ROUND_ROBIN') {
        return participantIds.length ? participantIds[index % participantIds.length] : null;
      }
      return item.assigned_to;
    });
    if (input.assignment_strategy === 'ROUND_ROBIN' && participantIds.length === 0) {
      await client.query('ROLLBACK');
      return res.status(400).json({ message: 'Selecciona participantes para repartir las tareas.' });
    }
    await client.query(
      `UPDATE work_items wi
       SET sprint_id = $1,
           assigned_to = mapping.assigned_to,
           updated_at = NOW()
       FROM unnest($2::uuid[], $3::uuid[]) AS mapping(id, assigned_to)
       WHERE wi.id = mapping.id AND wi.company_id = $4 AND wi.project_id = $5`,
      [sprintId, input.item_ids, assigneeMap, companyId, projectId]
    );

    await client.query(`DELETE FROM sprint_participants WHERE sprint_id = $1`, [sprintId]);
    if (participantIds.length) {
      await client.query(
        `INSERT INTO sprint_participants (sprint_id, user_id)
         SELECT $1, unnest($2::uuid[]) ON CONFLICT DO NOTHING`,
        [sprintId, participantIds]
      );
    }
    await client.query('COMMIT');
    await logAudit(db, req, {
      action: 'SPRINT_PLANNED_FROM_BACKLOG',
      entityType: 'SPRINT',
      entityId: sprintId,
      companyId,
      projectId,
      after: {
        item_ids: input.item_ids,
        participant_ids: participantIds,
        assignment_strategy: input.assignment_strategy,
      },
    });
    for (const participantId of participantIds) {
      await createNotification({
        companyId,
        projectId,
        userId: participantId,
        actorId: req.user!.sub,
        type: 'WORK_ITEM_ASSIGNED',
        title: 'Te agregaron a un Sprint',
        message: `Se planificaron ${input.item_ids.length} tarea(s) en un Sprint.`,
        entityType: 'SPRINT',
        entityId: sprintId,
      });
    }
    return res.json({ message: 'Tareas asignadas al Sprint correctamente.', data: { sprint_id: sprintId, item_count: input.item_ids.length } });
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}
