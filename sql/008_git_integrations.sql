-- 008_git_integrations.sql
-- Integración de Control de Versiones (GitHub, GitLab, Bitbucket, Azure Repos, Generic)

CREATE TABLE IF NOT EXISTS project_repositories (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    company_id UUID NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
    project_id UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    provider VARCHAR(20) NOT NULL CHECK (provider IN ('GITHUB', 'GITLAB', 'BITBUCKET', 'AZURE_REPOS', 'GENERIC')),
    name VARCHAR(150) NOT NULL,
    repo_url VARCHAR(500) NOT NULL,
    default_branch VARCHAR(100) NOT NULL DEFAULT 'main',
    webhook_secret_hash VARCHAR(500) NOT NULL, -- Cifrado AES-256-GCM (nunca se expone tras creación)
    auto_transition_on_merge BOOLEAN NOT NULL DEFAULT TRUE,
    status VARCHAR(20) NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'DISCONNECTED')),
    last_event_at TIMESTAMPTZ,
    created_by UUID NOT NULL REFERENCES users(id),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_project_repos_project
    ON project_repositories(project_id, status);

CREATE TABLE IF NOT EXISTS work_item_dev_links (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    company_id UUID NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
    project_id UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    work_item_id UUID NOT NULL REFERENCES work_items(id) ON DELETE CASCADE,
    repository_id UUID REFERENCES project_repositories(id) ON DELETE CASCADE,
    provider VARCHAR(20) NOT NULL,
    link_type VARCHAR(20) NOT NULL CHECK (link_type IN ('BRANCH', 'COMMIT', 'PULL_REQUEST')),
    external_id VARCHAR(150) NOT NULL,
    title VARCHAR(300) NOT NULL,
    url VARCHAR(500) NOT NULL,
    author_name VARCHAR(150),
    author_email VARCHAR(255),
    pr_status VARCHAR(20) CHECK (pr_status IN ('OPEN', 'MERGED', 'CLOSED')),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_work_item_dev_links_unique
    ON work_item_dev_links(COALESCE(repository_id, '00000000-0000-0000-0000-000000000000'::uuid), link_type, external_id, work_item_id);

CREATE INDEX IF NOT EXISTS idx_work_item_dev_links_item
    ON work_item_dev_links(work_item_id, created_at DESC);
