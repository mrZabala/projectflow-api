import { Request, Response } from 'express';
import { PoolClient } from 'pg';
import path from 'path';
import * as XLSX from 'xlsx';
import pdfParse from 'pdf-parse';
import { db } from '../../config/db';
import { WorkItemState, WorkItemType } from '../../constants/enums';
import { logAudit } from '../../utils/auditLogger';
import {
  ImportItemInput,
  flattenJsonItems,
  importItemSchema,
  normalizeOptionalNumber,
  normalizeState,
  normalizeTags,
  normalizeType,
} from './backlog-import.schemas';

const TEMPLATE_ITEMS: ImportItemInput[] = [
  {
    temp_id: 'EP-1',
    parent_temp_id: null,
    type: WorkItemType.EPIC,
    title: 'Módulo de Facturación Electrónica',
    description: 'Integración completa de comprobantes fiscales.',
    priority: 1,
    state: WorkItemState.NEW,
    area_path: 'Backend',
    story_points: 0,
    estimated_hours: null,
    tags: ['facturacion', 'mvp'],
  },
  {
    temp_id: 'US-1',
    parent_temp_id: 'EP-1',
    type: WorkItemType.USER_STORY,
    title: 'Como administrador quiero generar facturas en PDF',
    description: 'Generación y descarga desde el detalle de la orden.',
    priority: 1,
    state: WorkItemState.NEW,
    area_path: 'Backend',
    story_points: 5,
    estimated_hours: null,
    tags: ['pdf'],
  },
  {
    temp_id: 'TK-1',
    parent_temp_id: 'US-1',
    type: WorkItemType.TASK,
    title: 'Crear endpoint GET /invoices/:id/pdf',
    description: 'Retornar archivo PDF con encabezados de descarga.',
    priority: 2,
    state: WorkItemState.NEW,
    area_path: 'Backend',
    story_points: null,
    estimated_hours: 4,
    tags: ['api'],
  },
];

function getField(row: Record<string, unknown>, ...aliases: string[]): unknown {
  const keys = Object.keys(row);
  for (const alias of aliases) {
    const found = keys.find((k) => k.trim().toLowerCase().replace(/[\s-]+/g, '_') === alias);
    if (found !== undefined) return row[found];
  }
  return undefined;
}

function parseSpreadsheet(buffer: Buffer): Record<string, unknown>[] {
  const workbook = XLSX.read(buffer, { type: 'buffer' });
  const firstSheetName = workbook.SheetNames[0];
  if (!firstSheetName) return [];
  const sheet = workbook.Sheets[firstSheetName];
  const rawRows = XLSX.utils.sheet_to_json<Record<string, unknown>>(sheet, { defval: '' });

  return rawRows.map((row) => ({
    temp_id: getField(row, 'temp_id', 'id', 'codigo', 'code'),
    parent_temp_id: getField(row, 'parent_temp_id', 'parent_id', 'padre', 'parent'),
    type: getField(row, 'type', 'tipo', 'work_item_type'),
    title: getField(row, 'title', 'titulo', 'título', 'nombre', 'name'),
    description: getField(row, 'description', 'descripcion', 'descripción', 'detalle'),
    priority: getField(row, 'priority', 'prioridad'),
    state: getField(row, 'state', 'estado', 'status'),
    area_path: getField(row, 'area_path', 'area', 'área'),
    backlog_name: getField(row, 'backlog_name', 'backlog'),
    sprint_name: getField(row, 'sprint_name', 'sprint', 'iteration', 'iteracion'),
    assigned_to_email: getField(row, 'assigned_to_email', 'assigned_to', 'assignee', 'asignado'),
    project_slug: getField(row, 'project_slug', 'project', 'proyecto'),
    story_points: getField(row, 'story_points', 'points', 'pts', 'puntos'),
    estimated_hours: getField(row, 'estimated_hours', 'hours', 'horas', 'horas_estimadas'),
    tags: getField(row, 'tags', 'etiquetas', 'labels'),
  }));
}

