-- 006_auto_assign.sql
-- Motor de Auto-Asignación Inteligente por Capacidad (Smart Auto-Assign)

-- 1. Configuración de Auto-Asignación por Empresa
CREATE TABLE IF NOT EXISTS company_auto_assign_settings (
    company_id UUID PRIMARY KEY REFERENCES companies(id) ON DELETE CASCADE,
    mode VARCHAR(20) NOT NULL DEFAULT 'OFF' CHECK (mode IN ('OFF', 'SUGGEST', 'AUTO')),
    capacity_type VARCHAR(20) NOT NULL DEFAULT 'TASK_COUNT' CHECK (capacity_type IN ('TASK_COUNT', 'SPRINT_HOURS')),
    max_active_tasks INT NOT NULL DEFAULT 2 CHECK (max_active_tasks >= 1),
    daily_work_hours DECIMAL(4,2) NOT NULL DEFAULT 8.0 CHECK (daily_work_hours > 0),
    allowed_types TEXT[] NOT NULL DEFAULT ARRAY['TASK', 'BUG', 'ISSUE', 'USER_STORY'],
    only_active_sprints BOOLEAN NOT NULL DEFAULT TRUE,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 2. Override opcional por Empleado
CREATE TABLE IF NOT EXISTS user_capacity_settings (
    user_id UUID PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    company_id UUID NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
    mode VARCHAR(20) CHECK (mode IN ('OFF', 'SUGGEST', 'AUTO')),
    capacity_type VARCHAR(20) CHECK (capacity_type IN ('TASK_COUNT', 'SPRINT_HOURS')),
    max_active_tasks INT CHECK (max_active_tasks IS NULL OR max_active_tasks >= 1),
    daily_work_hours DECIMAL(4,2) CHECK (daily_work_hours IS NULL OR daily_work_hours > 0),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_user_capacity_settings_company
    ON user_capacity_settings(company_id);

-- 3. Auditoría de Auto-Asignaciones y Esfuerzo
ALTER TABLE work_items
    ADD COLUMN IF NOT EXISTS assigned_by_system BOOLEAN NOT NULL DEFAULT FALSE,
    ADD COLUMN IF NOT EXISTS auto_assigned_at TIMESTAMPTZ;

CREATE TABLE IF NOT EXISTS auto_assign_logs (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    company_id UUID NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    work_item_id UUID NOT NULL REFERENCES work_items(id) ON DELETE CASCADE,
    project_id UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    reason VARCHAR(255) NOT NULL,
    status VARCHAR(20) NOT NULL DEFAULT 'ASSIGNED' CHECK (status IN ('ASSIGNED', 'SUGGESTED', 'ACCEPTED', 'REJECTED')),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_auto_assign_logs_company_status
    ON auto_assign_logs(company_id, status, created_at DESC);
