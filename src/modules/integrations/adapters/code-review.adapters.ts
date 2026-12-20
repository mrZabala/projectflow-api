import { GitProvider } from '../../../constants/enums';
import { validateOutboundUrl } from '../../outbound-webhooks/outboundWebhooks.service';

export interface ReviewFile {
  file_path: string;
  status: string;
  additions: number;
  deletions: number;
  patch: string;
}

export interface ReviewCommentInput {
  file_path?: string;
  line_number?: number;
  body: string;
}

interface RepositoryContext {
  apiBase: string;
  projectPath: string;
  headers: Record<string, string>;
}

async function getRepositoryContext(provider: GitProvider, repoUrl: string, token: string | null) {
  const parsed = await validateOutboundUrl(repoUrl);
  const path = parsed.pathname.replace(/\/+$/, '').replace(/\.git$/i, '');
  const parts = path.split('/').filter(Boolean);

  if (provider === GitProvider.GITHUB) {
    if (parsed.hostname !== 'github.com' || parts.length < 2) {
      throw new Error('El repositorio GitHub debe usar una URL github.com válida.');
    }
    return {
      apiBase: `https://api.github.com/repos/${encodeURIComponent(parts[0])}/${encodeURIComponent(parts[1])}`,
      projectPath: `${parts[0]}/${parts[1]}`,
      headers: {
        Accept: 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2022-11-28',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
    } satisfies RepositoryContext;
  }

  if (provider === GitProvider.GITLAB && parts.length > 0) {
    return {
      apiBase: `${parsed.origin}/api/v4/projects/${encodeURIComponent(parts.join('/'))}`,
      projectPath: parts.join('/'),
      headers: {
        ...(token ? { 'PRIVATE-TOKEN': token } : {}),
      },
    } satisfies RepositoryContext;
  }

  throw new Error('Code Review solo está disponible para repositorios GitHub y GitLab.');
}

async function requestJson<T>(url: string, headers: Record<string, string>, init?: RequestInit): Promise<T> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 15_000);
  try {
    const response = await fetch(url, {
      ...init,
      headers: {
        ...headers,
        ...(init?.headers || {}),
        ...(init?.body ? { 'Content-Type': 'application/json' } : {}),
      },
      signal: controller.signal,
      redirect: 'manual',
    });
    if (response.status >= 300 && response.status < 400) {
      throw new Error('El proveedor intentó redirigir una solicitud de Code Review.');
    }
    if (!response.ok) {
      throw new Error(`El proveedor respondió HTTP ${response.status} a la solicitud de Code Review.`);
    }
    return (await response.json()) as T;
  } finally {
    clearTimeout(timeout);
  }
}

export async function fetchReviewFiles(
  provider: GitProvider,
  repoUrl: string,
  token: string | null,
  externalId: string
): Promise<ReviewFile[]> {
  const repository = await getRepositoryContext(provider, repoUrl, token);
  if (provider === GitProvider.GITHUB) {
    const rows: Array<Record<string, unknown>> = [];
    for (let page = 1; page <= 30; page += 1) {
      const next = await requestJson<Array<Record<string, unknown>>>(
        `${repository.apiBase}/pulls/${encodeURIComponent(externalId)}/files?per_page=100&page=${page}`,
        repository.headers
      );
      rows.push(...next);
      if (next.length < 100) break;
    }
    return rows.map((row) => ({
      file_path: String(row.filename || ''),
      status: String(row.status || 'modified'),
      additions: Number(row.additions || 0),
      deletions: Number(row.deletions || 0),
      patch: String(row.patch || ''),
    }));
  }
  const result = await requestJson<{ changes?: Array<Record<string, unknown>> }>(
    `${repository.apiBase}/merge_requests/${encodeURIComponent(externalId)}/changes`,
    repository.headers
  );
  return (result.changes || []).map((change) => {
    const patch = String(change.diff || '');
    return {
      file_path: String(change.new_path || change.old_path || ''),
      status: change.new_file ? 'added' : change.deleted_file ? 'removed' : 'modified',
      additions: patch.split('\n').filter((line) => line.startsWith('+') && !line.startsWith('+++')).length,
      deletions: patch.split('\n').filter((line) => line.startsWith('-') && !line.startsWith('---')).length,
      patch,
    };
  });
}

