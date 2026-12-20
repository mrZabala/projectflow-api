-- 003_work_items_backlog.sql
-- Agrega tablas base para Area Paths, Sprints y Work Items (Backlog).

-- 1. AREA PATHS (Rutas jerárquicas por proyecto)
CREATE TABLE IF NOT EXISTS area_paths (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    project_id UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    parent_id UUID REFERENCES area_paths(id) ON DELETE CASCADE,
    name VARCHAR(100) NOT NULL,
    full_path VARCHAR(255) NOT NULL,
    created_at TIMESTAMPTZ DEFAULT NOW(),
    UNIQUE (project_id, full_path)
);

-- 2. SPRINTS / ITERACIONES
CREATE TABLE IF NOT EXISTS sprints (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    project_id UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    name VARCHAR(100) NOT NULL,
    goal TEXT,
    start_date DATE NOT NULL,
    end_date DATE NOT NULL,
    status VARCHAR(20) NOT NULL DEFAULT 'PLANNED' CHECK (status IN ('PLANNED', 'ACTIVE', 'COMPLETED')),
    created_at TIMESTAMPTZ DEFAULT NOW()
);

-- 3. WORK ITEMS (Épicas, User Stories, Tasks, Bugs)
CREATE TABLE IF NOT EXISTS work_items (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    company_id UUID NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
    project_id UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    parent_id UUID REFERENCES work_items(id) ON DELETE SET NULL,
    area_path_id UUID REFERENCES area_paths(id) ON DELETE SET NULL,
    sprint_id UUID REFERENCES sprints(id) ON DELETE SET NULL,
    assigned_to UUID REFERENCES users(id) ON DELETE SET NULL,
    created_by UUID NOT NULL REFERENCES users(id),

    type VARCHAR(20) NOT NULL CHECK (type IN ('EPIC', 'USER_STORY', 'TASK', 'BUG')),
    title VARCHAR(255) NOT NULL,
    description TEXT,
    state VARCHAR(20) NOT NULL DEFAULT 'NEW' CHECK (state IN ('NEW', 'ACTIVE', 'RESOLVED', 'CLOSED')),
    priority INT NOT NULL DEFAULT 2 CHECK (priority BETWEEN 1 AND 4),
    story_points DECIMAL(5,2),
    estimated_hours DECIMAL(6,2),
    remaining_hours DECIMAL(6,2),
    backlog_order INT NOT NULL DEFAULT 0,
    tags TEXT[] DEFAULT '{}',
    created_at TIMESTAMPTZ DEFAULT NOW(),
    updated_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_area_paths_project ON area_paths (project_id);
CREATE INDEX IF NOT EXISTS idx_sprints_project ON sprints (project_id);
CREATE INDEX IF NOT EXISTS idx_work_items_project_order ON work_items (project_id, backlog_order);
CREATE INDEX IF NOT EXISTS idx_work_items_company_project ON work_items (company_id, project_id);
