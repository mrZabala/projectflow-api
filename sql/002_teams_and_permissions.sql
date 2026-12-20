-- 002_teams_and_permissions.sql
-- Agrega soporte para Teams, roles personalizados por proyecto y matriz granular de permisos.

-- 1. Extender roles para soportar grupos personalizados por proyecto
ALTER TABLE roles
    ADD COLUMN IF NOT EXISTS project_id UUID REFERENCES projects(id) ON DELETE CASCADE,
    ADD COLUMN IF NOT EXISTS description TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS idx_roles_project_name
    ON roles (project_id, LOWER(name)) WHERE project_id IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS idx_roles_system_name
    ON roles (scope, LOWER(name)) WHERE project_id IS NULL;

-- 2. Extender permissions con categoría, etiqueta legible y bandera requires_basic
ALTER TABLE permissions
    ADD COLUMN IF NOT EXISTS category VARCHAR(40) NOT NULL DEFAULT 'General',
    ADD COLUMN IF NOT EXISTS label VARCHAR(150),
    ADD COLUMN IF NOT EXISTS requires_basic BOOLEAN NOT NULL DEFAULT FALSE;

-- 3. Tabla de Teams (equipos dentro de un proyecto)
CREATE TABLE IF NOT EXISTS teams (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    project_id UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    name VARCHAR(150) NOT NULL,
    description TEXT,
    is_default BOOLEAN NOT NULL DEFAULT FALSE,
    role_id UUID REFERENCES roles(id) ON DELETE SET NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (project_id, name)
);

-- 4. Tabla de miembros de cada Team
CREATE TABLE IF NOT EXISTS team_members (
    team_id UUID NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    is_admin BOOLEAN NOT NULL DEFAULT FALSE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (team_id, user_id)
);

CREATE INDEX IF NOT EXISTS idx_teams_project_id ON teams (project_id);
CREATE INDEX IF NOT EXISTS idx_team_members_user_id ON team_members (user_id);

-- 5. Insertar / actualizar permisos granulares de ProjectFlow
INSERT INTO permissions (code, label, description, category, requires_basic) VALUES
    -- General
    ('project.view', 'Ver información del proyecto', 'Permite acceder y visualizar los datos básicos del proyecto', 'General', FALSE),
    ('project.edit', 'Editar información del proyecto', 'Permite modificar nombre y descripción del proyecto', 'General', TRUE),
    ('project.delete', 'Eliminar proyecto', 'Permite eliminar o archivar permanentemente el proyecto', 'General', TRUE),
    ('project.manage_visibility', 'Cambiar visibilidad del proyecto', 'Permite alternar entre Privado y Público', 'General', TRUE),
    ('project.manage_teams', 'Administrar equipos (Teams)', 'Permite crear, editar, eliminar equipos y asignar sus miembros', 'General', TRUE),
    ('project.manage_permissions', 'Administrar permisos y admins', 'Permite gestionar administradores y la matriz Allow/Deny/Not set', 'General', TRUE),
    -- Boards / Ágil
    ('workitem.create', 'Crear Work Items', 'Crear Épicas, User Stories, Tasks o Bugs', 'Boards', FALSE),
    ('workitem.edit', 'Editar Work Items', 'Editar Work Items existentes', 'Boards', FALSE),
    ('workitem.delete', 'Eliminar Work Items', 'Eliminar Work Items del proyecto', 'Boards', TRUE),
    ('workitem.move_state', 'Mover tarjetas en el tablero', 'Cambiar el estado de los Work Items en el tablero', 'Boards', TRUE),
    ('backlog.reorder', 'Reordenar Product Backlog', 'Reordenar y priorizar el Product Backlog', 'Boards', TRUE),
    ('sprint.manage', 'Gestionar Sprints / Iteraciones', 'Crear, editar y cerrar Sprints', 'Boards', TRUE),
    ('board.configure', 'Configurar tablero Kanban', 'Configurar columnas, límites WIP y reglas del tablero', 'Boards', TRUE)
ON CONFLICT (code) DO UPDATE SET
    label = EXCLUDED.label,
    description = EXCLUDED.description,
    category = EXCLUDED.category,
    requires_basic = EXCLUDED.requires_basic;

-- 6. Seed de permisos base para los roles de sistema (solo si no existen)
-- Project Admin: todos los permisos en ALLOW
INSERT INTO role_permissions (role_id, permission_id, effect)
SELECT r.id, p.id, 'ALLOW'
FROM roles r
CROSS JOIN permissions p
WHERE r.project_id IS NULL
  AND LOWER(r.name) = 'project admin'
  AND p.category IN ('General', 'Boards')
  AND p.code IN (
    'project.view','project.edit','project.delete','project.manage_visibility',
    'project.manage_teams','project.manage_permissions',
    'workitem.create','workitem.edit','workitem.delete','workitem.move_state',
    'backlog.reorder','sprint.manage','board.configure'
  )
ON CONFLICT (role_id, permission_id) DO NOTHING;

-- Contributor: ver proyecto + trabajo diario en Boards
INSERT INTO role_permissions (role_id, permission_id, effect)
SELECT r.id, p.id, 'ALLOW'
FROM roles r
CROSS JOIN permissions p
WHERE r.project_id IS NULL
  AND LOWER(r.name) = 'contributor'
  AND p.code IN ('project.view','workitem.create','workitem.edit','workitem.move_state','backlog.reorder')
ON CONFLICT (role_id, permission_id) DO NOTHING;

-- Reader: solo lectura
INSERT INTO role_permissions (role_id, permission_id, effect)
SELECT r.id, p.id, 'ALLOW'
FROM roles r
CROSS JOIN permissions p
WHERE r.project_id IS NULL
  AND LOWER(r.name) = 'reader'
  AND p.code IN ('project.view')
ON CONFLICT (role_id, permission_id) DO NOTHING;

-- Stakeholder: ver proyecto y crear/editar work items básicos
INSERT INTO role_permissions (role_id, permission_id, effect)
SELECT r.id, p.id, 'ALLOW'
FROM roles r
CROSS JOIN permissions p
WHERE r.project_id IS NULL
  AND LOWER(r.name) = 'stakeholder'
  AND p.code IN ('project.view','workitem.create','workitem.edit')
ON CONFLICT (role_id, permission_id) DO NOTHING;
