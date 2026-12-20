CREATE TABLE IF NOT EXISTS project_blueprints (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  name VARCHAR(150) NOT NULL,
  description TEXT,
  methodology VARCHAR(20) NOT NULL DEFAULT 'SCRUM'
    CHECK (methodology IN ('SCRUM', 'KANBAN', 'SIMPLE')),
  structure_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_by UUID NOT NULL REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_project_blueprints_company_created
  ON project_blueprints (company_id, created_at DESC);

CREATE TABLE IF NOT EXISTS project_automation_rules (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  project_id UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  name VARCHAR(150) NOT NULL,
  trigger_type VARCHAR(40) NOT NULL CHECK (trigger_type IN (
    'CRITICAL_BUG_CREATED',
    'STALE_ACTIVE_48H',
    'ALL_SUBTASKS_RESOLVED',
    'PR_MERGED_TO_DEFAULT'
  )),
  action_type VARCHAR(40) NOT NULL CHECK (action_type IN (
    'ASSIGN_TO_TEAM_LEADER',
    'NOTIFY_TEAM_LEADER',
    'RESOLVE_PARENT_STORY',
    'RESOLVE_WORK_ITEM'
  )),
  is_enabled BOOLEAN NOT NULL DEFAULT TRUE,
  created_by UUID NOT NULL REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_automation_rules_project
  ON project_automation_rules (project_id, is_enabled);
CREATE INDEX IF NOT EXISTS idx_automation_rules_company_project
  ON project_automation_rules (company_id, project_id);

CREATE TABLE IF NOT EXISTS outbound_webhooks (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  project_id UUID REFERENCES projects(id) ON DELETE CASCADE,
  name VARCHAR(120) NOT NULL,
  provider VARCHAR(20) NOT NULL CHECK (provider IN ('SLACK', 'DISCORD', 'TEAMS', 'GENERIC')),
  target_url VARCHAR(500) NOT NULL,
  events TEXT[] NOT NULL DEFAULT ARRAY[
    'CRITICAL_BLOCKER', 'PR_MERGED', 'CEREMONY_STARTED', 'SPRINT_AT_RISK'
  ],
  is_enabled BOOLEAN NOT NULL DEFAULT TRUE,
  created_by UUID NOT NULL REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_outbound_webhooks_company_enabled
  ON outbound_webhooks (company_id, is_enabled);
CREATE INDEX IF NOT EXISTS idx_outbound_webhooks_project_enabled
  ON outbound_webhooks (project_id, is_enabled);

ALTER TABLE project_blueprints ENABLE ROW LEVEL SECURITY;
ALTER TABLE project_automation_rules ENABLE ROW LEVEL SECURITY;
ALTER TABLE outbound_webhooks ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE project_blueprints FROM anon, authenticated;
REVOKE ALL ON TABLE project_automation_rules FROM anon, authenticated;
REVOKE ALL ON TABLE outbound_webhooks FROM anon, authenticated;
