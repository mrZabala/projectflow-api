-- 024_productivity_roadmap_budget_pulse.sql
-- Time Tracking, Checklists, Work Item Attachments, Roadmap dates, Budget & Billing, Interactive Client Pulse, Notification Channels

ALTER TABLE work_items ADD COLUMN IF NOT EXISTS original_estimate_hours NUMERIC(10, 2);
ALTER TABLE work_items ADD COLUMN IF NOT EXISTS start_date DATE;
ALTER TABLE work_items ADD COLUMN IF NOT EXISTS due_date DATE;

CREATE TABLE IF NOT EXISTS work_item_time_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  project_id UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  work_item_id UUID NOT NULL REFERENCES work_items(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  ended_at TIMESTAMPTZ,
  duration_minutes NUMERIC(10, 2) NOT NULL DEFAULT 0,
  is_billable BOOLEAN NOT NULL DEFAULT TRUE,
  description TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_witl_project_user ON work_item_time_logs(project_id, user_id, started_at DESC);
CREATE INDEX IF NOT EXISTS idx_witl_item ON work_item_time_logs(work_item_id);

CREATE TABLE IF NOT EXISTS work_item_checklists (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  project_id UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  work_item_id UUID NOT NULL REFERENCES work_items(id) ON DELETE CASCADE,
  title VARCHAR(300) NOT NULL,
  is_completed BOOLEAN NOT NULL DEFAULT FALSE,
  position INT NOT NULL DEFAULT 0,
  assigned_to UUID REFERENCES users(id) ON DELETE SET NULL,
  created_by UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_wic_item ON work_item_checklists(work_item_id, position);

CREATE TABLE IF NOT EXISTS work_item_attachments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  project_id UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  work_item_id UUID NOT NULL REFERENCES work_items(id) ON DELETE CASCADE,
  file_name VARCHAR(255) NOT NULL,
  mime_type VARCHAR(150) NOT NULL,
  file_size_bytes BIGINT NOT NULL,
  storage_url TEXT NOT NULL,
  uploaded_by UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_wia_item ON work_item_attachments(work_item_id, created_at DESC);

CREATE TABLE IF NOT EXISTS project_budgets (
  project_id UUID PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
  company_id UUID NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  currency VARCHAR(10) NOT NULL DEFAULT 'USD',
  total_budget NUMERIC(14, 2) NOT NULL DEFAULT 0,
  default_billable_rate NUMERIC(10, 2) NOT NULL DEFAULT 0,
  default_cost_rate NUMERIC(10, 2) NOT NULL DEFAULT 0,
  alert_threshold_pct INT NOT NULL DEFAULT 80,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS project_member_rates (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  project_id UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  cost_rate NUMERIC(10, 2) NOT NULL DEFAULT 0,
  billable_rate NUMERIC(10, 2) NOT NULL DEFAULT 0,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE(project_id, user_id)
);

CREATE TABLE IF NOT EXISTS client_pulse_feedback (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  project_id UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  work_item_id UUID REFERENCES work_items(id) ON DELETE CASCADE,
  pulse_link_id UUID REFERENCES client_pulse_links(id) ON DELETE SET NULL,
  client_name VARCHAR(150) NOT NULL,
  action_type VARCHAR(30) NOT NULL,
  message TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_cpf_project ON client_pulse_feedback(project_id, created_at DESC);

CREATE TABLE IF NOT EXISTS company_notification_channels (
  company_id UUID PRIMARY KEY REFERENCES companies(id) ON DELETE CASCADE,
  slack_webhook_url TEXT,
  teams_webhook_url TEXT,
  smtp_enabled BOOLEAN NOT NULL DEFAULT FALSE,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
