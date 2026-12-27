import { Request, Response } from 'express';
import { db } from '../../config/db';

function escHtml(v: unknown): string {
  return String(v ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

export async function getAgileChartsReport(req: Request, res: Response) {
  const { companyId, projectId } = req.params;
  const requestedSprintId =
    typeof req.query.sprint_id === 'string' && req.query.sprint_id.trim()
      ? req.query.sprint_id.trim()
      : null;

  // 1. Historical Velocity (last 8 sprints)
  const velocityRes = await db.query(
    `SELECT s.id, s.name, s.status, s.start_date, s.end_date,
            COUNT(wi.id)::int AS total_items,
            COUNT(wi.id) FILTER (WHERE wi.state IN ('RESOLVED', 'CLOSED'))::int AS completed_items,
            COALESCE(SUM(COALESCE(wi.effort, wi.story_points, 1)), 0)::float AS committed_points,
            COALESCE(SUM(COALESCE(wi.effort, wi.story_points, 1)) FILTER (WHERE wi.state IN ('RESOLVED', 'CLOSED')), 0)::float AS completed_points
     FROM sprints s
     LEFT JOIN work_items wi ON wi.sprint_id = s.id AND wi.project_id = s.project_id
     WHERE s.company_id = $1 AND s.project_id = $2
     GROUP BY s.id
     ORDER BY s.start_date ASC NULLS LAST, s.created_at ASC
     LIMIT 8`,
    [companyId, projectId]
  );

  // 2. Burnup / Burndown for target sprint (selected or active or latest)
  const targetSprint =
    velocityRes.rows.find((s) => s.id === requestedSprintId) ||
    velocityRes.rows.find((s) => s.status === 'ACTIVE') ||
    velocityRes.rows[velocityRes.rows.length - 1] ||
    null;

  const burndown: Array<{ date: string; ideal: number; actual_remaining: number; completed: number }> = [];
  if (targetSprint) {
    const start = targetSprint.start_date ? new Date(targetSprint.start_date) : new Date(Date.now() - 13 * 86400_000);
    const end = targetSprint.end_date ? new Date(targetSprint.end_date) : new Date(start.getTime() + 13 * 86400_000);
    const totalPoints = Number(targetSprint.committed_points || 0);

    const { rows: sprintItems } = await db.query(
      `SELECT COALESCE(effort, story_points, 1)::float AS pts, completed_at, state
       FROM work_items
       WHERE company_id = $1 AND project_id = $2 AND sprint_id = $3`,
      [companyId, projectId, targetSprint.id]
    );

    const totalDays = Math.max(1, Math.min(30, Math.round((end.getTime() - start.getTime()) / 86400_000)));
    for (let i = 0; i <= totalDays; i++) {
      const d = new Date(start.getTime() + i * 86400_000);
      const dayEnd = new Date(d);
      dayEnd.setHours(23, 59, 59, 999);

      const completedByDay = sprintItems
        .filter((it) => (it.state === 'RESOLVED' || it.state === 'CLOSED') && it.completed_at && new Date(it.completed_at) <= dayEnd)
        .reduce((sum, it) => sum + Number(it.pts || 0), 0);

      const ideal = Math.max(0, Math.round((totalPoints - (totalPoints * i) / totalDays) * 10) / 10);
      const actualRemaining = Math.max(0, Math.round((totalPoints - completedByDay) * 10) / 10);
      burndown.push({
        date: d.toISOString().slice(0, 10),
        ideal,
        actual_remaining: actualRemaining,
        completed: Math.round(completedByDay * 10) / 10,
      });
    }
  }

  // 3. Cumulative Flow Diagram (last 14 days snapshot)
  const { rows: allItems } = await db.query(
    `SELECT state, created_at, started_at, completed_at
     FROM work_items WHERE company_id = $1 AND project_id = $2`,
    [companyId, projectId]
  );

  const cfd: Array<{ date: string; new_count: number; active_count: number; done_count: number }> = [];
  for (let i = 13; i >= 0; i--) {
    const d = new Date(Date.now() - i * 86400_000);
    const dayEnd = new Date(d);
    dayEnd.setHours(23, 59, 59, 999);
    let newCount = 0;
    let activeCount = 0;
    let doneCount = 0;

    for (const it of allItems) {
      if (new Date(it.created_at) > dayEnd) continue;
      if (it.completed_at && new Date(it.completed_at) <= dayEnd) {
        doneCount++;
      } else if (it.started_at && new Date(it.started_at) <= dayEnd) {
        activeCount++;
      } else {
        newCount++;
      }
    }
    cfd.push({
      date: d.toISOString().slice(0, 10),
      new_count: newCount,
      active_count: activeCount,
      done_count: doneCount,
    });
  }

  return res.json({
    sprint: targetSprint ? { id: targetSprint.id, name: targetSprint.name, status: targetSprint.status } : null,
    burndown,
    velocity: velocityRes.rows,
    cfd,
  });
}

export async function getExecutiveReportHtml(req: Request, res: Response) {
  const { companyId, projectId } = req.params;

  const [projRes, kpiRes, teamRes, budgetRes] = await Promise.all([
    db.query(
      `SELECT p.name, p.description, c.name AS company_name
       FROM projects p JOIN companies c ON c.id = p.company_id
       WHERE p.id = $1 AND p.company_id = $2`,
      [projectId, companyId]
    ),
    db.query(
      `SELECT COUNT(*)::int AS total,
              COUNT(*) FILTER (WHERE state IN ('RESOLVED', 'CLOSED'))::int AS completed,
              COUNT(*) FILTER (WHERE state = 'ACTIVE')::int AS active,
              COUNT(*) FILTER (WHERE type = 'BUG' AND state NOT IN ('RESOLVED', 'CLOSED'))::int AS open_bugs,
              (SELECT ROUND(COALESCE(SUM(duration_minutes / 60.0), 0)::numeric, 2)::float
               FROM work_item_time_logs WHERE project_id = $2 AND company_id = $1) AS logged_hours
       FROM work_items WHERE company_id = $1 AND project_id = $2`,
      [companyId, projectId]
    ),
    db.query(
      `SELECT u.full_name,
              COUNT(wi.id)::int AS assigned,
              COUNT(wi.id) FILTER (WHERE wi.state IN ('RESOLVED', 'CLOSED'))::int AS completed
       FROM work_items wi
       JOIN users u ON u.id = wi.assigned_to
       WHERE wi.company_id = $1 AND wi.project_id = $2
       GROUP BY u.id, u.full_name
       ORDER BY completed DESC, assigned DESC
       LIMIT 15`,
      [companyId, projectId]
    ),
    db.query(
      `SELECT currency, total_budget::float AS total_budget
       FROM project_budgets WHERE project_id = $1 AND company_id = $2`,
      [projectId, companyId]
    ),
  ]);

  const proj = projRes.rows[0];
  if (!proj) return res.status(404).send('Proyecto no encontrado.');
  const kpi = kpiRes.rows[0] || { total: 0, completed: 0, active: 0, open_bugs: 0, logged_hours: 0 };
  const pct = kpi.total > 0 ? Math.round((kpi.completed / kpi.total) * 100) : 0;
  const budget = budgetRes.rows[0];

  const teamRows = teamRes.rows
    .map(
      (r) => `<tr>
        <td>${escHtml(r.full_name)}</td>
        <td style="text-align:right">${r.assigned}</td>
        <td style="text-align:right">${r.completed}</td>
        <td style="text-align:right">${r.assigned > 0 ? Math.round((r.completed / r.assigned) * 100) : 0}%</td>
      </tr>`
    )
    .join('');

  const html = `<!doctype html>
<html lang="es"><head><meta charset="utf-8" />
<title>Reporte Ejecutivo - ${escHtml(proj.name)}</title>
<style>
  body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; color: #0f172a; margin: 32px; }
  .header { display:flex; justify-content:space-between; align-items:flex-start; border-bottom:2px solid #0f172a; padding-bottom:14px; margin-bottom:24px; }
  .kpis { display:grid; grid-template-columns: repeat(5, 1fr); gap:12px; margin-bottom:24px; }
  .card { border:1px solid #cbd5e1; border-radius:10px; padding:12px; background:#f8fafc; }
  .card .lbl { font-size:11px; color:#64748b; text-transform:uppercase; }
  .card .val { font-size:22px; font-weight:800; margin-top:4px; }
  table { width:100%; border-collapse:collapse; margin-top:12px; font-size:13px; }
  th, td { border-bottom:1px solid #e2e8f0; padding:8px 10px; text-align:left; }
  th { background:#f1f5f9; font-size:11px; text-transform:uppercase; color:#475569; }
  @media print { .no-print { display:none; } }
</style></head><body>
  <div class="header">
    <div>
      <div style="font-size:12px;color:#475569;font-weight:700">${escHtml(proj.company_name)} · TamoEnWork</div>
      <h1 style="margin:4px 0">Reporte Ejecutivo: ${escHtml(proj.name)}</h1>
      <div style="font-size:12px;color:#64748b">Generado el ${new Date().toLocaleString('es-DO')}</div>
    </div>
    <button class="no-print" onclick="window.print()" style="padding:8px 16px;background:#2563eb;color:#fff;border:none;border-radius:8px;font-weight:700;cursor:pointer">
      Imprimir / Guardar PDF
    </button>
  </div>
  <div class="kpis">
    <div class="card"><div class="lbl">Avance Global</div><div class="val">${pct}%</div></div>
    <div class="card"><div class="lbl">Completados / Total</div><div class="val">${kpi.completed}/${kpi.total}</div></div>
    <div class="card"><div class="lbl">En Progreso</div><div class="val">${kpi.active}</div></div>
    <div class="card"><div class="lbl">Bugs Abiertos</div><div class="val" style="color:#dc2626">${kpi.open_bugs}</div></div>
    <div class="card"><div class="lbl">Horas Registradas</div><div class="val">${kpi.logged_hours}h</div></div>
  </div>
  ${budget ? `<p style="font-size:13px"><strong>Presupuesto Configurado:</strong> ${escHtml(budget.currency)} ${Number(budget.total_budget).toLocaleString()}</p>` : ''}
  <h3>Rendimiento por Colaborador</h3>
  <table>
    <thead><tr><th>Colaborador</th><th style="text-align:right">Asignadas</th><th style="text-align:right">Completadas</th><th style="text-align:right">Efectividad</th></tr></thead>
    <tbody>${teamRows || '<tr><td colspan="4">Sin asignaciones registradas.</td></tr>'}</tbody>
  </table>
</body></html>`;

  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  return res.send(html);
}
