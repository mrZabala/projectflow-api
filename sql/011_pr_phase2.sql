ALTER TABLE project_repositories
  ADD COLUMN IF NOT EXISTS smart_linking_enabled BOOLEAN NOT NULL DEFAULT TRUE;

ALTER TABLE work_item_dev_links
  ALTER COLUMN work_item_id DROP NOT NULL,
  ADD COLUMN IF NOT EXISTS source_branch VARCHAR(150),
  ADD COLUMN IF NOT EXISTS target_branch VARCHAR(150),
  ADD COLUMN IF NOT EXISTS review_state VARCHAR(25) NOT NULL DEFAULT 'PENDING'
    CHECK (review_state IN ('PENDING', 'APPROVED', 'CHANGES_REQUESTED')),
  ADD COLUMN IF NOT EXISTS checks_state VARCHAR(25) NOT NULL DEFAULT 'PENDING'
    CHECK (checks_state IN ('PENDING', 'SUCCEEDED', 'FAILED')),
  ADD COLUMN IF NOT EXISTS is_draft BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW();

DROP INDEX IF EXISTS idx_work_item_dev_links_unique;
CREATE UNIQUE INDEX idx_work_item_dev_links_unique
  ON work_item_dev_links (
    COALESCE(repository_id, '00000000-0000-0000-0000-000000000000'::uuid),
    link_type,
    external_id,
    COALESCE(work_item_id, '00000000-0000-0000-0000-000000000000'::uuid)
  );

CREATE INDEX IF NOT EXISTS idx_dev_links_company_pr
  ON work_item_dev_links (company_id, link_type, pr_status, updated_at DESC)
  WHERE link_type = 'PULL_REQUEST';

CREATE INDEX IF NOT EXISTS idx_dev_links_project_pr
  ON work_item_dev_links (project_id, link_type, pr_status, updated_at DESC)
  WHERE link_type = 'PULL_REQUEST';
