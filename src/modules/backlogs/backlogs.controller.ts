import { Request, Response } from 'express';
import { db } from '../../config/db';
import { BacklogStatus } from '../../constants/enums';

export async function listBacklogs(req: Request, res: Response) {
  const { projectId } = req.params;
  const { rows } = await db.query(
    `SELECT b.id, b.project_id, b.name, b.description, b.status, b.created_by, b.created_at,
            (SELECT COUNT(*)::int FROM work_items wi WHERE wi.backlog_id = b.id) AS total_items,
            (SELECT COUNT(*)::int FROM work_items wi WHERE wi.backlog_id = b.id AND wi.state IN ('RESOLVED', 'CLOSED')) AS completed_items,
            (SELECT COUNT(*)::int FROM work_items wi WHERE wi.backlog_id = b.id AND wi.state NOT IN ('RESOLVED', 'CLOSED')) AS pending_items
     FROM backlogs b
     WHERE b.project_id = $1
     ORDER BY CASE b.status WHEN 'ACTIVE' THEN 0 ELSE 1 END, b.created_at DESC`,
    [projectId]
  );
  return res.json({ data: rows });
}

export async function createBacklog(req: Request, res: Response) {
  const { projectId } = req.params;
  const userId = req.user!.sub;
  const { name, description } = req.body;

  const { rows } = await db.query(
    `INSERT INTO backlogs (project_id, name, description, status, created_by)
     VALUES ($1, $2, $3, $4, $5)
     RETURNING id, project_id, name, description, status, created_by, created_at`,
    [projectId, name, description || null, BacklogStatus.ACTIVE, userId]
  );

  return res.status(201).json({
    message: 'Backlog creado correctamente.',
    data: { ...rows[0], total_items: 0, completed_items: 0, pending_items: 0 },
  });
}

export async function updateBacklogStatus(req: Request, res: Response) {
  const { projectId, backlogId } = req.params;
  const { status } = req.body;

  const { rows } = await db.query(
    `UPDATE backlogs SET status = $1
     WHERE id = $2 AND project_id = $3
     RETURNING id, project_id, name, description, status, created_at`,
    [status, backlogId, projectId]
  );

  if (rows.length === 0) {
    return res.status(404).json({ message: 'Backlog no encontrado en este proyecto.' });
  }

  return res.json({
    message: status === BacklogStatus.ACTIVE ? 'Backlog activado.' : 'Backlog desactivado.',
    data: rows[0],
  });
}

export async function assignBacklogToSprint(req: Request, res: Response) {
  const { companyId, projectId, backlogId } = req.params;
  const { sprint_id, item_ids } = req.body as { sprint_id: string; item_ids?: string[] };

  const backlogCheck = await db.query(
    `SELECT id FROM backlogs WHERE id = $1 AND project_id = $2`,
    [backlogId, projectId]
  );
  if (backlogCheck.rows.length === 0) {
    return res.status(404).json({ message: 'Backlog no encontrado en este proyecto.' });
  }

  const sprintCheck = await db.query(
    `SELECT id, name FROM sprints WHERE id = $1 AND project_id = $2`,
    [sprint_id, projectId]
  );
  if (sprintCheck.rows.length === 0) {
    return res.status(404).json({ message: 'Sprint no encontrado en este proyecto.' });
  }

  let rowCount = 0;
  if (Array.isArray(item_ids) && item_ids.length > 0) {
    const r = await db.query(
      `UPDATE work_items
       SET sprint_id = $1, updated_at = NOW()
       WHERE company_id = $2 AND project_id = $3 AND backlog_id = $4 AND id = ANY($5::uuid[])`,
      [sprint_id, companyId, projectId, backlogId, item_ids]
    );
    rowCount = r.rowCount || 0;
  } else {
    const r = await db.query(
      `UPDATE work_items
       SET sprint_id = $1, updated_at = NOW()
       WHERE company_id = $2 AND project_id = $3 AND backlog_id = $4
         AND state NOT IN ('RESOLVED', 'CLOSED')`,
      [sprint_id, companyId, projectId, backlogId]
    );
    rowCount = r.rowCount || 0;
  }

  return res.json({
    message: `Se asignaron ${rowCount} ítem(s) al sprint "${sprintCheck.rows[0].name}".`,
    updated_count: rowCount,
  });
}
