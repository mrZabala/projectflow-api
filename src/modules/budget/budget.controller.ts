import { Request, Response } from 'express';
import { z } from 'zod';
import { db } from '../../config/db';

const budgetSchema = z.object({
  currency: z.string().min(3).max(10).default('USD'),
  total_budget: z.coerce.number().min(0).default(0),
  default_billable_rate: z.coerce.number().min(0).default(0),
  default_cost_rate: z.coerce.number().min(0).default(0),
  alert_threshold_pct: z.coerce.number().int().min(10).max(100).default(80),
});

const memberRateSchema = z.object({
  cost_rate: z.coerce.number().min(0).default(0),
  billable_rate: z.coerce.number().min(0).default(0),
});

export async function getProjectBudget(req: Request, res: Response) {
  const { companyId, projectId } = req.params;

  const [budgetRes, membersRes, logsRes] = await Promise.all([
    db.query(
      `SELECT project_id, currency, total_budget::float AS total_budget,
              default_billable_rate::float AS default_billable_rate,
              default_cost_rate::float AS default_cost_rate,
              alert_threshold_pct, updated_at
       FROM project_budgets WHERE project_id = $1 AND company_id = $2`,
      [projectId, companyId]
    ),
    db.query(
      `SELECT DISTINCT u.id AS user_id, u.full_name, u.email,
              COALESCE(pmr.cost_rate, 0)::float AS cost_rate,
              COALESCE(pmr.billable_rate, 0)::float AS billable_rate
       FROM users u
       LEFT JOIN project_member_rates pmr ON pmr.user_id = u.id AND pmr.project_id = $2
       WHERE u.id IN (
         SELECT ura.user_id FROM user_role_assignments ura
         WHERE ura.resource_type = 'PROJECT' AND ura.resource_id = $2
         UNION
         SELECT tm.user_id FROM team_members tm
         JOIN teams t ON t.id = tm.team_id WHERE t.project_id = $2
         UNION
         SELECT c.owner_id FROM companies c WHERE c.id = $1
       )
       ORDER BY u.full_name ASC`,
      [companyId, projectId]
    ),
    db.query(
      `SELECT l.user_id,
              ROUND(SUM(l.duration_minutes / 60.0)::numeric, 2)::float AS total_hours,
              ROUND(SUM(CASE WHEN l.is_billable THEN l.duration_minutes / 60.0 ELSE 0 END)::numeric, 2)::float AS billable_hours
       FROM work_item_time_logs l
       WHERE l.company_id = $1 AND l.project_id = $2 AND l.ended_at IS NOT NULL
       GROUP BY l.user_id`,
      [companyId, projectId]
    ),
  ]);

  const budget = budgetRes.rows[0] || {
    project_id: projectId,
    currency: 'USD',
    total_budget: 0,
    default_billable_rate: 0,
    default_cost_rate: 0,
    alert_threshold_pct: 80,
  };

  const logsByUser = new Map<string, { total_hours: number; billable_hours: number }>();
  for (const l of logsRes.rows) {
    logsByUser.set(l.user_id, {
      total_hours: Number(l.total_hours || 0),
      billable_hours: Number(l.billable_hours || 0),
    });
  }

  let totalHours = 0;
  let billableHours = 0;
  let totalInternalCost = 0;
  let totalBillableAmount = 0;

  const breakdown = membersRes.rows.map((m) => {
    const logged = logsByUser.get(m.user_id) || { total_hours: 0, billable_hours: 0 };
    const effectiveCostRate = m.cost_rate > 0 ? m.cost_rate : budget.default_cost_rate;
    const effectiveBillRate = m.billable_rate > 0 ? m.billable_rate : budget.default_billable_rate;
    const internalCost = Math.round(logged.total_hours * effectiveCostRate * 100) / 100;
    const billableAmount = Math.round(logged.billable_hours * effectiveBillRate * 100) / 100;

    totalHours += logged.total_hours;
    billableHours += logged.billable_hours;
    totalInternalCost += internalCost;
    totalBillableAmount += billableAmount;

    return {
      ...m,
      effective_cost_rate: effectiveCostRate,
      effective_billable_rate: effectiveBillRate,
      total_hours: logged.total_hours,
      billable_hours: logged.billable_hours,
      internal_cost: internalCost,
      billable_amount: billableAmount,
    };
  });

  const consumedPct =
    budget.total_budget > 0
      ? Math.round((totalBillableAmount / budget.total_budget) * 1000) / 10
      : 0;
  const marginAmount = Math.round((totalBillableAmount - totalInternalCost) * 100) / 100;
  const marginPct =
    totalBillableAmount > 0 ? Math.round((marginAmount / totalBillableAmount) * 1000) / 10 : 0;

  return res.json({
    budget,
    summary: {
      total_hours: Math.round(totalHours * 100) / 100,
      billable_hours: Math.round(billableHours * 100) / 100,
      total_internal_cost: Math.round(totalInternalCost * 100) / 100,
      total_billable_amount: Math.round(totalBillableAmount * 100) / 100,
      remaining_budget: Math.round((budget.total_budget - totalBillableAmount) * 100) / 100,
      consumed_pct: consumedPct,
      alert_triggered: budget.total_budget > 0 && consumedPct >= budget.alert_threshold_pct,
      margin_amount: marginAmount,
      margin_pct: marginPct,
    },
    members: breakdown,
  });
}

