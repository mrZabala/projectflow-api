import { Request, Response } from 'express';
import { db } from '../../config/db';
import {
  AuditSeverity,
  GitPrReviewState,
  GitProvider,
  NotificationType,
} from '../../constants/enums';
import { logAudit } from '../../utils/auditLogger';
import { createNotification } from '../notifications/notificationHelper';
import { decryptWebhookSecret } from './webhookCrypto';
import {
  fetchReviewFiles,
  postReviewComment,
  publishReview,
} from './adapters/code-review.adapters';

async function getReviewContext(companyId: string, projectId: string, pullRequestId: string) {
  const { rows } = await db.query(
    `SELECT pr.id, pr.company_id, pr.project_id, pr.repository_id, pr.provider,
            pr.external_id, pr.title, pr.description, pr.url, pr.author_name,
            pr.author_email, pr.review_state, pr.status, pr.source_branch,
            pr.target_branch, pr.updated_at, pr.linked_work_item_ids,
            COALESCE((
              SELECT jsonb_agg(jsonb_build_object(
                'id', wi.id, 'backlog_order', wi.backlog_order,
                'title', wi.title, 'state', wi.state, 'type', wi.type
              ) ORDER BY wi.backlog_order)
              FROM UNNEST(pr.linked_work_item_ids) AS linked(id)
              JOIN work_items wi
                ON wi.id = linked.id
               AND wi.company_id = pr.company_id
               AND wi.project_id = pr.project_id
            ), '[]'::jsonb) AS work_items,
            r.repo_url, r.api_token_encrypted
     FROM project_pull_requests pr
     JOIN project_repositories r
       ON r.id = pr.repository_id
      AND r.company_id = pr.company_id
      AND r.project_id = pr.project_id
     WHERE pr.id = $1 AND pr.company_id = $2 AND pr.project_id = $3`,
    [pullRequestId, companyId, projectId]
  );
  const row = rows[0];
  if (!row) return null;
  const token = row.api_token_encrypted
    ? decryptWebhookSecret(row.api_token_encrypted)
    : null;
  if (row.api_token_encrypted && !token) {
    throw new Error('No se pudo descifrar el token del repositorio. Vuelve a guardarlo en Configuración.');
  }
  return { ...row, token };
}

export async function listPullRequestFiles(req: Request, res: Response) {
  const context = await getReviewContext(req.params.companyId, req.params.projectId, req.params.prId);
  if (!context) return res.status(404).json({ message: 'Pull Request no encontrado.' });
  if (![GitProvider.GITHUB, GitProvider.GITLAB].includes(context.provider)) {
    return res.status(400).json({ message: 'Code Review solo está disponible para GitHub y GitLab.' });
  }
  const files = await fetchReviewFiles(
    context.provider,
    context.repo_url,
    context.token,
    context.external_id
  );
  return res.json({
    data: {
      pull_request: {
        id: context.id,
        title: context.title,
        description: context.description,
        url: context.url,
        provider: context.provider,
        external_id: context.external_id,
        author_name: context.author_name,
        author_email: context.author_email,
        review_state: context.review_state,
        status: context.status,
        source_branch: context.source_branch,
        target_branch: context.target_branch,
        updated_at: context.updated_at,
        work_items: context.work_items,
        has_api_token: Boolean(context.token),
      },
      files,
    },
  });
}

export async function listPullRequestReviewComments(req: Request, res: Response) {
  const { companyId, projectId, prId } = req.params;
  const context = await getReviewContext(companyId, projectId, prId);
  if (!context) return res.status(404).json({ message: 'Pull Request no encontrado.' });
  const { rows } = await db.query(
    `SELECT c.id, c.file_path, c.line_number, c.body, c.external_comment_id,
            c.created_at, c.author_id, u.full_name AS author_name
     FROM pr_review_comments c
     JOIN users u ON u.id = c.author_id
     WHERE c.pull_request_id = $1 AND c.company_id = $2 AND c.project_id = $3
     ORDER BY c.created_at ASC`,
    [prId, companyId, projectId]
  );
  return res.json({ data: rows });
}

