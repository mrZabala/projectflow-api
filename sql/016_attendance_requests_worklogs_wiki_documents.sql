CREATE TABLE IF NOT EXISTS user_daily_worklogs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  project_id UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  sprint_id UUID REFERENCES sprints(id) ON DELETE SET NULL,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  work_item_id UUID REFERENCES work_items(id) ON DELETE SET NULL,
  work_date DATE NOT NULL DEFAULT CURRENT_DATE,
  hours_logged DECIMAL(5,2) NOT NULL CHECK (hours_logged > 0 AND hours_logged <= 24),
  note TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_worklogs_user_date
  ON user_daily_worklogs (company_id, user_id, work_date DESC);
CREATE INDEX IF NOT EXISTS idx_worklogs_sprint_date
  ON user_daily_worklogs (company_id, sprint_id, work_date);
CREATE INDEX IF NOT EXISTS idx_worklogs_item
  ON user_daily_worklogs (work_item_id) WHERE work_item_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS company_attendance_settings (
  company_id UUID PRIMARY KEY REFERENCES companies(id) ON DELETE CASCADE,
  daily_work_hours DECIMAL(4,2) NOT NULL DEFAULT 8.0 CHECK (daily_work_hours > 0 AND daily_work_hours <= 24),
  allowed_break_minutes INT NOT NULL DEFAULT 30 CHECK (allowed_break_minutes >= 0 AND allowed_break_minutes <= 600),
  allow_multiple_breaks BOOLEAN NOT NULL DEFAULT TRUE,
  require_work_mode BOOLEAN NOT NULL DEFAULT TRUE,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS attendance_sessions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  work_date DATE NOT NULL DEFAULT CURRENT_DATE,
  work_mode VARCHAR(20) CHECK (work_mode IN ('REMOTE', 'ON_SITE')),
  current_status VARCHAR(20) NOT NULL DEFAULT 'WORKING'
    CHECK (current_status IN ('WORKING', 'ON_BREAK', 'RESTROOM', 'CLOCKED_OUT')),
  clock_in_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  clock_out_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (company_id, user_id, work_date),
  CHECK (
    (current_status = 'CLOCKED_OUT' AND clock_out_at IS NOT NULL)
    OR (current_status <> 'CLOCKED_OUT' AND clock_out_at IS NULL)
  )
);

CREATE INDEX IF NOT EXISTS idx_attendance_sessions_company_date
  ON attendance_sessions (company_id, work_date DESC, current_status);

CREATE TABLE IF NOT EXISTS attendance_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  session_id UUID NOT NULL REFERENCES attendance_sessions(id) ON DELETE CASCADE,
  company_id UUID NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  event_type VARCHAR(25) NOT NULL CHECK (event_type IN (
    'CLOCK_IN', 'BREAK_START', 'BREAK_END', 'RESTROOM_START', 'RESTROOM_END', 'CLOCK_OUT'
  )),
  event_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  note TEXT
);

CREATE INDEX IF NOT EXISTS idx_attendance_events_session
  ON attendance_events (session_id, event_at DESC);
CREATE INDEX IF NOT EXISTS idx_attendance_events_company_user
  ON attendance_events (company_id, user_id, event_at DESC);

CREATE TABLE IF NOT EXISTS employee_requests (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  request_type VARCHAR(30) NOT NULL CHECK (request_type IN (
    'EXCUSE', 'CLAIM', 'SCHEDULE_ADJUSTMENT', 'OTHER'
  )),
  subject VARCHAR(200) NOT NULL,
  description TEXT NOT NULL,
  incident_date DATE,
  evidence_url VARCHAR(500),
  status VARCHAR(25) NOT NULL DEFAULT 'PENDING' CHECK (status IN (
    'PENDING', 'IN_REVIEW', 'APPROVED', 'REJECTED'
  )),
  reviewed_by UUID REFERENCES users(id) ON DELETE SET NULL,
  resolution_note TEXT,
  reviewed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_employee_requests_company_status
  ON employee_requests (company_id, status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_employee_requests_user
  ON employee_requests (user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS project_wiki_pages (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  project_id UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  parent_id UUID REFERENCES project_wiki_pages(id) ON DELETE SET NULL,
  title VARCHAR(200) NOT NULL,
  slug VARCHAR(220) NOT NULL,
  content_markdown TEXT NOT NULL DEFAULT '',
  created_by UUID NOT NULL REFERENCES users(id),
  updated_by UUID REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (project_id, slug)
);

CREATE INDEX IF NOT EXISTS idx_project_wiki_pages_tree
  ON project_wiki_pages (company_id, project_id, parent_id, title);

CREATE TABLE IF NOT EXISTS project_documents (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  project_id UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  title VARCHAR(200) NOT NULL,
  file_name VARCHAR(255) NOT NULL,
  mime_type VARCHAR(120) NOT NULL,
  file_size_bytes BIGINT NOT NULL CHECK (file_size_bytes > 0 AND file_size_bytes <= 15728640),
  storage_url VARCHAR(500) NOT NULL UNIQUE,
  category VARCHAR(50) NOT NULL DEFAULT 'GENERAL'
    CHECK (category IN ('SPEC', 'CONTRACT', 'DIAGRAM', 'MANUAL', 'GENERAL')),
  uploaded_by UUID NOT NULL REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_project_documents_project_created
  ON project_documents (company_id, project_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_project_documents_category
  ON project_documents (company_id, project_id, category, created_at DESC);

ALTER TABLE user_daily_worklogs ENABLE ROW LEVEL SECURITY;
ALTER TABLE company_attendance_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE attendance_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE attendance_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE employee_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE project_wiki_pages ENABLE ROW LEVEL SECURITY;
ALTER TABLE project_documents ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE user_daily_worklogs FROM anon, authenticated;
REVOKE ALL ON TABLE company_attendance_settings FROM anon, authenticated;
REVOKE ALL ON TABLE attendance_sessions FROM anon, authenticated;
REVOKE ALL ON TABLE attendance_events FROM anon, authenticated;
REVOKE ALL ON TABLE employee_requests FROM anon, authenticated;
REVOKE ALL ON TABLE project_wiki_pages FROM anon, authenticated;
REVOKE ALL ON TABLE project_documents FROM anon, authenticated;

INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES
  ('project-documents', 'project-documents', FALSE, 15728640, ARRAY[
    'application/pdf', 'application/msword',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    'application/vnd.ms-excel',
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    'application/vnd.ms-powerpoint',
    'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    'text/plain', 'text/markdown', 'text/csv',
    'image/png', 'image/jpeg', 'image/webp'
  ]),
  ('employee-evidence', 'employee-evidence', FALSE, 15728640, ARRAY[
    'application/pdf', 'image/png', 'image/jpeg', 'image/webp', 'text/plain'
  ])
ON CONFLICT (id) DO UPDATE
SET public = FALSE,
    file_size_limit = EXCLUDED.file_size_limit,
    allowed_mime_types = EXCLUDED.allowed_mime_types;