export async function upsertProjectBudget(req: Request, res: Response) {
  const { companyId, projectId } = req.params;
  const parsed = budgetSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ message: 'Datos de presupuesto inválidos.' });
  const d = parsed.data;

  const { rows } = await db.query(
    `INSERT INTO project_budgets
       (project_id, company_id, currency, total_budget, default_billable_rate, default_cost_rate, alert_threshold_pct, updated_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, NOW())
     ON CONFLICT (project_id) DO UPDATE SET
       currency = EXCLUDED.currency,
       total_budget = EXCLUDED.total_budget,
       default_billable_rate = EXCLUDED.default_billable_rate,
       default_cost_rate = EXCLUDED.default_cost_rate,
       alert_threshold_pct = EXCLUDED.alert_threshold_pct,
       updated_at = NOW()
     RETURNING project_id, currency, total_budget::float AS total_budget,
               default_billable_rate::float AS default_billable_rate,
               default_cost_rate::float AS default_cost_rate,
               alert_threshold_pct, updated_at`,
    [projectId, companyId, d.currency.toUpperCase(), d.total_budget, d.default_billable_rate, d.default_cost_rate, d.alert_threshold_pct]
  );

  return res.json({ message: 'Presupuesto actualizado.', data: rows[0] });
}

export async function upsertMemberRate(req: Request, res: Response) {
  const { companyId, projectId, userId } = req.params;
  const parsed = memberRateSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ message: 'Tarifas inválidas.' });

  const { rows } = await db.query(
    `INSERT INTO project_member_rates (company_id, project_id, user_id, cost_rate, billable_rate, updated_at)
     VALUES ($1, $2, $3, $4, $5, NOW())
     ON CONFLICT (project_id, user_id) DO UPDATE SET
       cost_rate = EXCLUDED.cost_rate,
       billable_rate = EXCLUDED.billable_rate,
       updated_at = NOW()
     RETURNING user_id, cost_rate::float AS cost_rate, billable_rate::float AS billable_rate`,
    [companyId, projectId, userId, parsed.data.cost_rate, parsed.data.billable_rate]
  );

  return res.json({ message: 'Tarifa de colaborador guardada.', data: rows[0] });
}

// =========================================================================
// ROADMAP / GANTT TIMELINE
// =========================================================================

export async function getProjectRoadmap(req: Request, res: Response) {
  const { companyId, projectId } = req.params;

  const [sprintsRes, itemsRes, depsRes] = await Promise.all([
    db.query(
      `SELECT id, name, start_date, end_date, status
       FROM sprints WHERE company_id = $1 AND project_id = $2
       ORDER BY start_date ASC NULLS LAST, created_at ASC`,
      [companyId, projectId]
    ),
    db.query(
      `SELECT wi.id, wi.backlog_order, wi.title, wi.type, wi.state, wi.priority,
              wi.sprint_id, s.name AS sprint_name,
              COALESCE(wi.start_date, s.start_date, wi.created_at::date) AS start_date,
              COALESCE(wi.due_date, s.end_date, (wi.created_at + INTERVAL '7 days')::date) AS due_date,
              wi.original_estimate_hours::float AS original_estimate_hours,
              wi.assigned_to, u.full_name AS assigned_to_name,
              (SELECT COUNT(*)::int FROM work_item_checklists c WHERE c.work_item_id = wi.id) AS checklist_total,
              (SELECT COUNT(*)::int FROM work_item_checklists c WHERE c.work_item_id = wi.id AND c.is_completed = TRUE) AS checklist_done,
              (SELECT ROUND(COALESCE(SUM(l.duration_minutes / 60.0), 0)::numeric, 2)::float
               FROM work_item_time_logs l WHERE l.work_item_id = wi.id) AS logged_hours
       FROM work_items wi
       LEFT JOIN sprints s ON s.id = wi.sprint_id
       LEFT JOIN users u ON u.id = wi.assigned_to
       WHERE wi.company_id = $1 AND wi.project_id = $2
       ORDER BY COALESCE(wi.start_date, s.start_date, wi.created_at::date) ASC, wi.backlog_order ASC
       LIMIT 200`,
      [companyId, projectId]
    ),
    db.query(
      `SELECT id, blocker_id, blocked_id, dependency_type
       FROM work_item_dependencies
       WHERE company_id = $1 AND project_id = $2`,
      [companyId, projectId]
    ),
  ]);

  const today = new Date().toISOString().slice(0, 10);
  const items = itemsRes.rows.map((it) => {
    const dueStr = it.due_date ? new Date(it.due_date).toISOString().slice(0, 10) : null;
    const isCompleted = it.state === 'RESOLVED' || it.state === 'CLOSED';
    const progress =
      isCompleted
        ? 100
        : it.checklist_total > 0
          ? Math.round((it.checklist_done / it.checklist_total) * 100)
          : it.state === 'ACTIVE'
            ? 50
            : 0;
    return {
      ...it,
      start_date: it.start_date ? new Date(it.start_date).toISOString().slice(0, 10) : today,
      due_date: dueStr || today,
      progress,
      is_overdue: Boolean(!isCompleted && dueStr && dueStr < today),
    };
  });

  return res.json({
    sprints: sprintsRes.rows,
    items,
    dependencies: depsRes.rows,
  });
}
