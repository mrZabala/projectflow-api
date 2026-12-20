ALTER TABLE project_repositories
  ADD COLUMN IF NOT EXISTS api_token_encrypted TEXT;

ALTER TABLE notifications
  ADD COLUMN IF NOT EXISTS priority VARCHAR(10) NOT NULL DEFAULT 'NORMAL';

ALTER TABLE notifications
  DROP CONSTRAINT IF EXISTS notifications_priority_check;

ALTER TABLE notifications
  ADD CONSTRAINT notifications_priority_check
  CHECK (priority IN ('NORMAL', 'HIGH'));

CREATE TABLE IF NOT EXISTS pr_review_comments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  project_id UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  pull_request_id UUID NOT NULL REFERENCES project_pull_requests(id) ON DELETE CASCADE,
  author_id UUID NOT NULL REFERENCES users(id),
  file_path VARCHAR(500),
  line_number INT CHECK (line_number IS NULL OR line_number > 0),
  body TEXT NOT NULL,
  external_comment_id VARCHAR(120),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_pr_review_comments_pr
  ON pr_review_comments (pull_request_id, created_at ASC);

CREATE TABLE IF NOT EXISTS adhoc_activities (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  project_id UUID REFERENCES projects(id) ON DELETE SET NULL,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title VARCHAR(200) NOT NULL,
  description TEXT NOT NULL,
  category VARCHAR(40) NOT NULL CHECK (category IN (
    'DATA_LOAD', 'DB_MAINTENANCE', 'URGENT_SUPPORT', 'DEPLOYMENT', 'CLIENT_REQUEST', 'OTHER'
  )),
  work_date DATE NOT NULL DEFAULT CURRENT_DATE,
  hours_spent DECIMAL(5,2) NOT NULL CHECK (hours_spent > 0 AND hours_spent <= 24),
  evidence_url VARCHAR(500),
  status VARCHAR(25) NOT NULL DEFAULT 'PENDING_REVIEW' CHECK (
    status IN ('PENDING_REVIEW', 'ACKNOWLEDGED', 'CONVERTED_TO_TASK', 'REJECTED')
  ),
  reviewed_by UUID REFERENCES users(id) ON DELETE SET NULL,
  review_note TEXT,
  converted_work_item_id UUID REFERENCES work_items(id) ON DELETE SET NULL,
  reviewed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_adhoc_company_date
  ON adhoc_activities (company_id, work_date DESC);
CREATE INDEX IF NOT EXISTS idx_adhoc_user_date
  ON adhoc_activities (user_id, work_date DESC);
CREATE INDEX IF NOT EXISTS idx_adhoc_project_status_date
  ON adhoc_activities (project_id, status, work_date DESC);
CREATE INDEX IF NOT EXISTS idx_adhoc_pending_review
  ON adhoc_activities (company_id, project_id, created_at DESC)
  WHERE status = 'PENDING_REVIEW';

ALTER TABLE pr_review_comments ENABLE ROW LEVEL SECURITY;
ALTER TABLE adhoc_activities ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE pr_review_comments, adhoc_activities FROM PUBLIC, anon, authenticated;

INSERT INTO permissions (code, label, description, category, requires_basic)
VALUES
  ('supervisor.approve_requests', 'Revisar solicitudes', 'Revisar solicitudes y actividades de empleados', 'General', FALSE),
  ('approvals.manage', 'Gestionar aprobaciones', 'Permiso heredado para revisar solicitudes y actividades', 'General', FALSE)
ON CONFLICT (code) DO UPDATE SET
  label = EXCLUDED.label,
  description = EXCLUDED.description,
  category = EXCLUDED.category,
  requires_basic = EXCLUDED.requires_basic;

INSERT INTO role_permissions (role_id, permission_id, effect)
SELECT r.id, p.id, 'ALLOW'
FROM roles r
CROSS JOIN permissions p
WHERE LOWER(r.name) IN ('project admin', 'project administrators', 'team leader', 'scrum master')
  AND p.code IN ('supervisor.approve_requests', 'approvals.manage')
ON CONFLICT (role_id, permission_id) DO NOTHING;
