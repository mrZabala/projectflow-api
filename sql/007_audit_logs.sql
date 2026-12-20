-- 007_audit_logs.sql
-- Tabla inmutable de Auditoría (solo INSERT y SELECT)

CREATE TABLE IF NOT EXISTS audit_logs (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    company_id UUID REFERENCES companies(id) ON DELETE SET NULL, -- NULL = BackOffice global
    project_id UUID REFERENCES projects(id) ON DELETE SET NULL,
    actor_id UUID REFERENCES users(id) ON DELETE SET NULL,
    actor_role VARCHAR(30) NOT NULL,        -- 'SUPER_ADMIN', 'OWNER', 'EMPLOYEE', 'SYSTEM'
    actor_email VARCHAR(255),

    action VARCHAR(80) NOT NULL,            -- ej: 'WORK_ITEM_STATE_CHANGED'
    entity_type VARCHAR(50) NOT NULL,       -- 'COMPANY', 'USER', 'PROJECT', 'WORK_ITEM', 'ROLE_PERMISSION', 'DEPENDENCY'
    entity_id UUID,

    changes_json JSONB,                     -- { before: {...}, after: {...} }
    metadata JSONB NOT NULL DEFAULT '{}'::jsonb, -- { ip, user_agent, request_id, reason, entity_label }
    severity VARCHAR(15) NOT NULL DEFAULT 'INFO' CHECK (severity IN ('INFO', 'WARNING', 'CRITICAL')),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_audit_company_created ON audit_logs (company_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_audit_project_created ON audit_logs (project_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_audit_actor ON audit_logs (actor_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_audit_action ON audit_logs (action, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_audit_severity ON audit_logs (severity, created_at DESC);