async function parsePdf(buffer: Buffer): Promise<Record<string, unknown>[]> {
  const parsed = await pdfParse(buffer);
  const lines = parsed.text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  const items: Record<string, unknown>[] = [];
  const pattern =
    /^(?:[-*•]\s*)?(?:\[\s*([A-Za-z0-9_-]+)\s*\]\s*)?(EPIC|EPICA|ÉPICA|USER[_\s-]?STORY|US|HISTORIA|ISSUE|INCIDENCIA|TASK|TAREA|BUG|ERROR)\s*[:\-–]\s*(.+)$/i;

  let currentEpicId: string | null = null;
  let currentStoryId: string | null = null;
  let counter = 1;

  for (const line of lines) {
    const match = line.match(pattern);
    if (match) {
      const explicitId = match[1]?.trim();
      const normalizedType = normalizeType(match[2]);
      const title = match[3].trim();
      const prefix =
        normalizedType === WorkItemType.EPIC
          ? 'EP'
          : normalizedType === WorkItemType.USER_STORY
            ? 'US'
            : normalizedType === WorkItemType.BUG
              ? 'BG'
              : 'TK';
      const tempId = explicitId || `${prefix}-${counter++}`;

      let parentTempId: string | null = null;
      if (normalizedType === WorkItemType.EPIC) {
        currentEpicId = tempId;
        currentStoryId = null;
      } else if (normalizedType === WorkItemType.USER_STORY) {
        parentTempId = currentEpicId;
        currentStoryId = tempId;
      } else {
        parentTempId = currentStoryId || currentEpicId;
      }

      items.push({
        temp_id: tempId,
        parent_temp_id: parentTempId,
        type: normalizedType,
        title,
        description: '',
        priority: 2,
        state: WorkItemState.NEW,
        area_path: '',
        story_points: null,
        estimated_hours: null,
        tags: [],
      });
    } else if (items.length > 0 && line.length > 3) {
      // Append continuation text to previous item's description
      const last = items[items.length - 1];
      const prevDesc = String(last.description || '');
      if (prevDesc.length < 600) {
        last.description = prevDesc ? `${prevDesc} ${line}` : line;
      }
    }
  }

  return items;
}

