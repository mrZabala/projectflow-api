-- 009_autopilot_notifications_inbox.sql
-- Notificaciones In-App, modo WAITING_CLIENT (pausa de Cycle Time) y Client Pulse Links

-- 1. Notificaciones In-App por usuario y empresa
CREATE TABLE IF NOT EXISTS notifications (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    company_id UUID NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
    project_id UUID REFERENCES projects(id) ON DELETE CASCADE,
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    type VARCHAR(40) NOT NULL,
    title VARCHAR(200) NOT NULL,
    message TEXT NOT NULL,
    entity_type VARCHAR(40),
    entity_id UUID,
    is_read BOOLEAN NOT NULL DEFAULT FALSE,
    read_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_notifications_user_unread ON notifications (user_id, is_read, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_notifications_company_user ON notifications (company_id, user_id, created_at DESC);

-- 2. Flag WAITING_CLIENT y pausa de Cycle Time en work_items
ALTER TABLE work_items
  ADD COLUMN IF NOT EXISTS is_waiting_client BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS waiting_client_reason TEXT,
  ADD COLUMN IF NOT EXISTS waiting_client_since TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS total_paused_seconds BIGINT NOT NULL DEFAULT 0;

-- 3. Enlaces públicos de solo lectura para clientes (Client Pulse Link)
CREATE TABLE IF NOT EXISTS client_pulse_links (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    company_id UUID NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
    project_id UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    token_hash VARCHAR(255) NOT NULL UNIQUE,
    label VARCHAR(120) NOT NULL,
    expires_at TIMESTAMPTZ NOT NULL,
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    created_by UUID NOT NULL REFERENCES users(id),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_client_pulse_links_project ON client_pulse_links (project_id, is_active);
