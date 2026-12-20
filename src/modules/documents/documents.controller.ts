import { randomUUID } from 'crypto';
import { Request, Response } from 'express';
import { PoolClient } from 'pg';
import { db } from '../../config/db';
import { AuditSeverity } from '../../constants/enums';
import { buildPaginatedResponse } from '../../utils/pagination';
import { deletePrivateObject, downloadPrivateObject, uploadPrivateObject } from '../../utils/supabaseStorage';
import { logAudit } from '../../utils/auditLogger';
import { createDocumentMetadataSchema, listDocumentsSchema } from './documents.schemas';

const documentsBucket = () => process.env.SUPABASE_PROJECT_DOCUMENTS_BUCKET || 'project-documents';
const allowedMimeTypes = new Set([
  'application/pdf',
  'application/msword',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.ms-excel',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/vnd.ms-powerpoint',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  'text/plain',
  'text/markdown',
  'text/csv',
  'image/png',
  'image/jpeg',
  'image/webp',
]);

export async function listProjectDocuments(req: Request, res: Response) {
  const { companyId, projectId } = req.params;
  const parsed = listDocumentsSchema.safeParse(req.query);
  if (!parsed.success) return res.status(400).json({ message: 'Filtros de documentos inválidos.' });
  const { category, search, page, limit } = parsed.data;
  const conditions = ['d.company_id = $1', 'd.project_id = $2'];
  const values: unknown[] = [companyId, projectId];
  if (category) {
    values.push(category);
    conditions.push(`d.category = $${values.length}`);
  }
  if (search) {
    values.push(`%${search}%`);
    conditions.push(`(d.title ILIKE $${values.length} OR d.file_name ILIKE $${values.length})`);
  }
  const where = conditions.join(' AND ');
  const count = await db.query(
    `SELECT COUNT(*)::int AS total FROM project_documents d WHERE ${where}`,
    values
  );
  const { rows } = await db.query(
    `SELECT d.id, d.title, d.file_name, d.mime_type, d.file_size_bytes,
            d.category, d.uploaded_by, u.full_name AS uploaded_by_name, d.created_at
     FROM project_documents d
     JOIN users u ON u.id = d.uploaded_by
     WHERE ${where}
     ORDER BY d.created_at DESC
     LIMIT $${values.length + 1} OFFSET $${values.length + 2}`,
    [...values, limit, (page - 1) * limit]
  );
  return res.json(buildPaginatedResponse(rows, count.rows[0].total, page, limit));
}

export async function uploadProjectDocument(req: Request, res: Response) {
  const { companyId, projectId } = req.params;
  const file = req.file;
  if (!file) return res.status(400).json({ message: 'Selecciona un archivo para subir.' });
  if (file.size < 1 || file.size > 15 * 1024 * 1024) {
    return res.status(400).json({ message: 'El archivo debe ser menor o igual a 15 MB.' });
  }
  if (!allowedMimeTypes.has(file.mimetype)) {
    return res.status(400).json({ message: 'Tipo de archivo no permitido.' });
  }
  const parsed = createDocumentMetadataSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({
      message: 'Datos del documento inválidos.',
      errors: parsed.error.flatten().fieldErrors,
    });
  }
  const documentId = randomUUID();
  const originalName =
    (file.originalname.split(/[\\/]/).pop() || 'documento').replace(/[\u0000-\u001f\u007f]/g, '').slice(0, 255) ||
    'documento';
  const extension = originalName.match(/\.[a-zA-Z0-9]{1,10}$/)?.[0].toLowerCase() || '';
  const objectPath = `${companyId}/${projectId}/${documentId}${extension}`;
  await uploadPrivateObject(documentsBucket(), objectPath, file.buffer, file.mimetype);

  let saved: Record<string, unknown>;
  try {
    const { rows } = await db.query(
      `INSERT INTO project_documents (
         company_id, project_id, title, file_name, mime_type,
         file_size_bytes, storage_url, category, uploaded_by
       )
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
       RETURNING id, title, file_name, mime_type, file_size_bytes, category, uploaded_by, created_at`,
      [
        companyId,
        projectId,
        parsed.data.title,
        originalName,
        file.mimetype,
        file.size,
        objectPath,
        parsed.data.category,
        req.user!.sub,
      ]
    );
    saved = rows[0];
  } catch (error) {
    try {
      await deletePrivateObject(documentsBucket(), objectPath);
    } catch (cleanupError) {
      console.error('[documents] Storage cleanup failed after metadata insert failure:', cleanupError);
    }
    throw error;
  }
  await logAudit(db, req, {
    companyId,
    projectId,
    action: 'PROJECT_DOCUMENT_UPLOADED',
    entityType: 'PROJECT_DOCUMENT',
    entityId: String(saved.id),
    after: { title: parsed.data.title, file_name: originalName, category: parsed.data.category },
    severity: AuditSeverity.INFO,
  });
  return res.status(201).json({ message: 'Documento subido.', data: saved });
}

