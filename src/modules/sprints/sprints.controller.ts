import { Request, Response } from 'express';
import { db } from '../../config/db';
import { AuditSeverity, SprintStatus } from '../../constants/enums';
import { logAudit } from '../../utils/auditLogger';
import { addSprintItemsSchema, completeSprintSchema, updateSprintParticipantsSchema } from './sprints.schemas';
import { createWorkItemSchema } from '../work-items/work-items.schemas';

async function validateAssigneeForSprintItem(
  userId: string | null,
  companyId: string,
  projectId: string
): Promise<string | null> {
  if (!userId) return null;
  const { rows } = await db.query(
    `SELECT 1 FROM users u
     WHERE u.id = $1 AND u.status = 'ACTIVE'
       AND (
         (u.account_type = 'OWNER' AND u.id = (SELECT owner_id FROM companies WHERE id = $2))
         OR EXISTS (SELECT 1 FROM user_role_assignments ura
                    WHERE ura.user_id = u.id AND ura.resource_type = 'PROJECT' AND ura.resource_id = $3)
         OR EXISTS (SELECT 1 FROM team_members tm JOIN teams t ON t.id = tm.team_id
                    WHERE tm.user_id = u.id AND t.project_id = $3)
       )`,
    [userId, companyId, projectId]
  );
  return rows.length ? null : 'El usuario asignado no pertenece a este proyecto.';
}

export async function listSprints(req: Request, res: Response) {
  const { projectId } = req.params;
  const { rows } = await db.query(
    `SELECT s.id, s.project_id, s.name, s.goal,
            to_char(s.start_date, 'YYYY-MM-DD') AS start_date,
            to_char(s.end_date, 'YYYY-MM-DD') AS end_date,
            s.status, s.capacity_points::float AS capacity_points,
            s.capacity_hours::float AS capacity_hours, s.wip_limits,
            s.auto_rollover_incomplete, s.created_at,
            (SELECT COUNT(*)::int FROM work_items wi WHERE wi.sprint_id = s.id) AS work_items_count,
            (SELECT COUNT(*)::int FROM work_items wi WHERE wi.sprint_id = s.id AND wi.state IN ('RESOLVED', 'CLOSED')) AS completed_items_count,
            (SELECT COALESCE(SUM(wi.story_points), 0)::float FROM work_items wi WHERE wi.sprint_id = s.id) AS total_story_points,
            (SELECT COALESCE(SUM(wi.story_points), 0)::float FROM work_items wi WHERE wi.sprint_id = s.id AND wi.state IN ('RESOLVED', 'CLOSED')) AS completed_story_points
     FROM sprints s
     WHERE s.project_id = $1
     ORDER BY
       CASE s.status WHEN 'ACTIVE' THEN 1 WHEN 'PLANNED' THEN 2 ELSE 3 END,
       s.start_date DESC`,
    [projectId]
  );

  return res.json({ data: rows });
}