export async function previewBacklogImport(req: Request, res: Response) {
  const file = req.file;
  if (!file) {
    return res.status(400).json({ message: 'Debes subir un archivo (.json, .csv, .xlsx o .pdf).' });
  }

  const ext = path.extname(file.originalname).toLowerCase();
  let rawItems: Record<string, unknown>[] = [];

  try {
    if (ext === '.json') {
      const json = JSON.parse(file.buffer.toString('utf8'));
      const arr = Array.isArray(json) ? json : Array.isArray(json?.items) ? json.items : null;
      if (!arr) {
        return res.status(400).json({
          message: 'El JSON debe ser un array de ítems o un objeto con la propiedad "items".',
        });
      }
      rawItems = flattenJsonItems(arr);
    } else if (ext === '.csv' || ext === '.xlsx' || ext === '.xls') {
      rawItems = parseSpreadsheet(file.buffer);
    } else if (ext === '.pdf') {
      rawItems = await parsePdf(file.buffer);
    } else {
      return res.status(400).json({
        message: 'Formato no soportado. Usa .json, .csv, .xlsx o .pdf.',
      });
    }
  } catch (err: any) {
    return res.status(400).json({
      message: `No se pudo leer el archivo (${ext}): ${err?.message || 'formato inválido'}.`,
    });
  }

  if (rawItems.length === 0) {
    return res.status(400).json({
      message:
        ext === '.pdf'
          ? 'No se detectaron ítems en el PDF. Usa líneas que inicien con EPIC:, US:, TASK: o BUG:.'
          : 'El archivo no contiene filas de ítems para importar.',
    });
  }

  const { companyId, projectId } = req.params;
  const membersRes = await db.query(
    `SELECT LOWER(u.email) AS email
     FROM users u
     WHERE u.status = 'ACTIVE'
       AND (
         u.id = (SELECT owner_id FROM companies WHERE id = $1)
         OR EXISTS (
           SELECT 1 FROM user_role_assignments ura
           WHERE ura.user_id = u.id AND ura.resource_type = 'PROJECT' AND ura.resource_id = $2
         )
         OR EXISTS (
           SELECT 1 FROM team_members tm
           JOIN teams t ON t.id = tm.team_id
           WHERE tm.user_id = u.id AND t.project_id = $2
         )
       )`,
    [companyId, projectId]
  );
  const memberEmails = new Set<string>(membersRes.rows.map((r) => r.email));

  let validCount = 0;
  let errorCount = 0;

  const validatedItems = rawItems.slice(0, 1000).map((raw, index) => {
    const assignedEmail =
      raw.assigned_to_email !== undefined && raw.assigned_to_email !== null
        ? String(raw.assigned_to_email).trim().toLowerCase()
        : '';

    const candidate = {
      temp_id: raw.temp_id ? String(raw.temp_id).trim() : null,
      parent_temp_id: raw.parent_temp_id ? String(raw.parent_temp_id).trim() : null,
      type: normalizeType(raw.type),
      title: raw.title !== undefined && raw.title !== null ? String(raw.title).trim() : '',
      description: raw.description !== undefined && raw.description !== null ? String(raw.description).trim() : '',
      priority:
        raw.priority === undefined || raw.priority === null || String(raw.priority).trim() === ''
          ? 2
          : raw.priority,
      state: normalizeState(raw.state),
      area_path: raw.area_path !== undefined && raw.area_path !== null ? String(raw.area_path).trim() : '',
      backlog_name: raw.backlog_name !== undefined && raw.backlog_name !== null ? String(raw.backlog_name).trim() : '',
      sprint_name: raw.sprint_name !== undefined && raw.sprint_name !== null ? String(raw.sprint_name).trim() : '',
      assigned_to_email: assignedEmail || null,
      project_slug: raw.project_slug !== undefined && raw.project_slug !== null ? String(raw.project_slug).trim() : null,
      story_points: normalizeOptionalNumber(raw.story_points),
      estimated_hours: normalizeOptionalNumber(raw.estimated_hours),
      tags: normalizeTags(raw.tags),
    };

    const warnings: string[] = [];
    if (assignedEmail && !memberEmails.has(assignedEmail)) {
      warnings.push(`"${assignedEmail}" no es miembro del proyecto; quedará sin asignar.`);
    }

    const parsed = importItemSchema.safeParse(candidate);
    if (parsed.success) {
      validCount++;
      return {
        row: index + 1,
        valid: true,
        errors: [] as string[],
        warnings,
        data: parsed.data,
      };
    }

    errorCount++;
    const errors = parsed.error.issues.map((issue) => issue.message);
    return {
      row: index + 1,
      valid: false,
      errors,
      warnings,
      data: candidate,
    };
  });

  return res.json({
    total: validatedItems.length,
    valid_count: validCount,
    error_count: errorCount,
    items: validatedItems,
  });
}

async function ensureAreaPath(
  client: PoolClient,
  projectId: string,
  fullPath: string
): Promise<string> {
  const clean = fullPath
    .split('/')
    .map((s) => s.trim())
    .filter(Boolean)
    .join('/');

  const existing = await client.query(
    `SELECT id FROM area_paths WHERE project_id = $1 AND full_path = $2`,
    [projectId, clean]
  );
  if (existing.rows.length > 0) return existing.rows[0].id;

  const segments = clean.split('/');
  let parentId: string | null = null;
  let running = '';
  let lastId = '';

  for (const seg of segments) {
    running = running ? `${running}/${seg}` : seg;
    const found = await client.query(
      `SELECT id FROM area_paths WHERE project_id = $1 AND full_path = $2`,
      [projectId, running]
    );
    if (found.rows.length > 0) {
      parentId = found.rows[0].id;
      lastId = parentId!;
    } else {
      const ins: { rows: { id: string }[] } = await client.query(
        `INSERT INTO area_paths (project_id, parent_id, name, full_path)
         VALUES ($1, $2, $3, $4)
         RETURNING id`,
        [projectId, parentId, seg.slice(0, 100), running.slice(0, 255)]
      );
      parentId = ins.rows[0].id;
      lastId = parentId!;
    }
  }

  return lastId;
}

