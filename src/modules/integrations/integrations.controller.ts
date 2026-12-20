import { Request, Response } from 'express';
import { db } from '../../config/db';
import {
  AuditSeverity,
  GitLinkType,
  GitProvider,
  GitPrCheckState,
  GitPrReviewState,
  GitPrStatus,
  NotificationType,
  WorkItemState,
} from '../../constants/enums';
import { logAudit } from '../../utils/auditLogger';
import { createNotification } from '../../utils/notificationLogger';
import { evaluateAndAssignNextTasks } from '../auto-assign/autoAssignService';
import {
  encryptWebhookSecret,
  generateWebhookSecret,
  verifyWebhookSignature,
} from './webhookCrypto';
import { githubAdapter } from './adapters/github.adapter';
import { gitlabAdapter } from './adapters/gitlab.adapter';
import { bitbucketAdapter } from './adapters/bitbucket.adapter';
import { genericAdapter } from './adapters/generic.adapter';
import { GitWebhookAdapter } from './adapters/types';
import { ACCESSIBLE_PROJECTS_CTE } from './pull-requests.controller';
import { onPullRequestMergedToDefault } from '../automations/automationEngine';
import { dispatchOutboundWebhook } from '../outbound-webhooks/outboundWebhooks.service';

const ADAPTERS: Record<GitProvider, GitWebhookAdapter> = {
  [GitProvider.GITHUB]: githubAdapter,
  [GitProvider.GITLAB]: gitlabAdapter,
  [GitProvider.BITBUCKET]: bitbucketAdapter,
  [GitProvider.AZURE_REPOS]: genericAdapter,
  [GitProvider.GENERIC]: genericAdapter,
};

function getPublicApiBase(req: Request): string {
  if (process.env.PUBLIC_API_URL) return process.env.PUBLIC_API_URL.replace(/\/$/, '');
  const proto = (req.headers['x-forwarded-proto'] as string) || req.protocol || 'http';
  const host = req.get('host') || 'localhost:4000';
  return `${proto}://${host}`;
}

function buildWebhookUrl(req: Request, provider: string, repoId: string): string {
  return `${getPublicApiBase(req)}/api/webhooks/git/${provider.toLowerCase()}/${repoId}`;
}

