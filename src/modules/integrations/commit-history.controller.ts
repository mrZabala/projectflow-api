import { Request, Response } from 'express';
import { db } from '../../config/db';
import { buildPaginatedResponse } from '../../utils/pagination';
import { commitListQuerySchema } from './integrations.schemas';

export async function listProjectCommits(req: Request, res: Response) {
  const parsed = commitListQuerySchema.safeParse(req.query);
  if (!parsed.success) {
    return res.status(400).json({
      message: 'Parámetros de consulta inválidos.',
      errors: parsed.error.flatten().fieldErrors,
    });
  }

  const { companyId, projectId } = req.params;
  const filters = parsed.data;
  const values: unknown[] = [companyId, projectId];
  const conditions = ['c.company_id = $1', 'c.project_id = $2'];
  const addFilter = (expression: string, value: unknown) => {
    values.push(value);
    conditions.push(`${expression} $${values.length}`);
  };

  if (filters.repository_id) addFilter('c.repository_id =', filters.repository_id);
  if (filters.branch) addFilter('c.branch =', filters.branch);
  if (filters.author) {
    values.push(`%${filters.author}%`);
    conditions.push(`(c.author_name ILIKE $${values.length} OR c.author_email ILIKE $${values.length})`);
  }
  if (filters.search) {
    values.push(`%${filters.search}%`);
    conditions.push(
      `(c.sha ILIKE $${values.length}
        OR c.message ILIKE $${values.length}
        OR c.branch ILIKE $${values.length}
        OR COALESCE(c.author_name, '') ILIKE $${values.length}
        OR COALESCE(r.name, '') ILIKE $${values.length})`
    );
  }

  const whereClause = conditions.join('\n      AND ');
  const page = filters.page;
  const limit = filters.limit;
  const offset = (page - 1) * limit;
  const listValues = [...values, limit, offset];

  const [countResult, listResult] = await Promise.all([
    db.query(
      `SELECT COUNT(*)::int AS total
       FROM project_commits c
       JOIN project_repositories r
         ON r.id = c.repository_id
        AND r.company_id = c.company_id
        AND r.project_id = c.project_id
       WHERE ${whereClause}`,
      values
    ),
    db.query(
      `SELECT c.id, c.company_id, c.project_id, c.repository_id, c.provider,
              c.sha, c.short_sha, c.branch, c.message, c.url, c.author_name,
              c.author_email, c.files_added, c.files_modified, c.files_removed,
              CARDINALITY(c.files_added)::int AS files_added_count,
              CARDINALITY(c.files_modified)::int AS files_modified_count,
              CARDINALITY(c.files_removed)::int AS files_removed_count,
              c.committed_at, r.name AS repository_name, p.process_template,
              COALESCE(linked.work_items, '[]'::jsonb) AS work_items
       FROM project_commits c
       JOIN project_repositories r
         ON r.id = c.repository_id
        AND r.company_id = c.company_id
        AND r.project_id = c.project_id
       JOIN projects p
         ON p.id = c.project_id
        AND p.company_id = c.company_id
       LEFT JOIN LATERAL (
         SELECT jsonb_agg(jsonb_build_object(
           'id', wi.id,
           'backlog_order', wi.backlog_order,
           'title', wi.title,
           'type', wi.type,
           'state', wi.state
         ) ORDER BY wi.backlog_order) AS work_items
         FROM work_items wi
         WHERE wi.id = ANY(c.linked_work_item_ids)
           AND wi.company_id = c.company_id
           AND wi.project_id = c.project_id
       ) linked ON TRUE
       WHERE ${whereClause}
       ORDER BY c.committed_at DESC, c.sha
       LIMIT $${listValues.length - 1}
       OFFSET $${listValues.length}`,
      listValues
    ),
  ]);

  return res.json(
    buildPaginatedResponse(listResult.rows, countResult.rows[0].total, page, limit)
  );
}