export async function downloadProjectDocument(req: Request, res: Response) {
  const { companyId, projectId, documentId } = req.params;
  const { rows } = await db.query(
    `SELECT id, title, file_name, mime_type, storage_url
     FROM project_documents WHERE id = $1 AND company_id = $2 AND project_id = $3`,
    [documentId, companyId, projectId]
  );
  if (!rows.length) return res.status(404).json({ message: 'Documento no encontrado.' });
  const document = rows[0];
  const { file } = await downloadPrivateObject(documentsBucket(), document.storage_url);
  const asciiName = document.file_name.replace(/[^\x20-\x7E]/g, '_').replace(/["\\;/]/g, '_');
  res.setHeader('Content-Type', document.mime_type);
  res.setHeader('Content-Length', file.byteLength);
  res.setHeader(
    'Content-Disposition',
    `attachment; filename="${asciiName}"; filename*=UTF-8''${encodeURIComponent(document.file_name)}`
  );
  res.setHeader('X-Content-Type-Options', 'nosniff');
  return res.send(file);
}

export async function deleteProjectDocument(req: Request, res: Response) {
  const { companyId, projectId, documentId } = req.params;
  const client: PoolClient = await db.connect();
  let document: { id: string; title: string; storage_url: string } | undefined;
  let stored: { file: Buffer; contentType: string } | undefined;
  let storageDeleted = false;
  try {
    await client.query('BEGIN');
    const selected = await client.query(
      `SELECT id, title, storage_url FROM project_documents
       WHERE id = $1 AND company_id = $2 AND project_id = $3 FOR UPDATE`,
      [documentId, companyId, projectId]
    );
    document = selected.rows[0];
    if (!document) {
      await client.query('ROLLBACK');
      return res.status(404).json({ message: 'Documento no encontrado.' });
    }
    stored = await downloadPrivateObject(documentsBucket(), document.storage_url);
    await deletePrivateObject(documentsBucket(), document.storage_url);
    storageDeleted = true;
    await client.query(
      `DELETE FROM project_documents WHERE id = $1 AND company_id = $2 AND project_id = $3`,
      [documentId, companyId, projectId]
    );
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    if (storageDeleted && document && stored) {
      try {
        await uploadPrivateObject(documentsBucket(), document.storage_url, stored.file, stored.contentType);
      } catch (restoreError) {
        console.error('[documents] Storage restore failed after database delete failure:', restoreError);
      }
    }
    throw error;
  } finally {
    client.release();
  }
  await logAudit(db, req, {
    companyId,
    projectId,
    action: 'PROJECT_DOCUMENT_DELETED',
    entityType: 'PROJECT_DOCUMENT',
    entityId: documentId,
    before: { title: document!.title },
    severity: AuditSeverity.WARNING,
  });
  return res.json({ message: 'Documento eliminado.' });
}
