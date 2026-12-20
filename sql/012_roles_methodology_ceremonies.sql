ALTER TABLE users
  ADD COLUMN IF NOT EXISTS phone VARCHAR(50),
  ADD COLUMN IF NOT EXISTS job_title VARCHAR(150);

ALTER TABLE projects
  ADD COLUMN IF NOT EXISTS methodology VARCHAR(20);

UPDATE projects
SET methodology = CASE
  WHEN process_template = 'SCRUM' THEN 'SCRUM'
  WHEN process_template = 'KANBAN' THEN 'KANBAN'
  ELSE 'SCRUM'
END
WHERE methodology IS NULL;

ALTER TABLE projects
  ALTER COLUMN methodology SET DEFAULT 'SCRUM',
  ALTER COLUMN methodology SET NOT NULL;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'projects_methodology_check'
  ) THEN
    ALTER TABLE projects
      ADD CONSTRAINT projects_methodology_check
      CHECK (methodology IN ('SCRUM', 'KANBAN', 'SIMPLE'));
  END IF;
END $$;

UPDATE roles
SET name = 'Developer',
    description = 'Construye funcionalidad, crea y mantiene tareas, mueve tarjetas y vincula ramas o Pull Requests.'
WHERE project_id IS NULL
  AND LOWER(name) = 'contributor';

INSERT INTO permissions (code, label, description, category, requires_basic) VALUES
  ('ceremony.manage', 'Gestionar ceremonias Scrum', 'Crear, iniciar, finalizar y documentar ceremonias Scrum', 'Agile', TRUE),
  ('ceremony.view', 'Ver ceremonias Scrum', 'Consultar las ceremonias Scrum del proyecto', 'Agile', FALSE)
ON CONFLICT (code) DO UPDATE SET
  label = EXCLUDED.label,
  description = EXCLUDED.description,
  category = EXCLUDED.category,
  requires_basic = EXCLUDED.requires_basic;

INSERT INTO roles (name, scope, is_system, project_id, description)
SELECT role_name, 'PROJECT', TRUE, NULL, role_description
FROM (
  VALUES
    ('Product Owner', 'Gestiona el Product Backlog, prioriza el valor y participa en Sprint Review.'),
    ('Scrum Master', 'Facilita Scrum, gestiona Sprints, bloqueos, dependencias y ceremonias.'),
    ('Team Leader', 'Lidera la ejecución, asigna tareas y coordina equipos y entregas.'),
    ('Developer', 'Construye funcionalidad y mantiene sus tareas, ramas y Pull Requests.'),
    ('QA', 'Valida calidad, crea defectos y controla el flujo Resolved / Active / Closed.'),
    ('Stakeholder', 'Consulta avances y participa con feedback y sugerencias.'),
    ('Reader', 'Tiene acceso de solo lectura a los módulos autorizados.')
) AS seed(role_name, role_description)
WHERE NOT EXISTS (
  SELECT 1 FROM roles r
  WHERE r.project_id IS NULL
    AND LOWER(r.name) = LOWER(seed.role_name)
);

UPDATE roles
SET description = CASE LOWER(name)
  WHEN 'product owner' THEN 'Gestiona el Product Backlog, prioriza el valor y participa en Sprint Review.'
  WHEN 'scrum master' THEN 'Facilita Scrum, gestiona Sprints, bloqueos, dependencias y ceremonias.'
  WHEN 'team leader' THEN 'Lidera la ejecución, asigna tareas y coordina equipos y entregas.'
  WHEN 'developer' THEN 'Construye funcionalidad y mantiene sus tareas, ramas y Pull Requests.'
  WHEN 'qa' THEN 'Valida calidad, crea defectos y controla el flujo Resolved / Active / Closed.'
  WHEN 'stakeholder' THEN 'Consulta avances y participa con feedback y sugerencias.'
  WHEN 'reader' THEN 'Tiene acceso de solo lectura a los módulos autorizados.'
  ELSE description
END
WHERE project_id IS NULL;

INSERT INTO role_permissions (role_id, permission_id, effect)
SELECT r.id, p.id, 'ALLOW'
FROM roles r
CROSS JOIN permissions p
WHERE r.project_id IS NULL
  AND (
    (LOWER(r.name) = 'project admin')
    OR (LOWER(r.name) = 'product owner' AND p.code IN (
      'project.view','workitem.create','workitem.edit','backlog.reorder','sprint.manage',
      'workitem.move_state','ceremony.manage','ceremony.view','board.configure'
    ))
    OR (LOWER(r.name) = 'scrum master' AND p.code IN (
      'project.view','sprint.manage','backlog.reorder','workitem.move_state',
      'ceremony.manage','ceremony.view','board.configure'
    ))
    OR (LOWER(r.name) = 'team leader' AND p.code IN (
      'project.view','workitem.create','workitem.edit','workitem.move_state',
      'backlog.reorder','sprint.manage','ceremony.manage','ceremony.view',
      'board.configure'
    ))
    OR (LOWER(r.name) = 'developer' AND p.code IN (
      'project.view','workitem.create','workitem.edit','workitem.move_state','ceremony.view'
    ))
    OR (LOWER(r.name) = 'qa' AND p.code IN (
      'project.view','workitem.create','workitem.edit','workitem.move_state','ceremony.view'
    ))
    OR (LOWER(r.name) = 'stakeholder' AND p.code IN (
      'project.view','workitem.create','ceremony.view'
    ))
    OR (LOWER(r.name) = 'reader' AND p.code IN (
      'project.view','ceremony.view'
    ))
  )
ON CONFLICT (role_id, permission_id) DO NOTHING;

CREATE TABLE IF NOT EXISTS scrum_ceremonies (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  project_id UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  sprint_id UUID REFERENCES sprints(id) ON DELETE SET NULL,
  ceremony_type VARCHAR(30) NOT NULL CHECK (ceremony_type IN (
    'SPRINT_PLANNING','DAILY_SCRUM','SPRINT_REVIEW','SPRINT_RETROSPECTIVE','BACKLOG_REFINEMENT'
  )),
  title VARCHAR(200) NOT NULL,
  status VARCHAR(20) NOT NULL DEFAULT 'SCHEDULED' CHECK (status IN (
    'SCHEDULED','IN_PROGRESS','COMPLETED','CANCELLED'
  )),
  facilitator_id UUID REFERENCES users(id) ON DELETE SET NULL,
  scheduled_at TIMESTAMPTZ NOT NULL,
  started_at TIMESTAMPTZ,
  ended_at TIMESTAMPTZ,
  duration_minutes INT,
  participants_ids UUID[] NOT NULL DEFAULT '{}',
  notes TEXT,
  action_items JSONB NOT NULL DEFAULT '[]'::jsonb,
  created_by UUID NOT NULL REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_ceremonies_project_sprint
  ON scrum_ceremonies (project_id, sprint_id, scheduled_at DESC);
