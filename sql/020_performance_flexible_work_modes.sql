-- Performance reporting and flexible project/team work modes.
-- Teams are already project-scoped through teams.project_id, so a second
-- project-to-team mapping would duplicate the existing relationship.

ALTER TABLE projects
  DROP CONSTRAINT IF EXISTS projects_methodology_check;

ALTER TABLE projects
  ADD CONSTRAINT projects_methodology_check
  CHECK (methodology IN ('SCRUM', 'KANBAN', 'SIMPLE', 'HYBRID'));

ALTER TABLE teams
  ADD COLUMN IF NOT EXISTS work_mode VARCHAR(20);

ALTER TABLE teams
  DROP CONSTRAINT IF EXISTS teams_work_mode_check;

ALTER TABLE teams
  ADD CONSTRAINT teams_work_mode_check
  CHECK (work_mode IS NULL OR work_mode IN ('SCRUM', 'KANBAN', 'SIMPLE', 'HYBRID'));

CREATE TABLE IF NOT EXISTS team_member_role_assignments (
  team_id UUID NOT NULL,
  user_id UUID NOT NULL,
  role_id UUID NOT NULL REFERENCES roles(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (team_id, user_id, role_id),
  FOREIGN KEY (team_id, user_id)
    REFERENCES team_members(team_id, user_id) ON DELETE CASCADE
);

INSERT INTO team_member_role_assignments (team_id, user_id, role_id, created_at)
SELECT tm.team_id, ura.user_id, ura.role_id, ura.created_at
FROM team_members tm
JOIN teams t ON t.id = tm.team_id
JOIN user_role_assignments ura
  ON ura.user_id = tm.user_id
 AND ura.resource_type = 'PROJECT'
 AND ura.resource_id = t.project_id
ON CONFLICT (team_id, user_id, role_id) DO NOTHING;

ALTER TABLE team_member_role_assignments ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE team_member_role_assignments FROM PUBLIC, anon, authenticated;
CREATE INDEX IF NOT EXISTS idx_team_member_role_assignments_user
  ON team_member_role_assignments (user_id, team_id);

DELETE FROM user_role_assignments ura
USING team_members tm, teams t
WHERE ura.resource_type = 'PROJECT'
  AND ura.resource_id = t.project_id
  AND t.id = tm.team_id
  AND ura.user_id = tm.user_id;

INSERT INTO permissions (code, label, description, category, requires_basic)
VALUES (
  'report.view_performance',
  'Ver rendimiento del proyecto',
  'Consultar métricas de rendimiento individuales y agregadas por equipo',
  'General',
  FALSE
)
ON CONFLICT (code) DO UPDATE SET
  label = EXCLUDED.label,
  description = EXCLUDED.description,
  category = EXCLUDED.category,
  requires_basic = EXCLUDED.requires_basic;

CREATE INDEX IF NOT EXISTS idx_work_items_project_assignee_completed
  ON work_items (company_id, project_id, assigned_to, completed_at DESC)
  WHERE assigned_to IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_worklogs_project_user_date
  ON user_daily_worklogs (company_id, project_id, user_id, work_date);

CREATE INDEX IF NOT EXISTS idx_employee_excuses_user_date
  ON employee_requests (company_id, user_id, incident_date)
  WHERE request_type = 'EXCUSE' AND status = 'APPROVED';

CREATE INDEX IF NOT EXISTS idx_project_prs_project_author_status
  ON project_pull_requests (company_id, project_id, LOWER(author_email), status);

CREATE INDEX IF NOT EXISTS idx_project_commits_project_author_date
  ON project_commits (company_id, project_id, LOWER(author_email), committed_at DESC);