export async function getSprintDetail(req: Request, res: Response) {
  const { companyId, projectId, sprintId } = req.params;
  const sprintRes = await db.query(
    `SELECT s.id, s.project_id, s.name, s.goal,
            to_char(s.start_date, 'YYYY-MM-DD') AS start_date,
            to_char(s.end_date, 'YYYY-MM-DD') AS end_date,
            s.status, s.capacity_points::float AS capacity_points,
            s.capacity_hours::float AS capacity_hours, s.wip_limits,
            s.auto_rollover_incomplete, s.created_at,
            COUNT(wi.id)::int AS total_items,
            COUNT(wi.id) FILTER (WHERE wi.state IN ('RESOLVED','CLOSED'))::int AS completed_items,
            COALESCE(SUM(wi.story_points), 0)::float AS total_points,
            COALESCE(SUM(wi.story_points) FILTER (WHERE wi.state IN ('RESOLVED','CLOSED')), 0)::float AS completed_points,
            COALESCE(SUM(wi.estimated_hours), 0)::float AS total_hours,
            COALESCE(SUM(wi.remaining_hours), 0)::float AS remaining_hours,
            COUNT(wi.id) FILTER (WHERE EXISTS (
              SELECT 1 FROM work_item_links l
              JOIN work_items blocker ON blocker.id = l.source_item_id
              WHERE l.target_item_id = wi.id AND l.link_type = 'BLOCKS'
                AND blocker.state NOT IN ('RESOLVED','CLOSED')
            ))::int AS blocked_items
     FROM sprints s
     LEFT JOIN work_items wi ON wi.sprint_id = s.id
       AND wi.project_id = s.project_id AND wi.company_id = $1
     WHERE s.id = $2 AND s.project_id = $3
     GROUP BY s.id`,
    [companyId, sprintId, projectId]
  );
  if (!sprintRes.rows.length) return res.status(404).json({ message: 'Sprint no encontrado.' });

  const [itemsRes, participantsRes] = await Promise.all([
    db.query(
      `SELECT wi.id, wi.type, wi.title, wi.state, wi.priority, wi.story_points::float AS story_points,
              wi.estimated_hours::float AS estimated_hours, wi.remaining_hours::float AS remaining_hours,
              wi.assigned_to, u.full_name AS assignee_name, wi.backlog_order,
              EXISTS (
                SELECT 1 FROM work_item_links l
                JOIN work_items blocker ON blocker.id = l.source_item_id
                WHERE l.target_item_id = wi.id AND l.link_type = 'BLOCKS'
                  AND blocker.state NOT IN ('RESOLVED','CLOSED')
              ) AS is_blocked
       FROM work_items wi LEFT JOIN users u ON u.id = wi.assigned_to
       WHERE wi.company_id = $1 AND wi.project_id = $2 AND wi.sprint_id = $3
       ORDER BY wi.backlog_order, wi.created_at`,
      [companyId, projectId, sprintId]
    ),
    db.query(
      `SELECT sp.user_id, u.full_name AS name, u.email, role.name AS role_name,
              COUNT(wi.id)::int AS assigned_count
       FROM sprint_participants sp
       JOIN users u ON u.id = sp.user_id
       LEFT JOIN LATERAL (
         SELECT r.name
         FROM (
           SELECT ura.role_id, ura.created_at
           FROM user_role_assignments ura
           WHERE ura.user_id = u.id AND ura.resource_type = 'PROJECT' AND ura.resource_id = $2
           UNION ALL
           SELECT tmra.role_id, tmra.created_at
           FROM team_member_role_assignments tmra
           JOIN teams t ON t.id = tmra.team_id
           WHERE tmra.user_id = u.id AND t.project_id = $2
           UNION ALL
           SELECT t.role_id, tm.created_at
           FROM team_members tm
           JOIN teams t ON t.id = tm.team_id
           WHERE tm.user_id = u.id AND t.project_id = $2 AND t.role_id IS NOT NULL
         ) assigned_role
         JOIN roles r ON r.id = assigned_role.role_id
         ORDER BY assigned_role.created_at DESC
         LIMIT 1
       ) role ON TRUE
       LEFT JOIN work_items wi
         ON wi.sprint_id = sp.sprint_id AND wi.assigned_to = sp.user_id
       WHERE sp.sprint_id = $1
       GROUP BY sp.user_id, u.full_name, u.email, role.name
       ORDER BY u.full_name`,
      [sprintId, projectId]
    ),
  ]);
  return res.json({
    data: {
      ...sprintRes.rows[0],
      work_items: itemsRes.rows,
      participants: participantsRes.rows,
    },
  });
}

export async function createSprint(req: Request, res: Response) {
  const { projectId } = req.params;
  const { name, goal, start_date, end_date } = req.body;

  if (end_date < start_date) {
    return res.status(400).json({ message: 'La fecha de fin no puede ser anterior a la de inicio.' });
  }

  const { rows } = await db.query(
    `INSERT INTO sprints (project_id, name, goal, start_date, end_date, status)
     VALUES ($1, $2, $3, $4, $5, $6)
     RETURNING id, project_id, name, goal,
               to_char(start_date, 'YYYY-MM-DD') AS start_date,
               to_char(end_date, 'YYYY-MM-DD') AS end_date,
               status, created_at`,
    [projectId, name, goal || null, start_date, end_date, SprintStatus.PLANNED]
  );

  return res.status(201).json({
    message: 'Sprint creado correctamente.',
    data: {
      ...rows[0],
      work_items_count: 0,
      completed_items_count: 0,
      total_story_points: 0,
      completed_story_points: 0,
    },
  });
}

