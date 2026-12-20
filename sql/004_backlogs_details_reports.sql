-- 004_backlogs_details_reports.sql
-- Backlogs independientes, detalle/comentarios/enlaces de Work Items, soporte ISSUE/TO_DO y métricas de tiempo.

-- 1. Backlogs nombrados por proyecto
CREATE TABLE IF NOT EXISTS backlogs (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    project_id UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    name VARCHAR(150) NOT NULL,
    description TEXT,
    status VARCHAR(20) NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'INACTIVE')),
    created_by UUID NOT NULL REFERENCES users(id),
    created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_backlogs_project_id ON backlogs (project_id);

-- 2. Ampliar work_items
ALTER TABLE work_items
    ADD COLUMN IF NOT EXISTS backlog_id UUID REFERENCES backlogs(id) ON DELETE SET NULL,
    ADD COLUMN IF NOT EXISTS reason VARCHAR(60) DEFAULT 'New',
    ADD COLUMN IF NOT EXISTS effort DECIMAL(6,2),
    ADD COLUMN IF NOT EXISTS started_at TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS completed_at TIMESTAMPTZ;

CREATE INDEX IF NOT EXISTS idx_work_items_backlog_id ON work_items (backlog_id);

-- Ampliar CHECK constraints de type (agregar ISSUE) y state (agregar TO_DO)
DO $$
DECLARE
    c_name TEXT;
BEGIN
    SELECT conname INTO c_name
    FROM pg_constraint
    WHERE conrelid = 'work_items'::regclass
      AND contype = 'c'
      AND pg_get_constraintdef(oid) LIKE '%USER_STORY%';
    IF c_name IS NOT NULL THEN
        EXECUTE format('ALTER TABLE work_items DROP CONSTRAINT %I', c_name);
    END IF;

    SELECT conname INTO c_name
    FROM pg_constraint
    WHERE conrelid = 'work_items'::regclass
      AND contype = 'c'
      AND pg_get_constraintdef(oid) LIKE '%RESOLVED%';
    IF c_name IS NOT NULL THEN
        EXECUTE format('ALTER TABLE work_items DROP CONSTRAINT %I', c_name);
    END IF;
END $$;

ALTER TABLE work_items
    ADD CONSTRAINT work_items_type_check CHECK (type IN ('EPIC', 'USER_STORY', 'ISSUE', 'TASK', 'BUG')),
    ADD CONSTRAINT work_items_state_check CHECK (state IN ('NEW', 'TO_DO', 'ACTIVE', 'RESOLVED', 'CLOSED'));

-- 3. Comentarios / Discussion
CREATE TABLE IF NOT EXISTS work_item_comments (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    work_item_id UUID NOT NULL REFERENCES work_items(id) ON DELETE CASCADE,
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    content TEXT NOT NULL,
    created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_work_item_comments_item_id ON work_item_comments (work_item_id);

-- 4. Relaciones entre Work Items (Related Work)
CREATE TABLE IF NOT EXISTS work_item_links (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    source_item_id UUID NOT NULL REFERENCES work_items(id) ON DELETE CASCADE,
    target_item_id UUID NOT NULL REFERENCES work_items(id) ON DELETE CASCADE,
    link_type VARCHAR(20) NOT NULL CHECK (link_type IN ('PARENT', 'CHILD', 'RELATED')),
    created_at TIMESTAMPTZ DEFAULT NOW(),
    UNIQUE (source_item_id, target_item_id, link_type)
);

CREATE INDEX IF NOT EXISTS idx_work_item_links_source ON work_item_links (source_item_id);
CREATE INDEX IF NOT EXISTS idx_work_item_links_target ON work_item_links (target_item_id);
