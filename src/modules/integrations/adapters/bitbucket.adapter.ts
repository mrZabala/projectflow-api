import { GitPrStatus } from '../../../constants/enums';
import { GitWebhookAdapter } from './types';
import {
  combineCheckStates,
  combineReviewStates,
  normalizeCommitFileChanges,
  normalizeReviewState,
} from './normalization';

export const bitbucketAdapter: GitWebhookAdapter = (headers, body, repoUrl) => {
  const event = String(headers['x-event-key'] || '').toLowerCase();

  if (event.includes('push') || body?.push?.changes) {
    const changes = body?.push?.changes || [];
    const branch = changes[0]?.new?.name || null;
    const commits: any[] = [];
    for (const ch of changes) {
      for (const c of ch.commits || []) {
        const files = normalizeCommitFileChanges(c);
        commits.push({
          sha: String(c.hash || '').slice(0, 40),
          message: String(c.message || ''),
          url: String(c.links?.html?.href || `${repoUrl}/commits/${c.hash}`),
          author_name: c.author?.user?.display_name || c.author?.raw || null,
          author_email: null,
          committed_at: c.date || c.author?.date || null,
          files_added: files.added,
          files_modified: files.modified,
          files_removed: files.removed,
        });
      }
    }
    return { event_type: 'GIT_PUSH', branch, commits };
  }

  if (event.startsWith('pullrequest:') && body?.pullrequest) {
    const pr = body.pullrequest;
    const state = String(pr.state || '').toUpperCase();
    const eventReviewState =
      event === 'pullrequest:approved'
        ? normalizeReviewState('APPROVED')
        : event === 'pullrequest:changes_request_created'
          ? normalizeReviewState('CHANGES_REQUESTED')
          : event === 'pullrequest:unapproved' || event === 'pullrequest:changes_request_removed'
            ? normalizeReviewState('PENDING')
            : null;
    const reviewState =
      eventReviewState ||
      combineReviewStates(
        (pr.reviewers || []).map((reviewer: any) => reviewer.state || reviewer.approved)
      );
    const status: GitPrStatus =
      state === 'MERGED' || event.includes('fulfilled')
        ? GitPrStatus.MERGED
        : state === 'DECLINED' || state === 'SUPERSEDED' || event.includes('rejected')
          ? GitPrStatus.CLOSED
          : GitPrStatus.OPEN;

    return {
      event_type:
        event.includes('reopened')
          ? 'GIT_PR_REOPENED'
          : reviewState
            ? 'GIT_PR_REVIEWED'
            : status === GitPrStatus.MERGED
          ? 'GIT_PR_MERGED'
          : status === GitPrStatus.CLOSED
            ? 'GIT_PR_CLOSED'
            : 'GIT_PR_OPENED',
      branch: pr.source?.branch?.name || null,
      commits: [],
      pull_request: {
        number: String(pr.id),
        title: String(pr.title || `PR #${pr.id}`),
        description: String(pr.description || ''),
        url: String(pr.links?.html?.href || `${repoUrl}/pull-requests/${pr.id}`),
        source_branch: String(pr.source?.branch?.name || ''),
        target_branch: String(pr.destination?.branch?.name || ''),
        status,
        author_name: pr.author?.display_name || pr.author?.nickname || null,
        author_email: null,
        author_avatar: pr.author?.links?.avatar?.href || null,
        review_state: reviewState,
        checks_state: combineCheckStates(
          (pr.build_statuses || []).map((build: any) => build.state || build.status)
        ),
        is_draft: typeof pr.draft === 'boolean' ? pr.draft : null,
      },
    };
  }

  return { event_type: 'GIT_OTHER', branch: null, commits: [] };
};