export async function createPullRequestReviewComment(req: Request, res: Response) {
  const { companyId, projectId, prId } = req.params;
  const { file_path, line_number, body } = req.body as {
    file_path?: string;
    line_number?: number;
    body: string;
  };
  const context = await getReviewContext(companyId, projectId, prId);
  if (!context) return res.status(404).json({ message: 'Pull Request no encontrado.' });

  let externalCommentId: string | null = null;
  if (context.token) {
    externalCommentId = await postReviewComment(
      context.provider,
      context.repo_url,
      context.token,
      context.external_id,
      { file_path, line_number, body }
    );
  }
  const { rows } = await db.query(
    `INSERT INTO pr_review_comments (
       company_id, project_id, pull_request_id, author_id,
       file_path, line_number, body, external_comment_id
     )
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
     RETURNING id, file_path, line_number, body, external_comment_id, created_at`,
    [companyId, projectId, prId, req.user!.sub, file_path || null, line_number || null, body, externalCommentId]
  );
  return res.status(201).json({ message: 'Comentario de revisión guardado.', data: rows[0] });
}

export async function submitPullRequestReview(req: Request, res: Response) {
  const { companyId, projectId, prId } = req.params;
  const { decision, summary } = req.body as {
    decision: 'APPROVED' | 'CHANGES_REQUESTED' | 'COMMENT';
    summary?: string;
  };
  const context = await getReviewContext(companyId, projectId, prId);
  if (!context) return res.status(404).json({ message: 'Pull Request no encontrado.' });

  if (context.token) {
    await publishReview(
      context.provider,
      context.repo_url,
      context.token,
      context.external_id,
      decision,
      summary || ''
    );
  }
  const reviewState =
    decision === 'APPROVED'
      ? GitPrReviewState.APPROVED
      : decision === 'CHANGES_REQUESTED'
        ? GitPrReviewState.CHANGES_REQUESTED
        : GitPrReviewState.PENDING;
  const { rows } = await db.query(
    `UPDATE project_pull_requests
     SET review_state = $1, updated_at = NOW()
     WHERE id = $2 AND company_id = $3 AND project_id = $4
     RETURNING id, review_state`,
    [reviewState, prId, companyId, projectId]
  );
  await logAudit(db, req, {
    action: 'PULL_REQUEST_REVIEW_SUBMITTED',
    entityType: 'PULL_REQUEST',
    entityId: prId,
    severity: AuditSeverity.INFO,
    after: { decision, review_state: reviewState, summary: summary || null },
  });

  const recipients = await db.query(
    `SELECT DISTINCT u.id
     FROM users u
     WHERE u.company_id = $1
       AND u.status = 'ACTIVE'
       AND u.id <> $3
       AND (
         ($4::text IS NOT NULL AND LOWER(u.email) = LOWER($4))
         OR EXISTS (
           SELECT 1
           FROM UNNEST($2::uuid[]) AS linked(id)
           JOIN work_items wi
             ON wi.id = linked.id
            AND wi.company_id = $1
            AND wi.project_id = $5
           WHERE wi.assigned_to = u.id
         )
       )`,
    [companyId, context.linked_work_item_ids, req.user!.sub, context.author_email, projectId]
  );
  for (const recipient of recipients.rows) {
    await createNotification(db, {
        companyId,
        projectId,
        userId: recipient.id,
        type: NotificationType.PULL_REQUEST_UPDATED,
        title: 'Nueva revisión de Pull Request',
        message: `${decision === 'APPROVED' ? 'Aprobaron' : decision === 'CHANGES_REQUESTED' ? 'Solicitaron cambios en' : 'Comentaron'} "${context.title}".${summary ? ` ${summary}` : ''}`,
        entityType: 'PULL_REQUEST',
        entityId: context.id,
      });
  }
  return res.json({ message: 'Revisión registrada.', data: rows[0] });
}
