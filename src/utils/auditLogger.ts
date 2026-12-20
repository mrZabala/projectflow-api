import crypto from 'crypto';
import { Request } from 'express';
import { Pool, PoolClient } from 'pg';
import { AuditSeverity } from '../constants/enums';

export type Queryable = Pick<Pool, 'query'> | Pick<PoolClient, 'query'>;

export interface AuditPayload {
  companyId?: string | null;
  projectId?: string | null;
  actorId?: string | null;
  actorRole?: 'SUPER_ADMIN' | 'OWNER' | 'EMPLOYEE' | 'SYSTEM';
  actorEmail?: string | null;
  action: string;
  entityType: string;
  entityId?: string | null;
  before?: Record<string, unknown> | null;
  after?: Record<string, unknown> | null;
  metadata?: Record<string, unknown>;
  severity?: AuditSeverity;
}

function extractClientIp(req?: Request | null): string | null {
  if (!req) return null;
  const fwd = req.headers['x-forwarded-for'];
  if (typeof fwd === 'string' && fwd.trim()) {
    return fwd.split(',')[0].trim();
  }
  if (Array.isArray(fwd) && fwd[0]) return fwd[0].trim();
  return req.ip || req.socket?.remoteAddress || null;
}

function computeLightDiff(
  before?: Record<string, unknown> | null,
  after?: Record<string, unknown> | null
): { before: Record<string, unknown>; after: Record<string, unknown> } | null {
  if (!before && !after) return null;
  const b = before || {};
  const a = after || {};
  const keys = new Set([...Object.keys(b), ...Object.keys(a)]);
  const diffBefore: Record<string, unknown> = {};
  const diffAfter: Record<string, unknown> = {};
  let changed = false;

  for (const key of keys) {
    const bv = b[key] === undefined ? null : b[key];
    const av = a[key] === undefined ? null : a[key];
    if (JSON.stringify(bv) !== JSON.stringify(av)) {
      diffBefore[key] = bv;
      diffAfter[key] = av;
      changed = true;
    }
  }

  return changed ? { before: diffBefore, after: diffAfter } : null;
}

/**
 * Logs an immutable audit event.
 * Never throws when called outside an explicit failing transaction (errors are logged to stderr).
 */
export async function logAudit(
  clientOrDb: Queryable,
  req: Request | null,
  payload: AuditPayload
): Promise<void> {
  try {
    const actorRole =
      payload.actorRole ||
      (req?.user?.account_type as AuditPayload['actorRole']) ||
      'SYSTEM';
    const actorId = payload.actorId !== undefined ? payload.actorId : req?.user?.sub || null;
    const actorEmail =
      payload.actorEmail !== undefined ? payload.actorEmail : req?.user?.email || null;

    const changesJson = computeLightDiff(payload.before, payload.after);
    const requestId =
      (req?.headers['x-request-id'] as string | undefined) ||
      `req_${crypto.randomBytes(6).toString('hex')}`;

    const metadata: Record<string, unknown> = {
      ip: extractClientIp(req),
      user_agent: (req?.headers['user-agent'] as string | undefined) || null,
      request_id: requestId,
      origin: actorRole === 'SYSTEM' ? 'System Engine' : 'Web Client',
      ...(payload.metadata || {}),
    };

    const companyId =
      payload.companyId !== undefined
        ? payload.companyId
        : req?.params?.companyId || req?.user?.company_id || null;
    const projectId =
      payload.projectId !== undefined ? payload.projectId : req?.params?.projectId || null;

    await clientOrDb.query(
      `INSERT INTO audit_logs (
         company_id, project_id, actor_id, actor_role, actor_email,
         action, entity_type, entity_id, changes_json, metadata, severity
       )
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb, $10::jsonb, $11)`,
      [
        companyId,
        projectId,
        actorId,
        actorRole,
        actorEmail,
        payload.action,
        payload.entityType,
        payload.entityId || null,
        changesJson ? JSON.stringify(changesJson) : null,
        JSON.stringify(metadata),
        payload.severity || AuditSeverity.INFO,
      ]
    );
  } catch (err) {
    console.error('[auditLogger] Failed to write audit log:', err);
  }
}
