CREATE TABLE IF NOT EXISTS company_overtime_settings (
  company_id UUID PRIMARY KEY REFERENCES companies(id) ON DELETE CASCADE,
  standard_monthly_hours DECIMAL(6,2) NOT NULL DEFAULT 190.0 CHECK (standard_monthly_hours > 0),
  weekday_multiplier DECIMAL(4,2) NOT NULL DEFAULT 1.35 CHECK (weekday_multiplier > 0),
  weekend_multiplier DECIMAL(4,2) NOT NULL DEFAULT 2.00 CHECK (weekend_multiplier > 0),
  night_multiplier DECIMAL(4,2) NOT NULL DEFAULT 1.50 CHECK (night_multiplier > 0),
  currency VARCHAR(10) NOT NULL DEFAULT 'DOP',
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS overtime_assignments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  project_id UUID REFERENCES projects(id) ON DELETE SET NULL,
  team_id UUID REFERENCES teams(id) ON DELETE SET NULL,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  assigned_by UUID NOT NULL REFERENCES users(id),
  work_date DATE NOT NULL,
  start_time TIME,
  end_time TIME,
  planned_hours DECIMAL(5,2) NOT NULL CHECK (planned_hours > 0 AND planned_hours <= 16),
  overtime_type VARCHAR(20) NOT NULL DEFAULT 'WEEKDAY'
    CHECK (overtime_type IN ('WEEKDAY', 'NIGHT', 'WEEKEND_HOLIDAY')),
  reason TEXT NOT NULL,
  status VARCHAR(25) NOT NULL DEFAULT 'ASSIGNED'
    CHECK (status IN ('ASSIGNED', 'ACCEPTED', 'DECLINED', 'COMPLETED', 'CANCELLED')),
  employee_response_note TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_overtime_company_date
  ON overtime_assignments (company_id, work_date DESC);
CREATE INDEX IF NOT EXISTS idx_overtime_user_date
  ON overtime_assignments (user_id, work_date DESC);
CREATE INDEX IF NOT EXISTS idx_overtime_project_status
  ON overtime_assignments (project_id, status, work_date DESC);

ALTER TABLE company_overtime_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE overtime_assignments ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE company_overtime_settings, overtime_assignments
  FROM PUBLIC, anon, authenticated;

INSERT INTO permissions (code, label, description, category, requires_basic)
VALUES
  ('overtime.manage', 'Gestionar horas extras', 'Asignar y administrar horas extras del equipo', 'General', FALSE)
ON CONFLICT (code) DO UPDATE SET
  label = EXCLUDED.label,
  description = EXCLUDED.description,
  category = EXCLUDED.category,
  requires_basic = EXCLUDED.requires_basic;

INSERT INTO role_permissions (role_id, permission_id, effect)
SELECT r.id, p.id, 'ALLOW'
FROM roles r
CROSS JOIN permissions p
WHERE LOWER(r.name) IN ('project admin', 'project administrators', 'team leader')
  AND p.code = 'overtime.manage'
ON CONFLICT (role_id, permission_id) DO NOTHING;
