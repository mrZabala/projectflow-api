import { GitPrReviewState, GitPrStatus } from '../../../constants/enums';
import { GitWebhookAdapter } from './types';
import {
  normalizeCheckState,
  normalizeCommitFileChanges,
  normalizeReviewState,
} from './normalization';

function stripRef(ref?: string): string | null {
  if (!ref) return null;
  return ref.replace(/^refs\/heads\//, '');
}

export const githubAdapter: GitWebhookAdapter = (headers, body, repoUrl) => {
  const event = String(headers['x-github-event'] || '').toLowerCase();

  if (event === 'push' || Array.isArray(body?.commits)) {
    const branch = stripRef(body?.ref);
    const commits = (body?.commits || []).map((c: any) => {
      const files = normalizeCommitFileChanges(c);
      return {
        sha: String(c.id || c.sha || '').slice(0, 40),
        message: String(c.message || ''),
        url: String(c.url || `${repoUrl}/commit/${c.id}`),
        author_name: c.author?.name || c.committer?.name || body?.pusher?.name || null,
        author_email: c.author?.email || body?.pusher?.email || null,
        committed_at: c.timestamp || null,
        files_added: files.added,
        files_modified: files.modified,
        files_removed: files.removed,
      };
    });
    return { event_type: 'GIT_PUSH', branch, commits };
  }

  if (event === 'pull_request' && body?.pull_request) {
    const pr = body.pull_request;
    const action = String(body.action || '').toLowerCase();
    const isMerged = Boolean(pr.merged);
    const status: GitPrStatus = isMerged
      ? GitPrStatus.MERGED
      : pr.state === 'closed' || action === 'closed'
        ? GitPrStatus.CLOSED
        : GitPrStatus.OPEN;

    const eventType =
      action === 'reopened'
        ? 'GIT_PR_REOPENED'
        : status === GitPrStatus.MERGED
        ? 'GIT_PR_MERGED'
        : status === GitPrStatus.CLOSED
          ? 'GIT_PR_CLOSED'
          : 'GIT_PR_OPENED';

    return {
      event_type: eventType,
      branch: pr.head?.ref || null,
      commits: [],
      pull_request: {
        number: String(pr.number || pr.id),
        title: String(pr.title || `PR #${pr.number}`),
        description: String(pr.body || ''),
        url: String(pr.html_url || `${repoUrl}/pull/${pr.number}`),
        source_branch: String(pr.head?.ref || ''),
        target_branch: String(pr.base?.ref || ''),
        status,
        author_name: pr.user?.login || pr.user?.name || null,
        author_email: pr.user?.email || null,
        author_avatar: pr.user?.avatar_url || null,
        is_draft: Boolean(pr.draft),
      },
    };
  }

  if (event === 'pull_request_review' && body?.pull_request) {
    const pr = body.pull_request;
    const status: GitPrStatus =
      pr.state === 'closed' ? GitPrStatus.CLOSED : GitPrStatus.OPEN;
    return {
      event_type: 'GIT_PR_REVIEWED',
      branch: pr.head?.ref || null,
      commits: [],
      pull_request: {
        number: String(pr.number || pr.id),
        title: String(pr.title || `PR #${pr.number}`),
        description: String(pr.body || ''),
        url: String(pr.html_url || `${repoUrl}/pull/${pr.number}`),
        source_branch: String(pr.head?.ref || ''),
        target_branch: String(pr.base?.ref || ''),
        status,
        author_name: pr.user?.login || pr.user?.name || null,
        author_email: pr.user?.email || null,
        author_avatar: pr.user?.avatar_url || null,
        review_state:
          String(body.action || '').toLowerCase() === 'dismissed'
            ? GitPrReviewState.PENDING
            : normalizeReviewState(body.review?.state),
        is_draft: Boolean(pr.draft),
      },
    };
  }

  if (event === 'check_suite' || event === 'check_run') {
    const check = event === 'check_suite' ? body?.check_suite : body?.check_run;
    const pr = body?.pull_request || check?.pull_requests?.[0];
    if (pr?.number || pr?.id) {
      const number = String(pr.number || pr.id);
      return {
        event_type: 'GIT_PR_CHECKS',
        branch: pr.head?.ref || null,
        commits: [],
        pull_request: {
          number,
          title: String(pr.title || `PR #${number}`),
          description: String(pr.body || ''),
          url: String(pr.html_url || `${repoUrl}/pull/${number}`),
          source_branch: String(pr.head?.ref || ''),
          target_branch: String(pr.base?.ref || ''),
          status: pr.state === 'closed' ? GitPrStatus.CLOSED : GitPrStatus.OPEN,
          author_name: pr.user?.login || pr.user?.name || null,
          author_email: pr.user?.email || null,
          author_avatar: pr.user?.avatar_url || null,
          checks_state: normalizeCheckState(check?.conclusion || check?.status),
          is_draft: typeof pr.draft === 'boolean' ? pr.draft : null,
        },
      };
    }
  }

  return { event_type: 'GIT_OTHER', branch: null, commits: [] };
};
