import { Request, Response } from 'express';
import { db } from '../../config/db';

interface AreaPathRow {
  id: string;
  project_id: string;
  parent_id: string | null;
  name: string;
  full_path: string;
  created_at: string;
  work_items_count: number;
  children?: AreaPathRow[];
}

function buildTree(rows: AreaPathRow[]): AreaPathRow[] {
  const byId = new Map<string, AreaPathRow>();
  for (const r of rows) byId.set(r.id, { ...r, children: [] });
  const roots: AreaPathRow[] = [];
  for (const node of byId.values()) {
    if (node.parent_id && byId.has(node.parent_id)) {
      byId.get(node.parent_id)!.children!.push(node);
    } else {
      roots.push(node);
    }
  }
  return roots;
}

export async function listAreaPaths(req: Request, res: Response) {
  const { projectId } = req.params;
  const { rows } = await db.query<AreaPathRow>(
    `SELECT ap.id, ap.project_id, ap.parent_id, ap.name, ap.full_path, ap.created_at,
            (SELECT COUNT(*)::int FROM work_items wi WHERE wi.area_path_id = ap.id) AS work_items_count
     FROM area_paths ap
     WHERE ap.project_id = $1
     ORDER BY ap.full_path ASC`,
    [projectId]
  );

  return res.json({ data: rows, tree: buildTree(rows) });
}

export async function createAreaPath(req: Request, res: Response) {
  const { projectId } = req.params;
  const { name, parent_id } = req.body as { name: string; parent_id?: string | null };

  let fullPath = name.trim();
  if (parent_id) {
    const parentRes = await db.query(
      `SELECT id, full_path FROM area_paths WHERE id = $1 AND project_id = $2`,
      [parent_id, projectId]
    );
    if (parentRes.rows.length === 0) {
      return res.status(404).json({ message: 'El área padre no pertenece a este proyecto.' });
    }
    fullPath = `${parentRes.rows[0].full_path}/${fullPath}`;
  }

  try {
    const { rows } = await db.query(
      `INSERT INTO area_paths (project_id, parent_id, name, full_path)
       VALUES ($1, $2, $3, $4)
       RETURNING id, project_id, parent_id, name, full_path, created_at`,
      [projectId, parent_id || null, name.trim(), fullPath.slice(0, 255)]
    );
    return res.status(201).json({ message: 'Área creada correctamente.', data: rows[0] });
  } catch (err: any) {
    if (err?.code === '23505') {
      return res.status(409).json({ message: 'Ya existe un área con esa ruta en este proyecto.' });
    }
    throw err;
  }
}

export async function deleteAreaPath(req: Request, res: Response) {
  const { projectId, areaPathId } = req.params;
  const { rowCount } = await db.query(
    `DELETE FROM area_paths WHERE id = $1 AND project_id = $2`,
    [areaPathId, projectId]
  );
  if (!rowCount) {
    return res.status(404).json({ message: 'Área no encontrada en este proyecto.' });
  }
  return res.json({ message: 'Área eliminada correctamente.' });
}
