import { randomUUID } from 'crypto';
import { Request, Response } from 'express';
import { db } from '../../config/db';
import { AuditSeverity } from '../../constants/enums';
import { logAudit } from '../../utils/auditLogger';
import { createWikiPageSchema, updateWikiPageSchema } from './wiki.schemas';

function makeSlug(title: string) {
  const slug = title
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 180);
  return slug || 'pagina';
}

async function validateParent(companyId: string, projectId: string, parentId: string | null) {
  if (!parentId) return true;
  const { rows } = await db.query(
    `SELECT 1 FROM project_wiki_pages
     WHERE id = $1 AND company_id = $2 AND project_id = $3`,
    [parentId, companyId, projectId]
  );
  return rows.length > 0;
}

export async function listWikiPages(req: Request, res: Response) {
  const { companyId, projectId } = req.params;
  const { rows } = await db.query(
    `SELECT p.id, p.parent_id, p.title, p.slug, p.content_markdown,
            p.created_by, creator.full_name AS created_by_name,
            p.updated_by, editor.full_name AS updated_by_name,
            p.created_at, p.updated_at
     FROM project_wiki_pages p
     JOIN projects project ON project.id = p.project_id AND project.company_id = p.company_id
     LEFT JOIN users creator ON creator.id = p.created_by
     LEFT JOIN users editor ON editor.id = p.updated_by
     WHERE p.company_id = $1 AND p.project_id = $2
     ORDER BY p.parent_id NULLS FIRST, p.title`,
    [companyId, projectId]
  );
  return res.json({ data: rows });
}

export async function createWikiPage(req: Request, res: Response) {
  const { companyId, projectId } = req.params;
  const parsed = createWikiPageSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({
      message: 'Datos de la página inválidos.',
      errors: parsed.error.flatten().fieldErrors,
    });
  }
  const body = parsed.data;
  if (!(await validateParent(companyId, projectId, body.parent_id || null))) {
    return res.status(400).json({ message: 'La página padre no pertenece a este proyecto.' });
  }
  const slug = `${makeSlug(body.title)}-${randomUUID().slice(0, 8)}`;
  const { rows } = await db.query(
    `INSERT INTO project_wiki_pages (
       company_id, project_id, parent_id, title, slug, content_markdown, created_by, updated_by
     )
     VALUES ($1, $2, $3, $4, $5, $6, $7, $7)
     RETURNING id, parent_id, title, slug, content_markdown, created_by, updated_by, created_at, updated_at`,
    [companyId, projectId, body.parent_id || null, body.title, slug, body.content_markdown, req.user!.sub]
  );
  await logAudit(db, req, {
    companyId,
    projectId,
    action: 'WIKI_PAGE_CREATED',
    entityType: 'WIKI_PAGE',
    entityId: rows[0].id,
    after: { title: body.title, parent_id: body.parent_id || null },
    severity: AuditSeverity.INFO,
  });
  return res.status(201).json({ message: 'Página creada.', data: rows[0] });
}

export async function updateWikiPage(req: Request, res: Response) {
  const { companyId, projectId, pageId } = req.params;
  const parsed = updateWikiPageSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({
      message: 'Datos de la página inválidos.',
      errors: parsed.error.flatten().fieldErrors,
    });
  }
  if (Object.keys(parsed.data).length === 0) {
    return res.status(400).json({ message: 'Indica al menos un campo para actualizar.' });
  }
  const { rows: currentRows } = await db.query(
    `SELECT id, parent_id, title, slug, content_markdown
     FROM project_wiki_pages WHERE id = $1 AND company_id = $2 AND project_id = $3`,
    [pageId, companyId, projectId]
  );
  if (!currentRows.length) return res.status(404).json({ message: 'Página no encontrada.' });
  const current = currentRows[0];
  const parentId = parsed.data.parent_id === undefined ? current.parent_id : parsed.data.parent_id;
  if (parentId === pageId) {
    return res.status(400).json({ message: 'Una página no puede ser su propia página padre.' });
  }
  if (!(await validateParent(companyId, projectId, parentId))) {
    return res.status(400).json({ message: 'La página padre no pertenece a este proyecto.' });
  }
  if (parentId) {
    const cycle = await db.query(
      `WITH RECURSIVE descendants AS (
         SELECT id FROM project_wiki_pages
         WHERE id = $1 AND company_id = $2 AND project_id = $3
         UNION ALL
         SELECT page.id FROM project_wiki_pages page
         JOIN descendants parent ON page.parent_id = parent.id
         WHERE page.company_id = $2 AND page.project_id = $3
       )
       SELECT 1 FROM descendants WHERE id = $4 LIMIT 1`,
      [pageId, companyId, projectId, parentId]
    );
    if (cycle.rows.length) {
      return res.status(400).json({ message: 'La página padre no puede ser una página descendiente.' });
    }
  }
  const title = parsed.data.title ?? current.title;
  const { rows } = await db.query(
    `UPDATE project_wiki_pages
     SET title = $1, parent_id = $2, content_markdown = $3, updated_by = $4, updated_at = NOW()
     WHERE id = $5 AND company_id = $6 AND project_id = $7
     RETURNING id, parent_id, title, slug, content_markdown, created_by, updated_by, created_at, updated_at`,
    [
      title,
      parentId,
      parsed.data.content_markdown ?? current.content_markdown,
      req.user!.sub,
      pageId,
      companyId,
      projectId,
    ]
  );
  await logAudit(db, req, {
    companyId,
    projectId,
    action: 'WIKI_PAGE_UPDATED',
    entityType: 'WIKI_PAGE',
    entityId: pageId,
    before: current,
    after: rows[0],
    severity: AuditSeverity.INFO,
  });
  return res.json({ message: 'Página actualizada.', data: rows[0] });
}

export async function deleteWikiPage(req: Request, res: Response) {
  const { companyId, projectId, pageId } = req.params;
  const { rows } = await db.query(
    `DELETE FROM project_wiki_pages
     WHERE id = $1 AND company_id = $2 AND project_id = $3
     RETURNING id, title`,
    [pageId, companyId, projectId]
  );
  if (!rows.length) return res.status(404).json({ message: 'Página no encontrada.' });
  await logAudit(db, req, {
    companyId,
    projectId,
    action: 'WIKI_PAGE_DELETED',
    entityType: 'WIKI_PAGE',
    entityId: pageId,
    before: rows[0],
    severity: AuditSeverity.WARNING,
  });
  return res.json({ message: 'Página eliminada.' });
}