export async function updateSprint(req: Request, res: Response) {
  const { projectId, sprintId } = req.params;
  const {
    name, goal, start_date, end_date, status, capacity_points, capacity_hours,
    wip_limits, auto_rollover_incomplete,
  } = req.body;

  if (status === SprintStatus.COMPLETED) {
    return res.status(400).json({ message: 'Usa la acción Completar Sprint para decidir las tareas pendientes.' });
  }

  const previous = await db.query(
    `SELECT id, name, goal,
            to_char(start_date, 'YYYY-MM-DD') AS start_date,
            to_char(end_date, 'YYYY-MM-DD') AS end_date,
            status, capacity_points::float AS capacity_points,
            capacity_hours::float AS capacity_hours, wip_limits,
            auto_rollover_incomplete
     FROM sprints WHERE id = $1 AND project_id = $2`,
    [sprintId, projectId]
  );
  if (!previous.rows.length) {
    return res.status(404).json({ message: 'Sprint no encontrado en este proyecto.' });
  }
  const resolvedStart = start_date || previous.rows[0].start_date;
  const resolvedEnd = end_date || previous.rows[0].end_date;
  if (resolvedEnd < resolvedStart) {
    return res.status(400).json({ message: 'La fecha de fin no puede ser anterior a la de inicio.' });
  }

  if (status === SprintStatus.ACTIVE) {
    const activeCheck = await db.query(
      `SELECT id, name FROM sprints WHERE project_id = $1 AND status = $2 AND id != $3 LIMIT 1`,
      [projectId, SprintStatus.ACTIVE, sprintId]
    );
    if (activeCheck.rows.length > 0) {
      return res.status(400).json({
        message: `Ya existe un sprint activo ("${activeCheck.rows[0].name}"). Complétalo antes de iniciar otro.`,
      });
    }
  }

  const { rows } = await db.query(
    `UPDATE sprints
     SET name = COALESCE($1, name),
         goal = CASE WHEN $2::boolean THEN $3 ELSE goal END,
         start_date = COALESCE($4::date, start_date),
         end_date = COALESCE($5::date, end_date),
         status = COALESCE($6, status),
         capacity_points = CASE WHEN $7::boolean THEN $8::numeric ELSE capacity_points END,
         capacity_hours = CASE WHEN $9::boolean THEN $10::numeric ELSE capacity_hours END,
         wip_limits = COALESCE($11::jsonb, wip_limits),
         auto_rollover_incomplete = COALESCE($12, auto_rollover_incomplete)
     WHERE id = $13 AND project_id = $14
     RETURNING id, project_id, name, goal,
               to_char(start_date, 'YYYY-MM-DD') AS start_date,
               to_char(end_date, 'YYYY-MM-DD') AS end_date,
               status, capacity_points::float AS capacity_points,
               capacity_hours::float AS capacity_hours, wip_limits,
               auto_rollover_incomplete, created_at`,
    [
      name ?? null,
      goal !== undefined,
      goal ?? null,
      start_date ?? null,
      end_date ?? null,
      status ?? null,
      capacity_points !== undefined,
      capacity_points ?? null,
      capacity_hours !== undefined,
      capacity_hours ?? null,
      wip_limits === undefined ? null : JSON.stringify(wip_limits),
      auto_rollover_incomplete ?? null,
      sprintId,
      projectId,
    ]
  );

  if (rows.length === 0) {
    return res.status(404).json({ message: 'Sprint no encontrado en este proyecto.' });
  }

  if (Object.keys(req.body).length > 0) {
    await logAudit(db, req, {
      companyId: req.params.companyId,
      projectId,
      action: status === SprintStatus.ACTIVE ? 'SPRINT_STARTED' : 'SPRINT_UPDATED',
      entityType: 'SPRINT',
      entityId: sprintId,
      before: previous.rows[0],
      after: rows[0],
      severity: AuditSeverity.INFO,
      metadata: { entity_label: rows[0].name },
    });
  }
  return res.json({ message: 'Sprint actualizado correctamente.', data: rows[0] });
}

  export async function addSprintItems(req: Request, res: Response) {
    const { companyId, projectId, sprintId } = req.params;
    const parsed = addSprintItemsSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ message: 'Datos para agregar tareas inválidos.', errors: parsed.error.flatten().fieldErrors });
    }
    const sprint = await db.query(
      `SELECT id, status FROM sprints WHERE id = $1 AND project_id = $2`,
      [sprintId, projectId]
    );
    if (!sprint.rows.length) return res.status(404).json({ message: 'Sprint no encontrado.' });
    if (sprint.rows[0].status === SprintStatus.COMPLETED) {
      return res.status(400).json({ message: 'No se pueden agregar tareas a un Sprint completado.' });
    }

    if ('item_ids' in parsed.data) {
      const validItems = await db.query(
        `SELECT id FROM work_items
         WHERE id = ANY($1::uuid[]) AND project_id = $2 AND company_id = $3`,
        [parsed.data.item_ids, projectId, companyId]
      );
      if (validItems.rows.length !== parsed.data.item_ids.length) {
        return res.status(400).json({ message: 'Una o más tareas no pertenecen a este proyecto.' });
      }
      const { rows } = await db.query(
        `UPDATE work_items SET sprint_id = $1, updated_at = NOW()
         WHERE id = ANY($2::uuid[]) AND project_id = $3 AND company_id = $4
         RETURNING id`,
        [sprintId, parsed.data.item_ids, projectId, companyId]
      );
      await logAudit(db, req, {
        companyId,
        projectId,
        action: 'SPRINT_ITEMS_ADDED',
        entityType: 'SPRINT',
        entityId: sprintId,
        after: { item_ids: rows.map((row) => row.id) },
        severity: AuditSeverity.INFO,
      });
      return res.json({ message: 'Tareas agregadas al Sprint.', count: rows.length });
    }

    const body = createWorkItemSchema.safeParse({ ...parsed.data.create_item, sprint_id: sprintId });
    if (!body.success) return res.status(400).json({ message: 'Datos de tarea inválidos.', errors: body.error.flatten().fieldErrors });
    const orderRes = await db.query(
      `SELECT COALESCE(MAX(backlog_order), 0)::int + 1 AS next_order FROM work_items WHERE project_id = $1`,
      [projectId]
    );
    const item = body.data;
    const relationError = await validateAssigneeForSprintItem(item.assigned_to || null, companyId, projectId);
    if (relationError) return res.status(400).json({ message: relationError });
    const { rows } = await db.query(
      `INSERT INTO work_items (
         company_id, project_id, sprint_id, assigned_to, created_by, type, title, description,
         state, reason, priority, story_points, estimated_hours, remaining_hours, backlog_order, tags
       ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'NEW','New',$9,$10,$11,$11,$12,$13)
       RETURNING id, type, title, state, priority, story_points, estimated_hours, backlog_order`,
      [
        companyId, projectId, sprintId, item.assigned_to || null, req.user!.sub, item.type,
        item.title, item.description || null, item.priority || 2, item.story_points ?? null,
        item.estimated_hours ?? null, orderRes.rows[0].next_order, [],
      ]
    );
    await logAudit(db, req, {
      companyId,
      projectId,
      action: 'SPRINT_ITEM_CREATED',
      entityType: 'WORK_ITEM',
      entityId: rows[0].id,
      after: { sprint_id: sprintId, title: item.title },
      severity: AuditSeverity.INFO,
    });
    return res.status(201).json({ data: rows[0] });
  }

  export async function removeSprintItem(req: Request, res: Response) {
    const { companyId, projectId, sprintId, itemId } = req.params;
    const { rows } = await db.query(
      `UPDATE work_items SET sprint_id = NULL, updated_at = NOW()
       WHERE id = $1 AND sprint_id = $2 AND company_id = $3 AND project_id = $4
       RETURNING id, title`,
      [itemId, sprintId, companyId, projectId]
    );
    if (!rows.length) return res.status(404).json({ message: 'Tarea no encontrada dentro de este Sprint.' });
    await logAudit(db, req, {
      companyId,
      projectId,
      action: 'SPRINT_ITEM_REMOVED',
      entityType: 'WORK_ITEM',
      entityId: itemId,
      before: { sprint_id: sprintId, title: rows[0].title },
      after: { sprint_id: null },
      severity: AuditSeverity.INFO,
    });
    return res.json({ message: 'Tarea devuelta al Backlog.' });
  }

  export async function completeSprint(req: Request, res: Response) {
    const { companyId, projectId, sprintId } = req.params;
    const parsed = completeSprintSchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ message: 'Acción de finalización inválida.' });
    const user = req.user!;
    const client = await db.connect();
    try {
      await client.query('BEGIN');
      const current = await client.query(
        `SELECT id, name, status FROM sprints WHERE id = $1 AND project_id = $2 FOR UPDATE`,
        [sprintId, projectId]
      );
      if (!current.rows.length) {
        await client.query('ROLLBACK');
        return res.status(404).json({ message: 'Sprint no encontrado.' });
      }
      let targetSprintId: string | null = null;
      if (parsed.data.incomplete_action === 'MOVE_TO_NEXT_SPRINT') {
        targetSprintId = parsed.data.target_sprint_id!;
        const target = await client.query(
          `SELECT id FROM sprints WHERE id = $1 AND project_id = $2 AND id <> $3 AND status = 'PLANNED'`,
          [targetSprintId, projectId, sprintId]
        );
        if (!target.rows.length) {
          await client.query('ROLLBACK');
          return res.status(400).json({ message: 'El Sprint destino debe ser otro Sprint planificado del proyecto.' });
        }
      }
      await client.query(
        `UPDATE work_items
         SET sprint_id = $1, updated_at = NOW()
         WHERE company_id = $2 AND project_id = $3 AND sprint_id = $4
           AND state NOT IN ('RESOLVED','CLOSED')`,
        [targetSprintId, companyId, projectId, sprintId]
      );
      await client.query(
        `UPDATE sprints SET status = 'COMPLETED' WHERE id = $1 AND project_id = $2`,
        [sprintId, projectId]
      );
      await client.query('COMMIT');
      await logAudit(db, req, {
        companyId, projectId, action: 'SPRINT_COMPLETED', entityType: 'SPRINT',
        entityId: sprintId, before: current.rows[0],
        after: { status: SprintStatus.COMPLETED, incomplete_action: parsed.data.incomplete_action, target_sprint_id: targetSprintId },
        severity: AuditSeverity.INFO,
      });
      return res.json({ message: 'Sprint completado correctamente.', data: { target_sprint_id: targetSprintId } });
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  export async function updateSprintParticipants(req: Request, res: Response) {
    const { companyId, projectId, sprintId } = req.params;
    const parsed = updateSprintParticipantsSchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ message: 'Lista de participantes inválida.' });
    const sprint = await db.query(`SELECT id FROM sprints WHERE id = $1 AND project_id = $2`, [sprintId, projectId]);
    if (!sprint.rows.length) return res.status(404).json({ message: 'Sprint no encontrado.' });

    const ids = [...new Set(parsed.data.user_ids)];
    const valid = ids.length
      ? await db.query(
          `SELECT u.id
           FROM users u
           WHERE (u.company_id = $1 AND u.status = 'ACTIVE')
             AND (
               EXISTS (SELECT 1 FROM user_role_assignments ura
                       WHERE ura.user_id = u.id AND ura.resource_type = 'PROJECT' AND ura.resource_id = $2)
               OR EXISTS (SELECT 1 FROM team_members tm JOIN teams t ON t.id = tm.team_id
                          WHERE tm.user_id = u.id AND t.project_id = $2)
             )
           UNION
           SELECT owner_id FROM companies WHERE id = $1 AND owner_id = ANY($3::uuid[])`,
          [companyId, projectId, ids]
        )
      : { rows: [] };
    if (valid.rows.length !== ids.length) {
      return res.status(400).json({ message: 'Todos los participantes deben ser miembros activos del proyecto.' });
    }

    const previous = await db.query(
      `SELECT user_id FROM sprint_participants WHERE sprint_id = $1 ORDER BY user_id`,
      [sprintId]
    );
    const client = await db.connect();
    try {
      await client.query('BEGIN');
      await client.query(`DELETE FROM sprint_participants WHERE sprint_id = $1`, [sprintId]);
      if (ids.length) {
        await client.query(
          `INSERT INTO sprint_participants (sprint_id, user_id)
           SELECT $1, unnest($2::uuid[])`,
          [sprintId, ids]
        );
      }
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
    await logAudit(db, req, {
      companyId,
      projectId,
      action: 'SPRINT_PARTICIPANTS_UPDATED',
      entityType: 'SPRINT',
      entityId: sprintId,
      before: { user_ids: previous.rows.map((row) => row.user_id) },
      after: { user_ids: ids },
      severity: AuditSeverity.INFO,
    });
    return res.json({ message: 'Participantes del Sprint actualizados.', data: { user_ids: ids } });
  }

export async function deleteSprint(req: Request, res: Response) {
  const { projectId, sprintId } = req.params;
  const client = await db.connect();
  try {
    await client.query('BEGIN');
    await client.query(
      `UPDATE work_items SET sprint_id = NULL, updated_at = NOW()
       WHERE sprint_id = $1 AND project_id = $2`,
      [sprintId, projectId]
    );
    const { rowCount } = await client.query(
      `DELETE FROM sprints WHERE id = $1 AND project_id = $2`,
      [sprintId, projectId]
    );
    if (!rowCount) {
      await client.query('ROLLBACK');
      return res.status(404).json({ message: 'Sprint no encontrado en este proyecto.' });
    }
    await client.query('COMMIT');
    return res.json({ message: 'Sprint eliminado y sus ítems devueltos al backlog.' });
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}
