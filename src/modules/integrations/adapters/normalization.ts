import { GitPrCheckState, GitPrReviewState } from '../../../constants/enums';

function pathsFrom(value: unknown): string[] | null {
  if (!Array.isArray(value)) return null;
  return value
    .map((entry) => {
      if (typeof entry === 'string') return entry;
      if (entry && typeof entry === 'object') {
        const file = entry as {
          filename?: unknown;
          path?: unknown;
          name?: unknown;
          item?: { path?: unknown; filename?: unknown };
        };
        return [file.filename, file.path, file.name, file.item?.path, file.item?.filename].find(
          (path): path is string => typeof path === 'string'
        );
      }
      return undefined;
    })
    .filter((path): path is string => Boolean(path));
}

function classifyFileChanges(changes: unknown[]): {
  added: string[];
  modified: string[];
  removed: string[];
} {
  const result = { added: [] as string[], modified: [] as string[], removed: [] as string[] };
  for (const change of changes) {
    if (!change || typeof change !== 'object') continue;
    const file = change as {
      filename?: unknown;
      path?: unknown;
      name?: unknown;
      status?: unknown;
      changeType?: unknown;
      change_type?: unknown;
      item?: { path?: unknown; filename?: unknown };
    };
    const path = [file.filename, file.path, file.name, file.item?.path, file.item?.filename].find(
      (value): value is string => typeof value === 'string'
    );
    if (!path) continue;
    const status = String(file.status ?? file.changeType ?? file.change_type ?? '').toLowerCase();
    if (status.includes('add') || status.includes('create')) result.added.push(path);
    else if (status.includes('delete') || status.includes('remove')) result.removed.push(path);
    else result.modified.push(path);
  }
  return result;
}

export function normalizeCommitFileChanges(commit: any): {
  added: string[] | null;
  modified: string[] | null;
  removed: string[] | null;
} {
  const added = pathsFrom(commit?.added ?? commit?.files_added);
  const modified = pathsFrom(commit?.modified ?? commit?.files_modified);
  const removed = pathsFrom(commit?.removed ?? commit?.files_removed);
  if (added || modified || removed) return { added, modified, removed };

  if (Array.isArray(commit?.files)) {
    return classifyFileChanges(commit.files);
  }
  return { added: null, modified: null, removed: null };
}

export function normalizeAzureCommitFileChanges(commit: any): {
  added: string[] | null;
  modified: string[] | null;
  removed: string[] | null;
} {
  if (!Array.isArray(commit?.changes)) {
    return normalizeCommitFileChanges(commit);
  }
  return classifyFileChanges(commit.changes);
}

export function normalizeReviewState(value: unknown): GitPrReviewState | null {
  const state = String(value ?? '').trim().toUpperCase();
  if (['APPROVED', 'APPROVE', 'APPROVED_WITH_SUGGESTIONS', '10'].includes(state)) {
    return GitPrReviewState.APPROVED;
  }
  if (['CHANGES_REQUESTED', 'REQUEST_CHANGES', 'REJECTED', 'DECLINED', '-10'].includes(state)) {
    return GitPrReviewState.CHANGES_REQUESTED;
  }
  if (['PENDING', 'COMMENTED', 'UNAPPROVED', 'DISMISSED', '0'].includes(state)) {
    return GitPrReviewState.PENDING;
  }
  return null;
}

export function normalizeCheckState(value: unknown): GitPrCheckState | null {
  const state = String(value ?? '').trim().toUpperCase();
  if (['SUCCESS', 'SUCCESSFUL', 'SUCCEEDED', 'PASSED', 'NEUTRAL', 'SKIPPED'].includes(state)) {
    return GitPrCheckState.SUCCEEDED;
  }
  if (['FAILURE', 'FAILED', 'ERROR', 'TIMED_OUT', 'CANCELLED'].includes(state)) {
    return GitPrCheckState.FAILED;
  }
  if (['PENDING', 'QUEUED', 'IN_PROGRESS', 'RUNNING', 'CREATED'].includes(state)) {
    return GitPrCheckState.PENDING;
  }
  return null;
}

export function combineReviewStates(values: unknown[]): GitPrReviewState | null {
  const states = values.map(normalizeReviewState).filter((state) => state !== null);
  if (states.includes(GitPrReviewState.CHANGES_REQUESTED)) {
    return GitPrReviewState.CHANGES_REQUESTED;
  }
  if (states.includes(GitPrReviewState.PENDING)) return GitPrReviewState.PENDING;
  if (states.includes(GitPrReviewState.APPROVED)) return GitPrReviewState.APPROVED;
  return null;
}

export function combineCheckStates(values: unknown[]): GitPrCheckState | null {
  const states = values.map(normalizeCheckState).filter((state) => state !== null);
  if (states.includes(GitPrCheckState.FAILED)) return GitPrCheckState.FAILED;
  if (states.includes(GitPrCheckState.PENDING)) return GitPrCheckState.PENDING;
  if (states.includes(GitPrCheckState.SUCCEEDED)) return GitPrCheckState.SUCCEEDED;
  return null;
}
