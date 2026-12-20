import { IncomingHttpHeaders } from 'http';
import {
  GitPrCheckState,
  GitPrReviewState,
  GitPrStatus,
} from '../../../constants/enums';

export type NormalizedGitEventType =
  | 'GIT_PUSH'
  | 'GIT_PR_OPENED'
  | 'GIT_PR_REOPENED'
  | 'GIT_PR_MERGED'
  | 'GIT_PR_CLOSED'
  | 'GIT_PR_REVIEWED'
  | 'GIT_PR_CHECKS'
  | 'GIT_OTHER';

export interface NormalizedCommit {
  sha: string;
  message: string;
  url: string;
  author_name: string | null;
  author_email: string | null;
  committed_at?: string | null;
  files_added?: string[] | null;
  files_modified?: string[] | null;
  files_removed?: string[] | null;
}

export interface NormalizedPullRequest {
  number: string;
  title: string;
  description: string;
  url: string;
  source_branch: string;
  target_branch: string;
  status: GitPrStatus;
  author_name: string | null;
  author_email: string | null;
  author_avatar?: string | null;
  review_state?: GitPrReviewState | null;
  checks_state?: GitPrCheckState | null;
  is_draft?: boolean | null;
}

export interface NormalizedGitEvent {
  event_type: NormalizedGitEventType;
  branch: string | null;
  commits: NormalizedCommit[];
  pull_request?: NormalizedPullRequest;
}

export type GitWebhookAdapter = (
  headers: IncomingHttpHeaders,
  body: any,
  repoUrl: string
) => NormalizedGitEvent;