export async function confirmBacklogImport(req: Request, res: Response) {
  const { companyId, projectId } = req.params;
  const userId = req.user!.sub;
  const { items, backlog_id: defaultBacklogId, sprint_id: defaultSprintId } = req.body as {
    items: ImportItemInput[];
    backlog_id?: string | null;
    sprint_id?: string | null;
  };

  const client = await db.connect();
  try {
    await client.query('BEGIN');

    const projRes = await client.query(
      `SELECT id, name FROM projects WHERE id = $1 AND company_id = $2`,
      [projectId, companyId]
    );
    if (projRes.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ message: 'Proyecto no encontrado en esta empresa.' });
    }
    const projectName = projRes.rows[0].name;

    // Preload caches for area paths, backlogs, sprints, and active project members
    const defaultAreaId = await ensureAreaPath(client, projectId, projectName);
    const areaCache = new Map<string, string>([[projectName, defaultAreaId]]);

    const [backlogsRes, sprintsRes, membersRes] = await Promise.all([
      client.query(`SELECT id, LOWER(name) AS name FROM backlogs WHERE project_id = $1`, [projectId]),
      client.query(`SELECT id, LOWER(name) AS name FROM sprints WHERE project_id = $1`, [projectId]),
      client.query(
        `SELECT u.id, LOWER(u.email) AS email
         FROM users u
         WHERE u.status = 'ACTIVE'
           AND (
             u.id = (SELECT owner_id FROM companies WHERE id = $1)
             OR EXISTS (
               SELECT 1 FROM user_role_assignments ura
               WHERE ura.user_id = u.id AND ura.resource_type = 'PROJECT' AND ura.resource_id = $2
             )
             OR EXISTS (
               SELECT 1 FROM team_members tm
               JOIN teams t ON t.id = tm.team_id
               WHERE tm.user_id = u.id AND t.project_id = $2
             )
           )`,
        [companyId, projectId]
      ),
    ]);

    const backlogByName = new Map<string, string>(backlogsRes.rows.map((r) => [r.name, r.id]));
    const sprintByName = new Map<string, string>(sprintsRes.rows.map((r) => [r.name, r.id]));
    const memberByEmail = new Map<string, string>(membersRes.rows.map((r) => [r.email, r.id]));

    const orderRes = await client.query(
      `SELECT COALESCE(MAX(backlog_order), 0)::int AS max_order
       FROM work_items WHERE project_id = $1`,
      [projectId]
    );
    let nextOrder = (orderRes.rows[0]?.max_order ?? 0) + 1;

    const tempToRealId = new Map<string, string>();
    const pendingParents: { realId: string; parentTempId: string }[] = [];

    for (const item of items) {
      let areaPathId = defaultAreaId;
      if (item.area_path && item.area_path.trim()) {
        const normalizedPath = item.area_path
          .split('/')
          .map((s) => s.trim())
          .filter(Boolean)
          .join('/');
        if (normalizedPath) {
          const cached = areaCache.get(normalizedPath);
          if (cached) {
            areaPathId = cached;
          } else {
            areaPathId = await ensureAreaPath(client, projectId, normalizedPath);
            areaCache.set(normalizedPath, areaPathId);
          }
        }
      }

      let resolvedBacklogId: string | null = defaultBacklogId || null;
      if (item.backlog_name && item.backlog_name.trim()) {
        const key = item.backlog_name.trim().toLowerCase();
        const existingB = backlogByName.get(key);
        if (existingB) {
          resolvedBacklogId = existingB;
        } else {
          const createdB = await client.query<{ id: string }>(
            `INSERT INTO backlogs (project_id, name, status, created_by)
             VALUES ($1, $2, 'ACTIVE', $3) RETURNING id`,
            [projectId, item.backlog_name.trim().slice(0, 150), userId]
          );
          resolvedBacklogId = createdB.rows[0].id;
          backlogByName.set(key, resolvedBacklogId);
        }
      }

      let resolvedSprintId: string | null = defaultSprintId || null;
      if (item.sprint_name && item.sprint_name.trim()) {
        const matchedSprint = sprintByName.get(item.sprint_name.trim().toLowerCase());
        if (matchedSprint) resolvedSprintId = matchedSprint;
      }

      let resolvedAssigneeId: string | null = null;
      if (item.assigned_to_email && item.assigned_to_email.trim()) {
        resolvedAssigneeId = memberByEmail.get(item.assigned_to_email.trim().toLowerCase()) || null;
      }

      const itemState = item.state || WorkItemState.NEW;
      const startedAt = itemState === WorkItemState.ACTIVE ? new Date() : null;
      const completedAt =
        itemState === WorkItemState.RESOLVED || itemState === WorkItemState.CLOSED
          ? new Date()
          : null;

      const ins = await client.query(
        `INSERT INTO work_items (
           company_id, project_id, area_path_id, backlog_id, sprint_id, assigned_to, created_by,
           type, title, description, state, priority,
           story_points, estimated_hours, remaining_hours, backlog_order, tags, started_at, completed_at
         )
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$14,$15,$16,$17,$18)
         RETURNING id`,
        [
          companyId,
          projectId,
          areaPathId,
          resolvedBacklogId,
          resolvedSprintId,
          resolvedAssigneeId,
          userId,
          item.type,
          item.title,
          item.description || null,
          itemState,
          item.priority ?? 2,
          item.story_points ?? null,
          item.estimated_hours ?? null,
          nextOrder++,
          item.tags || [],
          startedAt,
          completedAt,
        ]
      );

      const realId: string = ins.rows[0].id;
      if (item.temp_id) {
        tempToRealId.set(item.temp_id.trim(), realId);
      }
      if (item.parent_temp_id) {
        pendingParents.push({ realId, parentTempId: item.parent_temp_id.trim() });
      }
    }

    // Second pass: resolve parent_temp_id -> parent_id
    for (const link of pendingParents) {
      const parentRealId = tempToRealId.get(link.parentTempId);
      if (parentRealId && parentRealId !== link.realId) {
        await client.query(
          `UPDATE work_items SET parent_id = $1 WHERE id = $2 AND project_id = $3`,
          [parentRealId, link.realId, projectId]
        );
      }
    }

    await client.query('COMMIT');
    await logAudit(db, req, {
      action: 'BACKLOG_IMPORTED',
      entityType: 'BACKLOG',
      after: { inserted_count: items.length },
      metadata: { entity_label: `${items.length} ítem(s) importados` },
    });
    return res.status(201).json({
      message: `Se importaron ${items.length} ítem(s) al backlog correctamente.`,
      inserted_count: items.length,
    });
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

