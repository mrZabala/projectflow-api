import { Request, Response } from 'express';
import { AccountType } from '../../constants/enums';
import { db } from '../../config/db';
import { evaluateProjectPermission } from '../../middlewares/permission.middleware';
import { userHasCompanyPermission } from '../../utils/permissions';
import { ACCESSIBLE_PROJECTS_CTE } from '../search/search.controller';
import { calendarQuerySchema } from './calendar.schemas';

export async function listCalendarEvents(req: Request, res: Response) {
  const parsed = calendarQuerySchema.safeParse(req.query);
  if (!parsed.success) {
    return res.status(400).json({
      message: 'Filtros de calendario inválidos.',
      errors: parsed.error.flatten().fieldErrors,
    });
  }
  const { from, to, project_id: projectId, page, limit } = parsed.data;
  const { companyId } = req.params;
  const user = req.user!;

  const dateDifference =
    (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000;
  if (dateDifference < 0 || dateDifference > 366) {
    return res.status(400).json({ message: 'El rango debe ser válido y no exceder 366 días.' });
  }

  const projectResult = await db.query(
    `${ACCESSIBLE_PROJECTS_CTE}
     SELECT id FROM accessible_projects
     WHERE ($4::uuid IS NULL OR id = $4)`,
    [companyId, user.sub, user.account_type, projectId || null]
  );
  const projectIds = projectResult.rows.map((row) => row.id as string);
  if (projectId && projectIds.length === 0) {
    return res.status(404).json({ message: 'Proyecto no encontrado o sin acceso.' });
  }

  const ceremonyProjectIds: string[] = [];
  for (const id of projectIds) {
    if (
      user.account_type === AccountType.OWNER ||
      (await evaluateProjectPermission(
        user.sub,
        user.account_type,
        user.access_level,
        companyId,
        id,
        'ceremony.view'
      ))
    ) {
      ceremonyProjectIds.push(id);
    }
  }

  const canViewTeamRequests =
    user.account_type === AccountType.OWNER ||
    (await userHasCompanyPermission(user.sub, user.account_type, companyId, 'employee.manage'));

  const offset = (page - 1) * limit;
  const eventsResult = await db.query(
    `WITH events AS (
       SELECT 'SPRINT'::text AS event_type, s.id::text AS event_id,
              s.project_id::text AS project_id, s.name AS title,
              NULL::text AS status, s.start_date::text AS event_date,
              jsonb_build_object('start_date', s.start_date, 'end_date', s.end_date, 'goal', s.goal) AS details
       FROM sprints s
       JOIN projects p ON p.id = s.project_id AND p.company_id = $1
       WHERE s.project_id = ANY($4::uuid[])
         AND ($6::uuid IS NULL OR s.project_id = $6)
         AND s.start_date <= $3::date AND s.end_date >= $2::date

       UNION ALL

       SELECT 'CEREMONY'::text, c.id::text, c.project_id::text, c.title,
              c.status, c.scheduled_at::date::text,
              jsonb_build_object(
                'ceremony_type', c.ceremony_type,
                'scheduled_at', c.scheduled_at,
                'duration_minutes', c.duration_minutes,
                'sprint_id', c.sprint_id
              )
       FROM scrum_ceremonies c
       WHERE c.company_id = $1 AND c.project_id = ANY($5::uuid[])
         AND ($6::uuid IS NULL OR c.project_id = $6)
         AND c.scheduled_at >= $2::date
         AND c.scheduled_at < ($3::date + INTERVAL '1 day')

       UNION ALL

       SELECT 'APPROVED_EXCUSE'::text, request.id::text, NULL::text,
              request.subject, request.status, request.incident_date::text,
              jsonb_build_object('user_id', request.user_id, 'employee_name', employee.full_name)
       FROM employee_requests request
       JOIN users employee ON employee.id = request.user_id
       WHERE request.company_id = $1 AND request.status = 'APPROVED'
         AND request.request_type = 'EXCUSE'
         AND request.incident_date BETWEEN $2::date AND $3::date
         AND (
           ($7::boolean = TRUE AND employee.account_type = 'EMPLOYEE')
           OR ($7::boolean = FALSE AND request.user_id = $8)
         )
     )
     SELECT events.*, COUNT(*) OVER()::int AS total
     FROM events
     ORDER BY event_date, event_type, title
     LIMIT $9 OFFSET $10`,
    [
      companyId,
      from,
      to,
      projectIds,
      ceremonyProjectIds,
      projectId || null,
      canViewTeamRequests,
      user.sub,
      limit,
      offset,
    ]
  );

  const total = Number(eventsResult.rows[0]?.total || 0);
  return res.json({
    data: eventsResult.rows.map(({ total: _total, ...event }) => event),
    meta: {
      total,
      page,
      limit,
      totalPages: Math.max(1, Math.ceil(total / limit)),
      hasNext: page * limit < total,
      hasPrev: page > 1,
    },
  });
}