function extractWorkItemOrders(text: string): { all: Set<number>; closing: Set<number> } {
  const all = new Set<number>();
  const closing = new Set<number>();
  if (!text) return { all, closing };

  const refRegex = /(?:PF-|#)(\d+)/gi;
  let m: RegExpExecArray | null;
  while ((m = refRegex.exec(text)) !== null) {
    const num = Number(m[1]);
    if (Number.isInteger(num) && num > 0) all.add(num);
  }

  const closeRegex = /\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?)\s+(?:PF-|#)(\d+)/gi;
  while ((m = closeRegex.exec(text)) !== null) {
    const num = Number(m[1]);
    if (Number.isInteger(num) && num > 0) {
      all.add(num);
      closing.add(num);
    }
  }

  return { all, closing };
}

function buildBranchUrl(provider: GitProvider, repoUrl: string, branch: string): string {
  const clean = repoUrl.replace(/\/$/, '');
  if (provider === GitProvider.GITLAB) return `${clean}/-/tree/${branch}`;
  if (provider === GitProvider.BITBUCKET) return `${clean}/src/${branch}`;
  if (provider === GitProvider.AZURE_REPOS) return `${clean}?version=GB${encodeURIComponent(branch)}`;
  return `${clean}/tree/${branch}`;
}

export async function listRepositories(req: Request, res: Response) {
  const { companyId, projectId } = req.params;
  const { rows } = await db.query(
    `SELECT id, company_id, project_id, provider, name, repo_url, default_branch,
            auto_transition_on_merge, smart_linking_enabled, status, last_event_at,
            (api_token_encrypted IS NOT NULL) AS has_api_token, created_at
     FROM project_repositories
     WHERE company_id = $1 AND project_id = $2
     ORDER BY created_at DESC`,
    [companyId, projectId]
  );

  const data = rows.map((r) => ({
    ...r,
    webhook_url: buildWebhookUrl(req, r.provider, r.id),
  }));

  return res.json({ data });
}

export async function listCompanyRepositories(req: Request, res: Response) {
  const { companyId } = req.params;
  const user = req.user!;
  const { rows } = await db.query(
    `${ACCESSIBLE_PROJECTS_CTE}
     company_repositories AS (
       SELECT r.id, r.company_id, r.project_id, p.name AS project_name, p.status AS project_status,
              r.provider, r.name, r.repo_url, r.default_branch, r.auto_transition_on_merge,
              r.smart_linking_enabled, r.status, r.last_event_at,
              (r.api_token_encrypted IS NOT NULL) AS has_api_token, r.created_at
       FROM project_repositories r
       JOIN projects p ON p.id = r.project_id AND p.company_id = r.company_id
       WHERE r.company_id = $1
         AND r.project_id IN (SELECT id FROM accessible_projects)
     )
     SELECT * FROM company_repositories
     ORDER BY project_name, name`,
    [companyId, user.sub, user.account_type]
  );
  return res.json({ data: rows });
}

export async function createRepository(req: Request, res: Response) {
  const { companyId, projectId } = req.params;
  const { provider, name, repo_url, default_branch, auto_transition_on_merge } = req.body;
  const userId = req.user!.sub;

  const plainSecret = generateWebhookSecret();
  const encryptedSecret = encryptWebhookSecret(plainSecret);

  const { rows } = await db.query(
    `INSERT INTO project_repositories (
       company_id, project_id, provider, name, repo_url, default_branch,
       webhook_secret_hash, auto_transition_on_merge, created_by
     )
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
     RETURNING id, company_id, project_id, provider, name, repo_url, default_branch,
             auto_transition_on_merge, smart_linking_enabled, status, last_event_at, created_at`,
    [
      companyId,
      projectId,
      provider,
      name,
      repo_url.replace(/\/$/, ''),
      default_branch,
      encryptedSecret,
      auto_transition_on_merge,
      userId,
    ]
  );

  const repo = rows[0];
  await logAudit(db, req, {
    action: 'REPOSITORY_CONNECTED',
    entityType: 'PROJECT',
    entityId: repo.id,
    after: { provider, name, default_branch, auto_transition_on_merge },
    metadata: { entity_label: `${provider}: ${name}` },
  });

  return res.status(201).json({
    message: 'Repositorio conectado. Copia el Webhook Secret ahora; no se volverá a mostrar.',
    data: {
      ...repo,
      webhook_url: buildWebhookUrl(req, repo.provider, repo.id),
      webhook_secret: plainSecret,
    },
  });
}

export async function updateRepository(req: Request, res: Response) {
  const { companyId, projectId, repoId } = req.params;
  const fields: { column: string; value: unknown }[] = [
    { column: 'default_branch', value: req.body.default_branch },
    { column: 'auto_transition_on_merge', value: req.body.auto_transition_on_merge },
    { column: 'smart_linking_enabled', value: req.body.smart_linking_enabled },
    { column: 'status', value: req.body.status },
  ].filter((field) => field.value !== undefined);
  if (req.body.api_token !== undefined) {
    fields.push({
      column: 'api_token_encrypted',
      value: req.body.api_token === null ? null : encryptWebhookSecret(req.body.api_token),
    });
  }
  const values = fields.map((field) => field.value);
  values.push(repoId, companyId, projectId);

  const assignments = fields.map(
    (field, index) => `${field.column} = $${index + 1}`
  );
  const { rows } = await db.query(
    `UPDATE project_repositories
     SET ${assignments.join(', ')}
     WHERE id = $${values.length - 2}
       AND company_id = $${values.length - 1}
       AND project_id = $${values.length}
     RETURNING id, company_id, project_id, provider, name, repo_url, default_branch,
               auto_transition_on_merge, smart_linking_enabled, status, last_event_at,
               (api_token_encrypted IS NOT NULL) AS has_api_token, created_at`,
    values
  );
  if (rows.length === 0) {
    return res.status(404).json({ message: 'Repositorio no encontrado en este proyecto.' });
  }

  await logAudit(db, req, {
    action: 'REPOSITORY_SETTINGS_UPDATED',
    entityType: 'PROJECT',
    entityId: repoId,
    after: Object.fromEntries(
      fields
        .filter((field) => field.column !== 'api_token_encrypted')
        .map((field) => [field.column, field.value])
    ),
    metadata: {
      entity_label: `${rows[0].provider}: ${rows[0].name}`,
      ...(req.body.api_token === null
        ? { api_token_configured: false }
        : req.body.api_token !== undefined
          ? { api_token_configured: true }
          : {}),
    },
  });

  return res.json({ message: 'Configuración del repositorio actualizada.', data: rows[0] });
}

export async function diagnoseRepositoryWebhook(req: Request, res: Response) {
  const { companyId, projectId, repoId } = req.params;
  const { rows } = await db.query(
    `SELECT id, provider, name, status, last_event_at
     FROM project_repositories
     WHERE id = $1 AND company_id = $2 AND project_id = $3`,
    [repoId, companyId, projectId]
  );
  if (!rows.length) {
    return res.status(404).json({ message: 'Repositorio no encontrado en este proyecto.' });
  }

  const repository = rows[0];
  return res.json({
    data: {
      repository_id: repository.id,
      provider: repository.provider,
      status: repository.status,
      webhook_url: buildWebhookUrl(req, repository.provider, repository.id),
      last_event_at: repository.last_event_at,
      has_received_events: repository.last_event_at !== null,
    },
    message: repository.last_event_at
      ? 'El repositorio ya recibió webhooks.'
      : 'Aún no se ha recibido ningún webhook. Verifica la URL y el secreto en el proveedor.',
  });
}

export async function deleteRepository(req: Request, res: Response) {
  const { companyId, projectId, repoId } = req.params;
  const { rows } = await db.query(
    `DELETE FROM project_repositories
     WHERE id = $1 AND company_id = $2 AND project_id = $3
     RETURNING id, provider, name`,
    [repoId, companyId, projectId]
  );
  if (rows.length === 0) {
    return res.status(404).json({ message: 'Repositorio no encontrado en este proyecto.' });
  }

  await logAudit(db, req, {
    action: 'REPOSITORY_DISCONNECTED',
    entityType: 'PROJECT',
    entityId: repoId,
    severity: AuditSeverity.WARNING,
    metadata: { entity_label: `${rows[0].provider}: ${rows[0].name}` },
  });

  return res.json({ message: 'Repositorio desconectado correctamente.' });
}

export async function listWorkItemDevLinks(req: Request, res: Response) {
  const { companyId, projectId, itemId } = req.params;
  const { rows } = await db.query(
    `SELECT dl.id, dl.repository_id, dl.provider, dl.link_type, dl.external_id,
            dl.title, dl.url, dl.author_name, dl.author_email, dl.pr_status, dl.created_at,
            r.name AS repository_name
     FROM work_item_dev_links dl
     LEFT JOIN project_repositories r ON r.id = dl.repository_id
     WHERE dl.company_id = $1 AND dl.project_id = $2 AND dl.work_item_id = $3
     ORDER BY dl.created_at DESC`,
    [companyId, projectId, itemId]
  );
  return res.json({ data: rows });
}

export async function createManualDevLink(req: Request, res: Response) {
  const { companyId, projectId, itemId } = req.params;
  const { repository_id, provider, link_type, external_id, title, url, pr_status } = req.body;

  const itemCheck = await db.query(
    `SELECT 1 FROM work_items WHERE id = $1 AND company_id = $2 AND project_id = $3`,
    [itemId, companyId, projectId]
  );
  if (itemCheck.rows.length === 0) {
    return res.status(404).json({ message: 'Work Item no encontrado en este proyecto.' });
  }

  let resolvedProvider = provider;
  if (repository_id) {
    const repoCheck = await db.query(
      `SELECT provider FROM project_repositories WHERE id = $1 AND project_id = $2`,
      [repository_id, projectId]
    );
    if (repoCheck.rows.length === 0) {
      return res.status(404).json({ message: 'Repositorio no encontrado en este proyecto.' });
    }
    resolvedProvider = repoCheck.rows[0].provider;
  }

  try {
    const { rows } = await db.query(
      `INSERT INTO work_item_dev_links (
         company_id, project_id, work_item_id, repository_id, provider,
         link_type, external_id, title, url, author_name, author_email, pr_status
       )
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
       RETURNING id, repository_id, provider, link_type, external_id, title, url,
                 author_name, author_email, pr_status, created_at`,
      [
        companyId,
        projectId,
        itemId,
        repository_id || null,
        resolvedProvider,
        link_type,
        external_id,
        title,
        url,
        req.user?.email || null,
        req.user?.email || null,
        link_type === GitLinkType.PULL_REQUEST ? pr_status || GitPrStatus.OPEN : null,
      ]
    );
    return res.status(201).json({ message: 'Vínculo de desarrollo agregado.', data: rows[0] });
  } catch (err: any) {
    if (err?.code === '23505') {
      return res.status(409).json({ message: 'Ese vínculo ya existe en esta tarea.' });
    }
    throw err;
  }
}

export async function deleteManualDevLink(req: Request, res: Response) {
  const { companyId, projectId, itemId, linkId } = req.params;
  const { rowCount } = await db.query(
    `DELETE FROM work_item_dev_links
     WHERE id = $1 AND work_item_id = $2 AND company_id = $3 AND project_id = $4`,
    [linkId, itemId, companyId, projectId]
  );
  if (!rowCount) return res.status(404).json({ message: 'Vínculo no encontrado.' });
  return res.json({ message: 'Vínculo eliminado.' });
}

export async function handleGitWebhook(req: Request, res: Response) {
  const providerParam = String(req.params.provider || '').toUpperCase() as GitProvider;
  const { repoId } = req.params;

  if (!Object.values(GitProvider).includes(providerParam)) {
    return res.status(400).json({ message: 'Proveedor Git no soportado.' });
  }

  const repoRes = await db.query(
    `SELECT * FROM project_repositories
     WHERE id = $1 AND provider = $2 AND status = 'ACTIVE'`,
    [repoId, providerParam]
  );
  if (repoRes.rows.length === 0) {
    return res.status(404).json({ message: 'Repositorio no encontrado o desconectado.' });
  }
  const repo = repoRes.rows[0];

  const rawBody: Buffer = (req as any).rawBody || Buffer.from(JSON.stringify(req.body || {}));
  const valid = verifyWebhookSignature(providerParam, req, rawBody, repo.webhook_secret_hash);
  if (!valid) {
    return res.status(401).json({ message: 'Firma o token de webhook inválido.' });
  }

  // Update last_event_at immediately
  await db.query(`UPDATE project_repositories SET last_event_at = NOW() WHERE id = $1`, [repo.id]);

  const adapter = ADAPTERS[providerParam];
  const normalized = adapter(req.headers, req.body, repo.repo_url);
  if (normalized.event_type === 'GIT_OTHER') {
    return res.json({ message: 'Evento recibido (ignorado).', event_type: 'GIT_OTHER' });
  }

  // Collect all candidate backlog_orders and closing orders
  const allOrders = new Set<number>();
  const closingOrders = new Set<number>();

  const branchRefs = normalized.branch ? extractWorkItemOrders(normalized.branch) : { all: new Set<number>(), closing: new Set<number>() };
  branchRefs.all.forEach((n) => allOrders.add(n));

  for (const c of normalized.commits) {
    const refs = extractWorkItemOrders(c.message);
    refs.all.forEach((n) => allOrders.add(n));
    if (normalized.branch === repo.default_branch) {
      refs.closing.forEach((n) => closingOrders.add(n));
    }
  }

  if (normalized.pull_request) {
    const pr = normalized.pull_request;
    const refs = extractWorkItemOrders(`${pr.title} ${pr.description} ${pr.source_branch}`);
    refs.all.forEach((n) => allOrders.add(n));
    if (pr.status === GitPrStatus.MERGED && pr.target_branch === repo.default_branch) {
      refs.all.forEach((n) => closingOrders.add(n));
    }
  }

  const itemsRes = allOrders.size > 0
    ? await db.query(
    `SELECT id, backlog_order, type, title, state, assigned_to
     FROM work_items
     WHERE company_id = $1 AND project_id = $2 AND backlog_order = ANY($3::int[])`,
    [repo.company_id, repo.project_id, Array.from(allOrders)]
      )
    : { rows: [] };
  const byOrder = new Map<number, (typeof itemsRes.rows)[number]>();
  for (const wi of itemsRes.rows) byOrder.set(Number(wi.backlog_order), wi);

  for (const commit of normalized.commits) {
    const sha = String(commit.sha || '').trim().slice(0, 100);
    if (!sha) continue;

    const linkedOrders = new Set(branchRefs.all);
    extractWorkItemOrders(commit.message).all.forEach((order) => linkedOrders.add(order));
    const linkedWorkItemIds = [...linkedOrders]
      .map((order) => byOrder.get(order)?.id)
      .filter((id): id is string => Boolean(id));
    const committedAt =
      commit.committed_at && !Number.isNaN(Date.parse(commit.committed_at))
        ? new Date(commit.committed_at).toISOString()
        : null;

    await db.query(
      `INSERT INTO project_commits (
         company_id, project_id, repository_id, provider, sha, short_sha, branch,
         message, url, author_name, author_email, files_added, files_modified,
         files_removed, linked_work_item_ids, committed_at
       )
       VALUES (
         $1, $2, $3, $4, $5, $6, $7, $8, NULLIF($9, ''), $10, $11,
         COALESCE($12::text[], '{}'::text[]), COALESCE($13::text[], '{}'::text[]),
         COALESCE($14::text[], '{}'::text[]), $15::uuid[],
         COALESCE($16::timestamptz, NOW())
       )
       ON CONFLICT (repository_id, sha) DO UPDATE SET
         branch = CASE WHEN EXCLUDED.branch = 'unknown'
           THEN project_commits.branch ELSE EXCLUDED.branch END,
         message = EXCLUDED.message,
         url = COALESCE(EXCLUDED.url, project_commits.url),
         author_name = COALESCE(EXCLUDED.author_name, project_commits.author_name),
         author_email = COALESCE(EXCLUDED.author_email, project_commits.author_email),
         files_added = CASE WHEN $12::text[] IS NULL
           THEN project_commits.files_added ELSE EXCLUDED.files_added END,
         files_modified = CASE WHEN $13::text[] IS NULL
           THEN project_commits.files_modified ELSE EXCLUDED.files_modified END,
         files_removed = CASE WHEN $14::text[] IS NULL
           THEN project_commits.files_removed ELSE EXCLUDED.files_removed END,
         linked_work_item_ids = ARRAY(
           SELECT DISTINCT linked_item_id
           FROM UNNEST(
             COALESCE(project_commits.linked_work_item_ids, '{}'::uuid[])
             || EXCLUDED.linked_work_item_ids
           ) AS linked_item(linked_item_id)
         ),
         committed_at = CASE WHEN $16::timestamptz IS NULL
           THEN project_commits.committed_at ELSE EXCLUDED.committed_at END`,
      [
        repo.company_id,
        repo.project_id,
        repo.id,
        repo.provider,
        sha,
        sha.slice(0, 16),
        String(normalized.branch || 'unknown').slice(0, 150),
        String(commit.message || ''),
        String(commit.url || '').slice(0, 500),
        commit.author_name?.slice(0, 150) || null,
        commit.author_email?.slice(0, 255) || null,
        commit.files_added ?? null,
        commit.files_modified ?? null,
        commit.files_removed ?? null,
        linkedWorkItemIds,
        committedAt,
      ]
    );
  }

  if (allOrders.size === 0 && !normalized.pull_request) {
    return res.json({
      message: normalized.commits.length
        ? 'Commits guardados; no se detectaron referencias a Work Items.'
        : 'Webhook procesado; no se detectaron referencias a Work Items.',
      event_type: normalized.event_type,
      linked_count: 0,
    });
  }

  type ExistingPrLink = {
    id: string;
    work_item_id: string | null;
    pr_status: GitPrStatus | null;
    review_state: GitPrReviewState;
    checks_state: GitPrCheckState;
    assigned_to: string | null;
    backlog_order: number | null;
    type: string | null;
    title: string | null;
    state: WorkItemState | null;
  };
  const existingPrLinks: ExistingPrLink[] = normalized.pull_request
    ? (
        await db.query<ExistingPrLink>(
          `SELECT dl.id, dl.work_item_id, dl.pr_status, dl.review_state, dl.checks_state,
                  wi.assigned_to, wi.backlog_order, wi.type, wi.title, wi.state
           FROM work_item_dev_links dl
           LEFT JOIN work_items wi
             ON wi.id = dl.work_item_id
            AND wi.company_id = dl.company_id
            AND wi.project_id = dl.project_id
           WHERE dl.company_id = $1 AND dl.project_id = $2
             AND dl.repository_id = $3 AND dl.link_type = $4 AND dl.external_id = $5`,
          [
            repo.company_id,
            repo.project_id,
            repo.id,
            GitLinkType.PULL_REQUEST,
            normalized.pull_request.number,
          ]
        )
      ).rows
    : [];
  const existingByWorkItem = new Map(
    existingPrLinks.map((link) => [link.work_item_id || '__unlinked__', link])
  );

  let linkedCount = 0;
  let transitionedCount = 0;

  // Insert branch link if referenced in branch name
  if (repo.smart_linking_enabled && normalized.branch && branchRefs.all.size > 0) {
    const branchUrl = buildBranchUrl(providerParam, repo.repo_url, normalized.branch);
    for (const order of branchRefs.all) {
      const wi = byOrder.get(order);
      if (!wi) continue;
      const r = await db.query(
        `INSERT INTO work_item_dev_links (
           company_id, project_id, work_item_id, repository_id, provider,
           link_type, external_id, title, url
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
         ON CONFLICT DO NOTHING`,
        [
          repo.company_id,
          repo.project_id,
          wi.id,
          repo.id,
          repo.provider,
          GitLinkType.BRANCH,
          normalized.branch,
          normalized.branch,
          branchUrl,
        ]
      );
      linkedCount += r.rowCount || 0;
    }
  }

  // Insert commit links
  if (repo.smart_linking_enabled) {
    for (const c of normalized.commits) {
      const refs = extractWorkItemOrders(c.message);
      const shortMsg = c.message.split('\n')[0].slice(0, 280);
      for (const order of refs.all) {
        const wi = byOrder.get(order);
        if (!wi) continue;
        const r = await db.query(
          `INSERT INTO work_item_dev_links (
             company_id, project_id, work_item_id, repository_id, provider,
             link_type, external_id, title, url, author_name, author_email
           )
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
           ON CONFLICT DO NOTHING`,
          [
            repo.company_id,
            repo.project_id,
            wi.id,
            repo.id,
            repo.provider,
            GitLinkType.COMMIT,
            c.sha,
            `${c.sha.slice(0, 7)} — ${shortMsg}`,
            c.url,
            c.author_name,
            c.author_email,
          ]
        );
        linkedCount += r.rowCount || 0;
      }
    }
  }

  // Upsert the PR itself and each referenced Work Item link atomically.
  if (normalized.pull_request) {
    const pr = normalized.pull_request;
    const prItems = new Map<string, (typeof itemsRes.rows)[number]>();
    if (repo.smart_linking_enabled) {
      const refs = extractWorkItemOrders(`${pr.title} ${pr.description} ${pr.source_branch}`);
      for (const order of refs.all) {
        const wi = byOrder.get(order);
        if (wi) prItems.set(wi.id, wi);
      }
    }
    for (const link of existingPrLinks) {
      if (link.work_item_id && link.backlog_order !== null) {
        const wi = byOrder.get(Number(link.backlog_order));
        if (wi) prItems.set(wi.id, wi);
        else {
          prItems.set(link.work_item_id, {
            id: link.work_item_id,
            backlog_order: link.backlog_order,
            type: link.type || '',
            title: link.title || '',
            state: link.state || WorkItemState.NEW,
            assigned_to: link.assigned_to,
          });
        }
      }
    }

    const linkedWorkItemIds = [...prItems.keys()];
    await db.query(
      `INSERT INTO project_pull_requests (
         company_id, project_id, repository_id, provider, external_id, title,
         description, url, source_branch, target_branch, author_name, author_email,
         author_avatar, status, review_state, checks_state, is_draft,
         linked_work_item_ids
       )
       VALUES (
         $1, $2, $3, $4, $5, $6, $7, $8, NULLIF($9, ''), NULLIF($10, ''),
         $11, $12, $13, $14, COALESCE($15, 'PENDING'),
         COALESCE($16, 'PENDING'), COALESCE($17, FALSE), $18::uuid[]
       )
       ON CONFLICT (repository_id, external_id) DO UPDATE SET
         title = EXCLUDED.title,
         description = COALESCE(EXCLUDED.description, project_pull_requests.description),
         url = EXCLUDED.url,
         source_branch = COALESCE(EXCLUDED.source_branch, project_pull_requests.source_branch),
         target_branch = COALESCE(EXCLUDED.target_branch, project_pull_requests.target_branch),
         author_name = COALESCE(EXCLUDED.author_name, project_pull_requests.author_name),
         author_email = COALESCE(EXCLUDED.author_email, project_pull_requests.author_email),
         author_avatar = COALESCE(EXCLUDED.author_avatar, project_pull_requests.author_avatar),
         status = EXCLUDED.status,
         review_state = COALESCE($15, project_pull_requests.review_state),
         checks_state = COALESCE($16, project_pull_requests.checks_state),
         is_draft = COALESCE($17, project_pull_requests.is_draft),
         linked_work_item_ids = ARRAY(
           SELECT DISTINCT linked_item_id
           FROM UNNEST(
             COALESCE(project_pull_requests.linked_work_item_ids, '{}'::uuid[])
             || EXCLUDED.linked_work_item_ids
           ) AS linked_item(linked_item_id)
         ),
         updated_at = NOW()`,
      [
        repo.company_id,
        repo.project_id,
        repo.id,
        repo.provider,
        String(pr.number).slice(0, 100),
        String(pr.title || `PR #${pr.number}`).slice(0, 300),
        pr.description || null,
        String(pr.url || '').slice(0, 500),
        String(pr.source_branch || '').slice(0, 150),
        String(pr.target_branch || '').slice(0, 150),
        pr.author_name?.slice(0, 150) || null,
        pr.author_email?.slice(0, 255) || null,
        pr.author_avatar?.slice(0, 500) || null,
        pr.status,
        pr.review_state ?? null,
        pr.checks_state ?? null,
        pr.is_draft ?? null,
        linkedWorkItemIds,
      ]
    );

    const prLinkTargets = prItems.size > 0 ? [...prItems.values()] : [null];
    for (const wi of prLinkTargets) {
      const existing = existingByWorkItem.get(wi?.id || '__unlinked__');
      await db.query(
        `INSERT INTO work_item_dev_links (
           company_id, project_id, work_item_id, repository_id, provider,
           link_type, external_id, title, url, author_name, author_email, pr_status,
           source_branch, target_branch, review_state, checks_state, is_draft, updated_at
         )
         VALUES (
           $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12,
           NULLIF($13, ''), NULLIF($14, ''), COALESCE($15, 'PENDING'),
           COALESCE($16, 'PENDING'), COALESCE($17, FALSE), NOW()
         )
         ON CONFLICT (
           (COALESCE(repository_id, '00000000-0000-0000-0000-000000000000'::uuid)),
           link_type,
           external_id,
           (COALESCE(work_item_id, '00000000-0000-0000-0000-000000000000'::uuid))
         ) DO UPDATE SET
           title = EXCLUDED.title,
           url = EXCLUDED.url,
           author_name = COALESCE(EXCLUDED.author_name, work_item_dev_links.author_name),
           author_email = COALESCE(EXCLUDED.author_email, work_item_dev_links.author_email),
           pr_status = EXCLUDED.pr_status,
           source_branch = COALESCE(EXCLUDED.source_branch, work_item_dev_links.source_branch),
           target_branch = COALESCE(EXCLUDED.target_branch, work_item_dev_links.target_branch),
           review_state = COALESCE($15, work_item_dev_links.review_state),
           checks_state = COALESCE($16, work_item_dev_links.checks_state),
           is_draft = COALESCE($17, work_item_dev_links.is_draft),
           updated_at = NOW()`,
        [
          repo.company_id,
          repo.project_id,
          wi?.id || null,
          repo.id,
          repo.provider,
          GitLinkType.PULL_REQUEST,
          pr.number,
          `#${pr.number} ${pr.title}`.slice(0, 300),
          pr.url,
          pr.author_name,
          pr.author_email,
          pr.status,
          pr.source_branch || null,
          pr.target_branch || null,
          pr.review_state ?? null,
          pr.checks_state ?? null,
          pr.is_draft ?? null,
        ]
      );

      if (!existing) linkedCount++;
      if (wi && wi.assigned_to) {
        const becameMerged =
          pr.status === GitPrStatus.MERGED && existing?.pr_status !== GitPrStatus.MERGED;
        const becameApproved =
          pr.review_state === GitPrReviewState.APPROVED &&
          existing?.review_state !== GitPrReviewState.APPROVED;
        const changesRequested =
          pr.review_state === GitPrReviewState.CHANGES_REQUESTED &&
          existing?.review_state !== GitPrReviewState.CHANGES_REQUESTED;
        if (becameMerged || becameApproved || changesRequested) {
          const eventLabel = becameMerged
            ? 'se mergeó'
            : becameApproved
              ? 'fue aprobado'
              : 'solicitó cambios';
          await createNotification({
            companyId: repo.company_id,
            projectId: repo.project_id,
            userId: wi.assigned_to,
            type: NotificationType.PULL_REQUEST_UPDATED,
            title: `Pull Request #${pr.number} ${eventLabel}`,
            message: `#${wi.backlog_order} ${wi.title}: ${pr.title}`,
            entityType: 'WORK_ITEM',
            entityId: wi.id,
          });
        }
      }
    }

    if (prItems.size > 0) {
      await db.query(
        `DELETE FROM work_item_dev_links
         WHERE company_id = $1 AND project_id = $2 AND repository_id = $3
           AND link_type = $4 AND external_id = $5 AND work_item_id IS NULL`,
        [repo.company_id, repo.project_id, repo.id, GitLinkType.PULL_REQUEST, pr.number]
      );
    }
  }

  // Auto-transition to RESOLVED on merge / closing keyword
  if (repo.auto_transition_on_merge && closingOrders.size > 0) {
    const affectedUsers = new Set<string>();
    for (const order of closingOrders) {
      const wi = byOrder.get(order);
      if (!wi) continue;
      if (wi.state === WorkItemState.RESOLVED || wi.state === WorkItemState.CLOSED) continue;

      await db.query(
        `UPDATE work_items
         SET state = $1,
             reason = 'Resolved via Git merge',
             completed_at = COALESCE(completed_at, NOW()),
             started_at = COALESCE(started_at, NOW()),
             updated_at = NOW()
         WHERE id = $2`,
        [WorkItemState.RESOLVED, wi.id]
      );
      transitionedCount++;
      if (wi.assigned_to) affectedUsers.add(wi.assigned_to);

      await logAudit(db, null, {
        companyId: repo.company_id,
        projectId: repo.project_id,
        actorId: null,
        actorRole: 'SYSTEM',
        actorEmail: 'system@projectflow.app',
        action: 'WORK_ITEM_STATE_CHANGED',
        entityType: 'WORK_ITEM',
        entityId: wi.id,
        before: { state: wi.state },
        after: { state: WorkItemState.RESOLVED, reason: 'Resolved via Git merge' },
        metadata: {
          origin: `${repo.provider} Webhook`,
          reason: `Auto-resolved from ${repo.name} (${normalized.event_type})`,
          entity_label: `${wi.type} #${wi.backlog_order}: ${wi.title}`,
        },
      });
    }

    for (const uid of affectedUsers) {
      try {
        await evaluateAndAssignNextTasks(repo.company_id, uid);
      } catch (err) {
        console.error('[webhook] Auto-assign error:', err);
      }
    }
  }

  if (normalized.pull_request?.status === GitPrStatus.MERGED) {
    const pr = normalized.pull_request;
    void dispatchOutboundWebhook(repo.company_id, repo.project_id, 'PR_MERGED', {
      repository: repo.name,
      pull_request_number: pr.number,
      title: pr.title,
      url: pr.url,
      target_branch: pr.target_branch,
    });
    if (pr.target_branch === repo.default_branch) {
      const mergedLinks = await db.query(
        `SELECT work_item_id
         FROM work_item_dev_links
         WHERE company_id = $1 AND project_id = $2 AND repository_id = $3
           AND link_type = $4 AND external_id = $5 AND work_item_id IS NOT NULL`,
        [repo.company_id, repo.project_id, repo.id, GitLinkType.PULL_REQUEST, pr.number]
      );
      for (const link of mergedLinks.rows) {
        void onPullRequestMergedToDefault(
          repo.company_id,
          repo.project_id,
          link.work_item_id,
          pr.title
        );
      }
    }
  }

  return res.json({
    message: 'Webhook procesado correctamente.',
    event_type: normalized.event_type,
    linked_count: linkedCount,
    transitioned_count: transitionedCount,
  });
}