export async function downloadBacklogTemplate(req: Request, res: Response) {
  const format = String(req.query.format || 'json').toLowerCase();

  if (format === 'json') {
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="projectflow-backlog-template.json"');
    return res.send(JSON.stringify({ items: TEMPLATE_ITEMS }, null, 2));
  }

  const flatRows = TEMPLATE_ITEMS.map((item) => ({
    temp_id: item.temp_id || '',
    parent_temp_id: item.parent_temp_id || '',
    type: item.type,
    title: item.title,
    description: item.description || '',
    priority: item.priority,
    state: item.state,
    area_path: item.area_path || '',
    story_points: item.story_points ?? '',
    estimated_hours: item.estimated_hours ?? '',
    tags: (item.tags || []).join(', '),
  }));

  const worksheet = XLSX.utils.json_to_sheet(flatRows);
  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, worksheet, 'Backlog');

  if (format === 'csv') {
    const csv = XLSX.utils.sheet_to_csv(worksheet);
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="projectflow-backlog-template.csv"');
    return res.send(csv);
  }

  if (format === 'xlsx') {
    const buffer = XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx' });
    res.setHeader(
      'Content-Type',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
    );
    res.setHeader('Content-Disposition', 'attachment; filename="projectflow-backlog-template.xlsx"');
    return res.send(buffer);
  }

  return res.status(400).json({ message: 'Formato inválido. Usa json, csv o xlsx.' });
}

export async function listProjectWorkItems(req: Request, res: Response) {
  const { companyId, projectId } = req.params;
  const { rows } = await db.query(
    `SELECT wi.id, wi.parent_id, wi.type, wi.title, wi.description, wi.state, wi.priority,
            wi.story_points, wi.estimated_hours, wi.backlog_order, wi.tags, wi.created_at,
            ap.full_path AS area_path
     FROM work_items wi
     LEFT JOIN area_paths ap ON ap.id = wi.area_path_id
     WHERE wi.company_id = $1 AND wi.project_id = $2
     ORDER BY wi.backlog_order ASC, wi.created_at ASC
     LIMIT 200`,
    [companyId, projectId]
  );
  return res.json({ data: rows });
}
