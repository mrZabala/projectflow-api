import { Request, Response } from 'express';
import { db } from '../../config/db';
import { buildPaginatedResponse } from '../../utils/pagination';
import { getSupervisorIds } from './supervisor-inbox.service';
import { supervisorInboxSchema } from '../overtime/overtime.schemas';

async function getVisibleProjectIds(companyId: string, userId: string) {
  const { rows } = await db.query(
    `SELECT id FROM projects WHERE company_id = $1 AND status = 'ACTIVE'`,
    [companyId]
  );
  const visible: string[] = [];
  for (const project of rows) {
    if ((await getSupervisorIds(companyId, project.id)).includes(userId)) {
      visible.push(project.id);
    }
  }
  return visible;
}

export async function getSupervisorInbox(req: Request, res: Response) {
  const { companyId } = req.params;
  const user = req.user!;
  const parsed = supervisorInboxSchema.safeParse(req.query);
  if (!parsed.success) return res.status(400).json({ message: 'Filtros de bandeja inválidos.' });
  const { status, type, project_id, page, limit } = parsed.data;
  const companySupervisor = (await getSupervisorIds(companyId)).includes(user.sub);
  const managedProjects = companySupervisor ? null : await getVisibleProjectIds(companyId, user.sub);
  if (!companySupervisor && !managedProjects?.length) {
    return res.status(403).json({ message: 'No tienes permiso para consultar la bandeja de supervisión.' });
  }
  if (project_id && !companySupervisor && !managedProjects?.includes(project_id)) {
    return res.status(403).json({ message: 'No tienes permiso de supervisión en este proyecto.' });
  }

  const projectScope = project_id
    ? [project_id]
    : managedProjects;
  const values = [companyId, companySupervisor, projectScope || []];
  const typeFilter = type === 'ALL' ? null : type;
  const statusFilter = status === 'ALL' ? null : 'PENDING';
  const query = `WITH inbox_items AS (
    SELECT 'ADHOC'::text AS type, a.id, a.project_id, p.name AS project_name,
           a.user_id, u.full_name AS user_name, a.title, a.description,
           a.status, a.hours_spent::float AS hours, a.created_at
    FROM adhoc_activities a
    LEFT JOIN projects p ON p.id = a.project_id AND p.company_id = a.company_id
    JOIN users u ON u.id = a.user_id
    WHERE a.company_id = $1
      AND ($2::boolean OR a.project_id = ANY($3::uuid[]))
      AND ($4::uuid IS NULL OR a.project_id = $4::uuid)
      AND ($5::text IS NULL OR $5::text <> 'PENDING' OR a.status = 'PENDING_REVIEW')

    UNION ALL

    SELECT 'REQUESTS'::text AS type, r.id, NULL::uuid AS project_id,
           NULL::text AS project_name, r.user_id, u.full_name AS user_name,
           r.subject AS title, r.description, r.status, NULL::float AS hours, r.created_at
    FROM employee_requests r
    JOIN users u ON u.id = r.user_id
    WHERE r.company_id = $1 AND $2::boolean
      AND ($5::text IS NULL OR $5::text <> 'PENDING' OR r.status IN ('PENDING', 'IN_REVIEW'))
      AND $4::uuid IS NULL

    UNION ALL

    SELECT 'OVERTIME'::text AS type, o.id, o.project_id, p.name AS project_name,
           o.user_id, u.full_name AS user_name, o.reason AS title,
           o.employee_response_note AS description, o.status,
           o.planned_hours::float AS hours, o.updated_at AS created_at
    FROM overtime_assignments o
    LEFT JOIN projects p ON p.id = o.project_id AND p.company_id = o.company_id
    JOIN users u ON u.id = o.user_id
    WHERE o.company_id = $1
      AND ($2::boolean OR o.project_id = ANY($3::uuid[]))
      AND ($4::uuid IS NULL OR o.project_id = $4::uuid)
      AND ($5::text IS NULL OR $5::text <> 'PENDING' OR o.status IN ('ASSIGNED', 'DECLINED'))
  ),
  filtered_items AS (
    SELECT * FROM inbox_items
    WHERE ($6::text IS NULL OR type = $6::text)
  )
  SELECT * FROM filtered_items
  ORDER BY created_at DESC, type
  LIMIT $7::int OFFSET $8::int`;
  const [{ rows }, { rows: countRows }] = await Promise.all([
    db.query(query, [...values, project_id || null, statusFilter, typeFilter, limit, (page - 1) * limit]),
    db.query(
      `WITH inbox_items AS (
         SELECT 'ADHOC'::text AS type, a.id, a.project_id, a.status, a.created_at
         FROM adhoc_activities a
         WHERE a.company_id = $1 AND ($2::boolean OR a.project_id = ANY($3::uuid[]))
         UNION ALL
         SELECT 'REQUESTS'::text, r.id, NULL::uuid, r.status, r.created_at
         FROM employee_requests r WHERE r.company_id = $1 AND $2::boolean
         UNION ALL
         SELECT 'OVERTIME'::text, o.id, o.project_id, o.status, o.updated_at
         FROM overtime_assignments o
         WHERE o.company_id = $1 AND ($2::boolean OR o.project_id = ANY($3::uuid[]))
       )
       SELECT COUNT(*) FILTER (
                WHERE ($4::uuid IS NULL OR project_id = $4::uuid)
                  AND ($5::text IS NULL OR type = $5::text)
                  AND ($6::text IS NULL OR $6::text <> 'PENDING'
                    OR (type = 'ADHOC' AND status = 'PENDING_REVIEW')
                    OR (type = 'REQUESTS' AND status IN ('PENDING', 'IN_REVIEW'))
                    OR (type = 'OVERTIME' AND status IN ('ASSIGNED', 'DECLINED')))
              )::int AS total,
              COUNT(*) FILTER (WHERE type = 'ADHOC' AND status = 'PENDING_REVIEW'
                AND ($4::uuid IS NULL OR project_id = $4::uuid))::int AS adhoc_pending,
              COUNT(*) FILTER (WHERE type = 'REQUESTS' AND status IN ('PENDING', 'IN_REVIEW')
                AND ($4::uuid IS NULL OR project_id = $4::uuid))::int AS requests_pending,
              COUNT(*) FILTER (WHERE type = 'OVERTIME' AND status IN ('ASSIGNED', 'DECLINED')
                AND ($4::uuid IS NULL OR project_id = $4::uuid))::int AS overtime_pending
       FROM inbox_items`,
      [...values, project_id || null, typeFilter, statusFilter]
    ),
  ]);
  const total = Number(countRows[0]?.total || 0);
  return res.json({
    ...buildPaginatedResponse(rows, total, page, limit),
    counts: {
      adhoc_pending: Number(countRows[0]?.adhoc_pending || 0),
      requests_pending: Number(countRows[0]?.requests_pending || 0),
      overtime_pending: Number(countRows[0]?.overtime_pending || 0),
    },
  });
}
