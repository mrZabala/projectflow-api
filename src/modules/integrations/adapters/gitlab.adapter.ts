import { GitPrStatus } from '../../../constants/enums';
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

export const gitlabAdapter: GitWebhookAdapter = (headers, body, repoUrl) => {
  const event = String(headers['x-gitlab-event'] || body?.object_kind || '').toLowerCase();

  if (event.includes('push') || body?.object_kind === 'push') {
    const branch = stripRef(body?.ref);
    const commits = (body?.commits || []).map((c: any) => {
      const files = normalizeCommitFileChanges(c);
      return {
        sha: String(c.id || '').slice(0, 40),
        message: String(c.message || c.title || ''),
        url: String(c.url || `${repoUrl}/-/commit/${c.id}`),
        author_name: c.author?.name || body?.user_name || null,
        author_email: c.author?.email || body?.user_email || null,
        committed_at: c.timestamp || null,
        files_added: files.added,
        files_modified: files.modified,
        files_removed: files.removed,
      };
    });
    return { event_type: 'GIT_PUSH', branch, commits };
  }

  if (event.includes('merge request') || body?.object_kind === 'merge_request') {
    const mr = body?.object_attributes || {};
    const state = String(mr.state || '').toLowerCase();
    const action = String(mr.action || '').toLowerCase();
    const status: GitPrStatus =
      state === 'merged'
        ? GitPrStatus.MERGED
        : state === 'closed'
          ? GitPrStatus.CLOSED
          : GitPrStatus.OPEN;

    const reviewerState =
      action === 'approved' || mr.approved === true || mr.approval_state === 'approved'
        ? normalizeReviewState('APPROVED')
        : action === 'unapproved'
          ? normalizeReviewState('PENDING')
          : null;

    return {
      event_type:
        action === 'reopen' || action === 'reopened'
          ? 'GIT_PR_REOPENED'
          : reviewerState
            ? 'GIT_PR_REVIEWED'
            : status === GitPrStatus.MERGED
          ? 'GIT_PR_MERGED'
          : status === GitPrStatus.CLOSED
            ? 'GIT_PR_CLOSED'
            : 'GIT_PR_OPENED',
      branch: mr.source_branch || null,
      commits: [],
      pull_request: {
        number: String(mr.iid || mr.id),
        title: String(mr.title || `MR !${mr.iid}`),
        description: String(mr.description || ''),
        url: String(mr.url || `${repoUrl}/-/merge_requests/${mr.iid}`),
        source_branch: String(mr.source_branch || ''),
        target_branch: String(mr.target_branch || ''),
        status,
        author_name: body?.user?.name || body?.user?.username || null,
        author_email: body?.user?.email || null,
        author_avatar: mr.author?.avatar_url || body?.user?.avatar_url || null,
        review_state: reviewerState,
        checks_state: normalizeCheckState(mr.head_pipeline?.status),
        is_draft: typeof mr.draft === 'boolean' ? mr.draft : null,
      },
    };
  }

  return { event_type: 'GIT_OTHER', branch: null, commits: [] };
};
