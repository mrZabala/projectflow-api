import { GitPrStatus } from '../../../constants/enums';
import { GitWebhookAdapter } from './types';
import {
  combineCheckStates,
  combineReviewStates,
  normalizeAzureCommitFileChanges,
  normalizeCommitFileChanges,
  normalizeCheckState,
  normalizeReviewState,
} from './normalization';

function stripRef(ref?: string): string | null {
  if (!ref) return null;
  return ref.replace(/^refs\/heads\//, '');
}

/**
 * Supports Azure Repos Service Hooks (git.push, git.pullrequest.*) and
 * a simple generic JSON payload for custom CI/CD or self-hosted Git servers.
 */
export const genericAdapter: GitWebhookAdapter = (_headers, body, repoUrl) => {
  const azureType = String(body?.eventType || '').toLowerCase();

  // Azure Repos: git.push
  if (azureType === 'git.push' && body?.resource) {
    const res = body.resource;
    const branch = stripRef(res.refUpdates?.[0]?.name);
    const commits = (res.commits || []).map((c: any) => {
      const files = normalizeAzureCommitFileChanges(c);
      return {
        sha: String(c.commitId || '').slice(0, 40),
        message: String(c.comment || ''),
        url: String(c.remoteUrl || `${repoUrl}/commit/${c.commitId}`),
        author_name: c.author?.name || null,
        author_email: c.author?.email || null,
        committed_at: c.committer?.date || c.author?.date || null,
        files_added: files.added,
        files_modified: files.modified,
        files_removed: files.removed,
      };
    });
    return { event_type: 'GIT_PUSH', branch, commits };
  }

  // Azure Repos: git.pullrequest.*
  if (azureType.startsWith('git.pullrequest') && body?.resource) {
    const pr = body.resource;
    const st = String(pr.status || '').toLowerCase();
    const action = azureType.slice('git.pullrequest.'.length);
    const reviewState = combineReviewStates((pr.reviewers || []).map((reviewer: any) => reviewer.vote));
    const status: GitPrStatus =
      st === 'completed' || st === 'merged'
        ? GitPrStatus.MERGED
        : st === 'abandoned'
          ? GitPrStatus.CLOSED
          : GitPrStatus.OPEN;
    return {
      event_type:
        action === 'reopened'
          ? 'GIT_PR_REOPENED'
          : reviewState
            ? 'GIT_PR_REVIEWED'
            : action.includes('status')
              ? 'GIT_PR_CHECKS'
              : status === GitPrStatus.MERGED
          ? 'GIT_PR_MERGED'
          : status === GitPrStatus.CLOSED
            ? 'GIT_PR_CLOSED'
            : 'GIT_PR_OPENED',
      branch: stripRef(pr.sourceRefName),
      commits: [],
      pull_request: {
        number: String(pr.pullRequestId),
        title: String(pr.title || `PR #${pr.pullRequestId}`),
        description: String(pr.description || ''),
        url: String(pr.url || `${repoUrl}/pullrequest/${pr.pullRequestId}`),
        source_branch: stripRef(pr.sourceRefName) || '',
        target_branch: stripRef(pr.targetRefName) || '',
        status,
        author_name: pr.createdBy?.displayName || null,
        author_email: pr.createdBy?.uniqueName || null,
        author_avatar: pr.createdBy?.imageUrl || null,
        review_state: reviewState || normalizeReviewState(pr.reviewState),
        checks_state: normalizeCheckState(pr.checksState || pr.validationStatus),
        is_draft: typeof pr.isDraft === 'boolean' ? pr.isDraft : null,
      },
    };
  }

  // Generic normalized payload
  const ev = String(body?.event_type || 'GIT_PUSH').toUpperCase();
  if (body?.pull_request) {
    const pr = body.pull_request;
    const reviewState = normalizeReviewState(pr.review_state);
    const checksState =
      normalizeCheckState(pr.checks_state) ||
      combineCheckStates((pr.checks || []).map((check: any) => check.state || check.status));
    const status: GitPrStatus =
      pr.status === 'MERGED'
        ? GitPrStatus.MERGED
        : pr.status === 'CLOSED'
          ? GitPrStatus.CLOSED
          : GitPrStatus.OPEN;
    return {
      event_type:
        String(pr.action || '').toLowerCase() === 'reopened'
          ? 'GIT_PR_REOPENED'
          : reviewState
            ? 'GIT_PR_REVIEWED'
            : checksState
              ? 'GIT_PR_CHECKS'
              : status === GitPrStatus.MERGED
          ? 'GIT_PR_MERGED'
          : status === GitPrStatus.CLOSED
            ? 'GIT_PR_CLOSED'
            : 'GIT_PR_OPENED',
      branch: body.branch || pr.source_branch || null,
      commits: [],
      pull_request: {
        number: String(pr.number || pr.id || '1'),
        title: String(pr.title || 'Pull Request'),
        description: String(pr.description || ''),
        url: String(pr.url || repoUrl),
        source_branch: String(pr.source_branch || ''),
        target_branch: String(pr.target_branch || ''),
        status,
        author_name: pr.author_name || null,
        author_email: pr.author_email || null,
        author_avatar: pr.author_avatar || null,
        review_state: reviewState,
        checks_state: checksState,
        is_draft: typeof pr.is_draft === 'boolean' ? pr.is_draft : null,
      },
    };
  }

  const commits = Array.isArray(body?.commits)
    ? body.commits.map((c: any) => {
        const files = normalizeCommitFileChanges(c);
        return {
          sha: String(c.sha || c.id || '').slice(0, 40),
          message: String(c.message || ''),
          url: String(c.url || repoUrl),
          author_name: c.author_name || null,
          author_email: c.author_email || null,
          committed_at: c.committed_at || c.timestamp || c.date || null,
          files_added: files.added,
          files_modified: files.modified,
          files_removed: files.removed,
        };
      })
    : [];

  return {
    event_type: ev === 'GIT_PUSH' ? 'GIT_PUSH' : 'GIT_OTHER',
    branch: body?.branch || null,
    commits,
  };
};
