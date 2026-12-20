import { Request, Response } from 'express';
import { AuditSeverity } from '../../constants/enums';
import { db } from '../../config/db';
import { logAudit } from '../../utils/auditLogger';
import {
  createAutomationRuleSchema,
  isValidAutomationPair,
  updateAutomationRuleSchema,
} from './automations.schemas';
import { checkStaleWorkItems } from './automationEngine';

export async function listAutomationRules(req: Request, res: Response) {
  const { companyId, projectId } = req.params;
  const { rows } = await db.query(
    `SELECT id, company_id, project_id, name, trigger_type, action_type,
            is_enabled, created_by, created_at, updated_at
     FROM project_automation_rules
     WHERE company_id = $1 AND project_id = $2
     ORDER BY created_at DESC`,
    [companyId, projectId]
  );
  return res.json({ data: rows });
}

export async function createAutomationRule(req: Request, res: Response) {
  const parsed = createAutomationRuleSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({
      message: 'Datos de automatización inválidos.',
      errors: parsed.error.flatten().fieldErrors,
    });
  }
  if (!isValidAutomationPair(parsed.data.trigger_type, parsed.data.action_type)) {
    return res.status(400).json({ message: 'La acción seleccionada no aplica a este disparador.' });
  }
  const { companyId, projectId } = req.params;
  const user = req.user!;
  const { rows } = await db.query(
    `INSERT INTO project_automation_rules
       (company_id, project_id, name, trigger_type, action_type, is_enabled, created_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7)
     RETURNING id, company_id, project_id, name, trigger_type, action_type,
               is_enabled, created_by, created_at, updated_at`,
    [
      companyId,
      projectId,
      parsed.data.name,
      parsed.data.trigger_type,
      parsed.data.action_type,
      parsed.data.is_enabled,
      user.sub,
    ]
  );
  await logAudit(db, req, {
    companyId,
    projectId,
    action: 'AUTOMATION_RULE_CREATED',
    entityType: 'AUTOMATION_RULE',
    entityId: rows[0].id,
    after: {
      name: rows[0].name,
      trigger_type: rows[0].trigger_type,
      action_type: rows[0].action_type,
      is_enabled: rows[0].is_enabled,
    },
    severity: AuditSeverity.INFO,
  });
  return res.status(201).json({ message: 'Regla creada.', data: rows[0] });
}

export async function updateAutomationRule(req: Request, res: Response) {
  const parsed = updateAutomationRuleSchema.safeParse(req.body);
  if (!parsed.success || Object.keys(parsed.success ? parsed.data : {}).length === 0) {
    return res.status(400).json({
      message: 'Indica al menos un campo válido para actualizar.',
      errors: parsed.success ? undefined : parsed.error.flatten().fieldErrors,
    });
  }
  const { companyId, projectId, ruleId } = req.params;
  const beforeResult = await db.query(
    `SELECT id, name, trigger_type, action_type, is_enabled
     FROM project_automation_rules
     WHERE id = $1 AND company_id = $2 AND project_id = $3`,
    [ruleId, companyId, projectId]
  );
  const before = beforeResult.rows[0];
  if (!before) return res.status(404).json({ message: 'Regla no encontrada.' });
  const nextTrigger = parsed.data.trigger_type || before.trigger_type;
  const nextAction = parsed.data.action_type || before.action_type;
  if (!isValidAutomationPair(nextTrigger, nextAction)) {
    return res.status(400).json({ message: 'La acción seleccionada no aplica a este disparador.' });
  }
  const { rows } = await db.query(
    `UPDATE project_automation_rules
     SET name = COALESCE($1, name),
         trigger_type = COALESCE($2, trigger_type),
         action_type = COALESCE($3, action_type),
         is_enabled = COALESCE($4, is_enabled),
         updated_at = NOW()
     WHERE id = $5 AND company_id = $6 AND project_id = $7
     RETURNING id, company_id, project_id, name, trigger_type, action_type,
               is_enabled, created_by, created_at, updated_at`,
    [
      parsed.data.name ?? null,
      parsed.data.trigger_type ?? null,
      parsed.data.action_type ?? null,
      parsed.data.is_enabled ?? null,
      ruleId,
      companyId,
      projectId,
    ]
  );
  await logAudit(db, req, {
    companyId,
    projectId,
    action: 'AUTOMATION_RULE_UPDATED',
    entityType: 'AUTOMATION_RULE',
    entityId: ruleId,
    before,
    after: rows[0],
    severity: AuditSeverity.INFO,
  });
  return res.json({ message: 'Regla actualizada.', data: rows[0] });
}

export async function deleteAutomationRule(req: Request, res: Response) {
  const { companyId, projectId, ruleId } = req.params;
  const { rows } = await db.query(
    `DELETE FROM project_automation_rules
     WHERE id = $1 AND company_id = $2 AND project_id = $3
     RETURNING id, name, trigger_type, action_type, is_enabled`,
    [ruleId, companyId, projectId]
  );
  if (!rows[0]) return res.status(404).json({ message: 'Regla no encontrada.' });
  await logAudit(db, req, {
    companyId,
    projectId,
    action: 'AUTOMATION_RULE_DELETED',
    entityType: 'AUTOMATION_RULE',
    entityId: ruleId,
    before: rows[0],
    severity: AuditSeverity.WARNING,
  });
  return res.json({ message: 'Regla eliminada.' });
}

export async function runStaleWorkItemCheck(req: Request, res: Response) {
  const result = await checkStaleWorkItems(req.params.companyId, req.params.projectId);
  return res.json({ data: result });
}
