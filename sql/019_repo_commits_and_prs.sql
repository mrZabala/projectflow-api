CREATE TABLE IF NOT EXISTS project_pull_requests (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  project_id UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  repository_id UUID NOT NULL REFERENCES project_repositories(id) ON DELETE CASCADE,
  provider VARCHAR(20) NOT NULL CHECK (
    provider IN ('GITHUB', 'GITLAB', 'BITBUCKET', 'AZURE_REPOS', 'GENERIC')
  ),
  external_id VARCHAR(100) NOT NULL,
  title VARCHAR(300) NOT NULL,
  description TEXT,
  url VARCHAR(500) NOT NULL,
  source_branch VARCHAR(150),
  target_branch VARCHAR(150),
  author_name VARCHAR(150),
  author_email VARCHAR(255),
  author_avatar VARCHAR(500),
  status VARCHAR(20) NOT NULL DEFAULT 'OPEN'
    CHECK (status IN ('OPEN', 'MERGED', 'CLOSED')),
  review_state VARCHAR(25) NOT NULL DEFAULT 'PENDING'
    CHECK (review_state IN ('PENDING', 'APPROVED', 'CHANGES_REQUESTED')),
  checks_state VARCHAR(20) NOT NULL DEFAULT 'PENDING'
    CHECK (checks_state IN ('PENDING', 'SUCCEEDED', 'FAILED')),
  is_draft BOOLEAN NOT NULL DEFAULT FALSE,
  linked_work_item_ids UUID[] NOT NULL DEFAULT '{}',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (repository_id, external_id)
);

CREATE INDEX IF NOT EXISTS idx_project_pull_requests_project_status_updated
  ON project_pull_requests (project_id, status, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_project_pull_requests_company_updated
  ON project_pull_requests (company_id, updated_at DESC);

CREATE TABLE IF NOT EXISTS project_commits (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  project_id UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  repository_id UUID NOT NULL REFERENCES project_repositories(id) ON DELETE CASCADE,
  provider VARCHAR(20) NOT NULL CHECK (
    provider IN ('GITHUB', 'GITLAB', 'BITBUCKET', 'AZURE_REPOS', 'GENERIC')
  ),
  sha VARCHAR(100) NOT NULL,
  short_sha VARCHAR(16) NOT NULL,
  branch VARCHAR(150) NOT NULL DEFAULT 'unknown',
  message TEXT NOT NULL,
  url VARCHAR(500),
  author_name VARCHAR(150),
  author_email VARCHAR(255),
  files_added TEXT[] NOT NULL DEFAULT '{}',
  files_modified TEXT[] NOT NULL DEFAULT '{}',
  files_removed TEXT[] NOT NULL DEFAULT '{}',
  linked_work_item_ids UUID[] NOT NULL DEFAULT '{}',
  committed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (repository_id, sha)
);

CREATE INDEX IF NOT EXISTS idx_project_commits_project_committed
  ON project_commits (project_id, committed_at DESC);
CREATE INDEX IF NOT EXISTS idx_project_commits_repository_branch_committed
  ON project_commits (repository_id, branch, committed_at DESC);

WITH grouped_pull_requests AS (
  SELECT
    dl.company_id,
    dl.project_id,
    dl.repository_id,
    dl.provider,
    dl.external_id,
    MAX(dl.title) AS title,
    MAX(dl.url) AS url,
    MAX(dl.author_name) AS author_name,
    MAX(dl.author_email) AS author_email,
    COALESCE(MAX(dl.pr_status), 'OPEN') AS status,
    COALESCE(MAX(dl.review_state), 'PENDING') AS review_state,
    COALESCE(MAX(dl.checks_state), 'PENDING') AS checks_state,
    BOOL_OR(dl.is_draft) AS is_draft,
    COALESCE(
      ARRAY_AGG(DISTINCT dl.work_item_id) FILTER (WHERE dl.work_item_id IS NOT NULL),
      '{}'::UUID[]
    ) AS linked_work_item_ids,
    MIN(dl.created_at) AS created_at,
    MAX(dl.updated_at) AS updated_at
  FROM work_item_dev_links dl
  JOIN project_repositories r
    ON r.id = dl.repository_id
   AND r.company_id = dl.company_id
   AND r.project_id = dl.project_id
  WHERE dl.link_type = 'PULL_REQUEST'
  GROUP BY dl.company_id, dl.project_id, dl.repository_id, dl.provider, dl.external_id
)
INSERT INTO project_pull_requests (
  company_id, project_id, repository_id, provider, external_id, title, url,
  author_name, author_email, status, review_state, checks_state, is_draft,
  linked_work_item_ids, created_at, updated_at
)
SELECT
  company_id, project_id, repository_id, provider, external_id, title, url,
  author_name, author_email, status, review_state, checks_state, is_draft,
  linked_work_item_ids, created_at, updated_at
FROM grouped_pull_requests
ON CONFLICT (repository_id, external_id) DO NOTHING;

WITH grouped_commits AS (
  SELECT
    dl.company_id,
    dl.project_id,
    dl.repository_id,
    dl.provider,
    dl.external_id AS sha,
    LEFT(dl.external_id, 7) AS short_sha,
    MAX(dl.title) AS message,
    MAX(dl.url) AS url,
    MAX(dl.author_name) AS author_name,
    MAX(dl.author_email) AS author_email,
    COALESCE(
      ARRAY_AGG(DISTINCT dl.work_item_id) FILTER (WHERE dl.work_item_id IS NOT NULL),
      '{}'::UUID[]
    ) AS linked_work_item_ids,
    MAX(dl.created_at) AS committed_at
  FROM work_item_dev_links dl
  JOIN project_repositories r
    ON r.id = dl.repository_id
   AND r.company_id = dl.company_id
   AND r.project_id = dl.project_id
  WHERE dl.link_type = 'COMMIT'
    AND NULLIF(dl.external_id, '') IS NOT NULL
  GROUP BY dl.company_id, dl.project_id, dl.repository_id, dl.provider, dl.external_id
)
INSERT INTO project_commits (
  company_id, project_id, repository_id, provider, sha, short_sha, branch,
  message, url, author_name, author_email, linked_work_item_ids, committed_at
)
SELECT
  company_id, project_id, repository_id, provider, sha, short_sha, 'unknown',
  message, url, author_name, author_email, linked_work_item_ids, committed_at
FROM grouped_commits
ON CONFLICT (repository_id, sha) DO NOTHING;

ALTER TABLE project_pull_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE project_commits ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE project_pull_requests, project_commits FROM PUBLIC, anon, authenticated;