export async function postReviewComment(
  provider: GitProvider,
  repoUrl: string,
  token: string,
  externalId: string,
  comment: ReviewCommentInput
): Promise<string | null> {
  const repository = await getRepositoryContext(provider, repoUrl, token);
  if (provider === GitProvider.GITHUB) {
    if (comment.file_path && comment.line_number) {
      const pr = await requestJson<{ head?: { sha?: string } }>(
        `${repository.apiBase}/pulls/${encodeURIComponent(externalId)}`,
        repository.headers
      );
      if (!pr.head?.sha) throw new Error('GitHub no devolvió el commit actual del Pull Request.');
      const posted = await requestJson<{ id?: number }>(
        `${repository.apiBase}/pulls/${encodeURIComponent(externalId)}/comments`,
        repository.headers,
        {
          method: 'POST',
          body: JSON.stringify({
            body: comment.body,
            commit_id: pr.head.sha,
            path: comment.file_path,
            line: comment.line_number,
            side: 'RIGHT',
          }),
        }
      );
      return posted.id ? String(posted.id) : null;
    }
    const posted = await requestJson<{ id?: number }>(
      `${repository.apiBase}/issues/${encodeURIComponent(externalId)}/comments`,
      repository.headers,
      { method: 'POST', body: JSON.stringify({ body: comment.body }) }
    );
    return posted.id ? String(posted.id) : null;
  }

  const mr = await requestJson<{ diff_refs?: { base_sha?: string; start_sha?: string; head_sha?: string } }>(
    `${repository.apiBase}/merge_requests/${encodeURIComponent(externalId)}`,
    repository.headers
  );
  const refs = mr.diff_refs;
  if (comment.file_path && comment.line_number && refs?.base_sha && refs.start_sha && refs.head_sha) {
    const posted = await requestJson<{ id?: string }>(
      `${repository.apiBase}/merge_requests/${encodeURIComponent(externalId)}/discussions`,
      repository.headers,
      {
        method: 'POST',
        body: JSON.stringify({
          body: comment.body,
          position: {
            position_type: 'text',
            base_sha: refs.base_sha,
            start_sha: refs.start_sha,
            head_sha: refs.head_sha,
            old_path: comment.file_path,
            new_path: comment.file_path,
            new_line: comment.line_number,
          },
        }),
      }
    );
    return posted.id || null;
  }
  const posted = await requestJson<{ id?: number }>(
    `${repository.apiBase}/merge_requests/${encodeURIComponent(externalId)}/notes`,
    repository.headers,
    { method: 'POST', body: JSON.stringify({ body: comment.body }) }
  );
  return posted.id ? String(posted.id) : null;
}

export async function publishReview(
  provider: GitProvider,
  repoUrl: string,
  token: string,
  externalId: string,
  decision: 'APPROVED' | 'CHANGES_REQUESTED' | 'COMMENT',
  summary: string
) {
  const repository = await getRepositoryContext(provider, repoUrl, token);
  if (provider === GitProvider.GITHUB) {
    await requestJson(
      `${repository.apiBase}/pulls/${encodeURIComponent(externalId)}/reviews`,
      repository.headers,
      {
        method: 'POST',
        body: JSON.stringify({
          event: decision === 'APPROVED' ? 'APPROVE' : decision === 'CHANGES_REQUESTED' ? 'REQUEST_CHANGES' : 'COMMENT',
          body: summary,
        }),
      }
    );
    return;
  }
  if (decision === 'APPROVED') {
    await requestJson(
      `${repository.apiBase}/merge_requests/${encodeURIComponent(externalId)}/approve`,
      repository.headers,
      { method: 'POST', body: JSON.stringify({}) }
    );
    if (summary) {
      await requestJson(
        `${repository.apiBase}/merge_requests/${encodeURIComponent(externalId)}/notes`,
        repository.headers,
        { method: 'POST', body: JSON.stringify({ body: summary }) }
      );
    }
    return;
  }
  await requestJson(
    `${repository.apiBase}/merge_requests/${encodeURIComponent(externalId)}/notes`,
    repository.headers,
    { method: 'POST', body: JSON.stringify({ body: summary || decision }) }
  );
}
