import { randomUUID } from 'crypto';
import { Request, Response } from 'express';
import { AccountType, AuditSeverity } from '../../constants/enums';
import { db } from '../../config/db';
import { evaluateProjectPermission } from '../../middlewares/permission.middleware';
import { logAudit } from '../../utils/auditLogger';
import { userHasCompanyPermission } from '../../utils/permissions';
import { createBlueprintSchema, instantiateBlueprintSchema } from './blueprints.schemas';

interface BlueprintArea {
  name: string;
  full_path: string;
  parent_path: string | null;
}

interface BlueprintItem {
  title: string;
  type: 'EPIC' | 'USER_STORY' | 'TASK' | 'BUG' | 'ISSUE';
}

interface BlueprintWikiPage {
  title: string;
  content_markdown: string;
}

interface BlueprintStructure {
  area_paths: BlueprintArea[];
  default_backlog_items: BlueprintItem[];
  wiki_pages: BlueprintWikiPage[];
}

function canManageBlueprints(req: Request) {
  const user = req.user!;
  if (user.account_type === AccountType.OWNER) return Promise.resolve(true);
  return userHasCompanyPermission(
    user.sub,
    user.account_type,
    req.params.companyId,
    'project.create'
  );
}

function sanitizeWikiContent(content: string) {
  return content
    .replace(/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g, '[REDACTED PRIVATE KEY]')
    .replace(/\b(password|passwd|secret|api[_-]?key|access[_-]?token)\s*[:=]\s*["']?[^\\s"']+/gi, '$1=[REDACTED]')
    .replace(/\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi, '[REDACTED EMAIL]')
    .slice(0, 100_000);
}

function parseStructure(value: unknown): BlueprintStructure {
  if (!value || typeof value !== 'object') {
    return { area_paths: [], default_backlog_items: [], wiki_pages: [] };
  }
  const structure = value as Partial<BlueprintStructure>;
  return {
    area_paths: Array.isArray(structure.area_paths) ? structure.area_paths : [],
    default_backlog_items: Array.isArray(structure.default_backlog_items)
      ? structure.default_backlog_items
      : [],
    wiki_pages: Array.isArray(structure.wiki_pages) ? structure.wiki_pages : [],
  };
}

export async function listBlueprints(req: Request, res: Response) {
  if (!(await canManageBlueprints(req))) {
    return res.status(403).json({ message: 'No tienes permiso para usar plantillas de proyecto.' });
  }
  const { rows } = await db.query(
    `SELECT id, company_id, name, description, methodology, created_by, created_at
     FROM project_blueprints WHERE company_id = $1 ORDER BY created_at DESC`,
    [req.params.companyId]
  );
  return res.json({ data: rows });
}

export async function createBlueprintFromProject(req: Request, res: Response) {
  const { companyId, projectId } = req.params;
  const user = req.user!;
  if (!(await canManageBlueprints(req))) {
    return res.status(403).json({ message: 'No tienes permiso para crear plantillas.' });
  }
  const parsed = createBlueprintSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({
      message: 'Datos de plantilla inválidos.',
      errors: parsed.error.flatten().fieldErrors,
    });
  }
  if (
    !(await evaluateProjectPermission(
      user.sub,
      user.account_type,
      user.access_level,
      companyId,
      projectId,
      'project.view'
    ))
  ) {
    return res.status(403).json({ message: 'No tienes permiso para consultar este proyecto.' });
  }

  const projectResult = await db.query(
    `SELECT id, methodology, process_template
     FROM projects WHERE id = $1 AND company_id = $2`,
    [projectId, companyId]
  );
  if (!projectResult.rows[0]) {
    return res.status(404).json({ message: 'Proyecto no encontrado.' });
  }

  const [areas, backlog, wiki] = await Promise.all([
    db.query(
      `SELECT id, parent_id, name, full_path
       FROM area_paths WHERE project_id = $1 ORDER BY full_path`,
      [projectId]
    ),
    db.query(
      `SELECT wi.title, wi.type
       FROM work_items wi
       JOIN backlogs b ON b.id = wi.backlog_id AND b.project_id = wi.project_id
       WHERE wi.company_id = $1 AND wi.project_id = $2
         AND b.status = 'ACTIVE' AND wi.state NOT IN ('RESOLVED', 'CLOSED')
       ORDER BY wi.backlog_order
       LIMIT 200`,
      [companyId, projectId]
    ),
    db.query(
      `SELECT title, content_markdown
       FROM project_wiki_pages
       WHERE company_id = $1 AND project_id = $2
       ORDER BY parent_id NULLS FIRST, title
       LIMIT 100`,
      [companyId, projectId]
    ),
  ]);
  const areaById = new Map(areas.rows.map((area) => [area.id, area]));
  const structure: BlueprintStructure = {
    area_paths: areas.rows.map((area) => ({
      name: area.name,
      full_path: area.full_path,
      parent_path: area.parent_id ? areaById.get(area.parent_id)?.full_path || null : null,
    })),
    default_backlog_items: backlog.rows.map((item) => ({
      title: item.title,
      type: item.type,
    })),
    wiki_pages: wiki.rows.map((page) => ({
      title: page.title,
      content_markdown: sanitizeWikiContent(page.content_markdown || ''),
    })),
  };

  const client = await db.connect();
  try {
    await client.query('BEGIN');
    const { rows } = await client.query(
      `INSERT INTO project_blueprints
         (company_id, name, description, methodology, structure_json, created_by)
       VALUES ($1, $2, $3, $4, $5::jsonb, $6)
       RETURNING id, company_id, name, description, methodology, created_by, created_at`,
      [
        companyId,
        parsed.data.name,
        parsed.data.description || null,
        projectResult.rows[0].methodology || projectResult.rows[0].process_template,
        JSON.stringify(structure),
        user.sub,
      ]
    );
    const blueprint = rows[0];
    await logAudit(client, req, {
      companyId,
      projectId,
      action: 'PROJECT_BLUEPRINT_CREATED',
      entityType: 'PROJECT_BLUEPRINT',
      entityId: blueprint.id,
      after: { name: blueprint.name, source_project_id: projectId },
      severity: AuditSeverity.INFO,
    });
    await client.query('COMMIT');
    return res.status(201).json({ message: 'Plantilla creada.', data: blueprint });
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

export async function instantiateBlueprint(req: Request, res: Response) {
  const { companyId, blueprintId } = req.params;
  const user = req.user!;
  if (!(await canManageBlueprints(req))) {
    return res.status(403).json({ message: 'No tienes permiso para crear proyectos.' });
  }
  const parsed = instantiateBlueprintSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({
      message: 'Datos del proyecto inválidos.',
      errors: parsed.error.flatten().fieldErrors,
    });
  }
  const { name, key, description, visibility } = parsed.data;
  const client = await db.connect();
  try {
    await client.query('BEGIN');
    const blueprintResult = await client.query(
      `SELECT id, name, methodology, structure_json
       FROM project_blueprints WHERE id = $1 AND company_id = $2 FOR SHARE`,
      [blueprintId, companyId]
    );
    if (!blueprintResult.rows[0]) {
      await client.query('ROLLBACK');
      return res.status(404).json({ message: 'Plantilla no encontrada.' });
    }

    const quotaResult = await client.query(
      `SELECT owner.max_projects_per_company,
              (SELECT COUNT(*)::int FROM projects WHERE company_id = company.id) AS current_projects
       FROM companies company JOIN users owner ON owner.id = company.owner_id
       WHERE company.id = $1`,
      [companyId]
    );
    if (!quotaResult.rows[0]) {
      await client.query('ROLLBACK');
      return res.status(404).json({ message: 'Empresa no encontrada.' });
    }
    if (Number(quotaResult.rows[0].current_projects) >= Number(quotaResult.rows[0].max_projects_per_company)) {
      await client.query('ROLLBACK');
      return res.status(400).json({ message: 'Se alcanzó el límite de proyectos de la empresa.' });
    }

    const blueprint = blueprintResult.rows[0];
    const structure = parseStructure(blueprint.structure_json);
    const processTemplate = blueprint.methodology === 'KANBAN' ? 'KANBAN' : 'SCRUM';
    const methodology = ['SCRUM', 'KANBAN', 'SIMPLE', 'HYBRID'].includes(blueprint.methodology)
      ? blueprint.methodology
      : 'SCRUM';
    const projectResult = await client.query(
      `INSERT INTO projects
         (company_id, name, slug, description, process_template, methodology, visibility)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       RETURNING id, company_id, name, slug, description, process_template, methodology, visibility, status, created_at`,
      [
        companyId,
        name,
        key,
        description || null,
        processTemplate,
        methodology,
        visibility,
      ]
    );
    const project = projectResult.rows[0];
    const rootResult = await client.query(
      `INSERT INTO area_paths (project_id, name, full_path)
       VALUES ($1, $2, $2) RETURNING id, full_path`,
      [project.id, name.slice(0, 100)]
    );
    const rootArea = rootResult.rows[0];
    const areaIds = new Map<string, { id: string; full_path: string }>();
    for (const area of structure.area_paths) {
      if (!area.parent_path) {
        areaIds.set(area.full_path, rootArea);
        break;
      }
    }

    const nestedAreas = [...structure.area_paths]
      .filter((area) => area.parent_path)
      .sort((a, b) => a.full_path.split('/').length - b.full_path.split('/').length);
    for (const area of nestedAreas) {
      const parent = area.parent_path ? areaIds.get(area.parent_path) : undefined;
      const parentId = parent?.id || rootArea.id;
      const parentPath = parent?.full_path || rootArea.full_path;
      const areaName = String(area.name || '').trim().slice(0, 100);
      if (!areaName) continue;
      const createdArea = await client.query(
        `INSERT INTO area_paths (project_id, parent_id, name, full_path)
         VALUES ($1, $2, $3, $4) RETURNING id, full_path`,
        [project.id, parentId, areaName, `${parentPath}/${areaName}`.slice(0, 255)]
      );
      areaIds.set(area.full_path, createdArea.rows[0]);
    }
    await client.query(
      `INSERT INTO teams (project_id, name, description, is_default)
       VALUES ($1, $2, $3, TRUE)
       ON CONFLICT (project_id, name) DO NOTHING`,
      [project.id, `${name} Team`.slice(0, 150), 'Equipo por defecto del proyecto']
    );

    const backlogResult = await client.query(
      `INSERT INTO backlogs (project_id, name, description, status, created_by)
       VALUES ($1, 'Product Backlog', 'Backlog creado desde una plantilla.', 'ACTIVE', $2)
       RETURNING id`,
      [project.id, user.sub]
    );
    for (const [index, item] of structure.default_backlog_items.entries()) {
      const title = String(item.title || '').trim().slice(0, 255);
      const type = ['EPIC', 'USER_STORY', 'TASK', 'BUG', 'ISSUE'].includes(item.type)
        ? item.type
        : 'TASK';
      if (!title) continue;
      await client.query(
        `INSERT INTO work_items
           (company_id, project_id, area_path_id, backlog_id, created_by, type, title, state, priority, backlog_order)
         VALUES ($1, $2, $3, $4, $5, $6, $7, 'NEW', 2, $8)`,
        [companyId, project.id, rootArea.id, backlogResult.rows[0].id, user.sub, type, title, index]
      );
    }
    for (const page of structure.wiki_pages) {
      const title = String(page.title || '').trim().slice(0, 200);
      if (!title) continue;
      const slug = `${title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 180) || 'pagina'}-${randomUUID().slice(0, 8)}`;
      await client.query(
        `INSERT INTO project_wiki_pages
           (company_id, project_id, title, slug, content_markdown, created_by, updated_by)
         VALUES ($1, $2, $3, $4, $5, $6, $6)`,
        [companyId, project.id, title, slug, sanitizeWikiContent(String(page.content_markdown || '')), user.sub]
      );
    }
    if (blueprint.methodology === 'SCRUM') {
      await client.query(
        `INSERT INTO sprints (project_id, name, goal, start_date, end_date, status)
         VALUES ($1, 'Sprint 1', 'Iteración inicial del proyecto', CURRENT_DATE, CURRENT_DATE + INTERVAL '14 days', 'PLANNED')`,
        [project.id]
      );
    }
    await logAudit(client, req, {
      companyId,
      projectId: project.id,
      action: 'PROJECT_CREATED_FROM_BLUEPRINT',
      entityType: 'PROJECT',
      entityId: project.id,
      after: { name, slug: key, blueprint_id: blueprintId },
      severity: AuditSeverity.INFO,
    });
    await client.query('COMMIT');
    return res.status(201).json({ message: 'Proyecto creado desde la plantilla.', data: project });
  } catch (error) {
    await client.query('ROLLBACK');
    if ((error as { code?: string })?.code === '23505') {
      return res.status(409).json({ message: 'Ya existe un proyecto o área con ese identificador.' });
    }
    throw error;
  } finally {
    client.release();
  }
}

export async function deleteBlueprint(req: Request, res: Response) {
  if (!(await canManageBlueprints(req))) {
    return res.status(403).json({ message: 'No tienes permiso para eliminar plantillas.' });
  }
  const { companyId, blueprintId } = req.params;
  const { rows } = await db.query(
    `DELETE FROM project_blueprints
     WHERE id = $1 AND company_id = $2
     RETURNING id, name`,
    [blueprintId, companyId]
  );
  if (!rows[0]) return res.status(404).json({ message: 'Plantilla no encontrada.' });
  await logAudit(db, req, {
    companyId,
    action: 'PROJECT_BLUEPRINT_DELETED',
    entityType: 'PROJECT_BLUEPRINT',
    entityId: rows[0].id,
    before: rows[0],
    severity: AuditSeverity.INFO,
  });
  return res.json({ message: 'Plantilla eliminada.' });
}
