-- Extensiones necesarias
CREATE EXTENSION IF NOT EXISTS "pgcrypto";

-- 1. USUARIOS (SuperAdmin, Dueños y Empleados)
CREATE TABLE IF NOT EXISTS users (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    full_name VARCHAR(150) NOT NULL,
    email VARCHAR(150) NOT NULL,
    password_hash VARCHAR(255) NOT NULL,
    account_type VARCHAR(20) NOT NULL DEFAULT 'EMPLOYEE'
        CHECK (account_type IN ('SUPER_ADMIN', 'OWNER', 'EMPLOYEE')),
    company_id UUID,
    access_level VARCHAR(20) NOT NULL DEFAULT 'BASIC'
        CHECK (access_level IN ('BASIC', 'STAKEHOLDER')),
    max_companies INT NOT NULL DEFAULT 1,
    max_projects_per_company INT NOT NULL DEFAULT 3,
    max_employees INT NOT NULL DEFAULT 10,
    must_change_password BOOLEAN NOT NULL DEFAULT FALSE,
    status VARCHAR(20) NOT NULL DEFAULT 'ACTIVE'
        CHECK (status IN ('INVITED', 'ACTIVE', 'DISABLED')),
    last_accessed_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ DEFAULT NOW(),
    updated_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_users_global_email
    ON users (LOWER(email)) WHERE company_id IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS idx_users_company_email
    ON users (company_id, LOWER(email)) WHERE company_id IS NOT NULL;

-- 2. EMPRESAS (Pertenecen a un OWNER)
CREATE TABLE IF NOT EXISTS companies (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    owner_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name VARCHAR(150) NOT NULL,
    slug VARCHAR(100) UNIQUE NOT NULL,
    email_domain VARCHAR(100) NOT NULL,
    description TEXT,
    status VARCHAR(20) NOT NULL DEFAULT 'ACTIVE'
        CHECK (status IN ('ACTIVE', 'SUSPENDED')),
    created_at TIMESTAMPTZ DEFAULT NOW(),
    updated_at TIMESTAMPTZ DEFAULT NOW()
);

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint WHERE conname = 'fk_users_company'
    ) THEN
        ALTER TABLE users
        ADD CONSTRAINT fk_users_company FOREIGN KEY (company_id)
        REFERENCES companies(id) ON DELETE CASCADE;
    END IF;
END $$;

-- 3. PROYECTOS / ORGANIZACIONES (Dentro de una Empresa)
CREATE TABLE IF NOT EXISTS projects (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    company_id UUID NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
    name VARCHAR(150) NOT NULL,
    slug VARCHAR(100) NOT NULL,
    description TEXT,
    process_template VARCHAR(20) NOT NULL DEFAULT 'SCRUM'
        CHECK (process_template IN ('SCRUM', 'KANBAN', 'AGILE')),
    visibility VARCHAR(20) NOT NULL DEFAULT 'PRIVATE'
        CHECK (visibility IN ('PRIVATE', 'PUBLIC')),
    status VARCHAR(20) NOT NULL DEFAULT 'ACTIVE'
        CHECK (status IN ('ACTIVE', 'ARCHIVED')),
    created_at TIMESTAMPTZ DEFAULT NOW(),
    UNIQUE (company_id, slug)
);

-- 4. REFRESH TOKENS
CREATE TABLE IF NOT EXISTS refresh_tokens (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    token_hash VARCHAR(255) NOT NULL,
    expires_at TIMESTAMPTZ NOT NULL,
    revoked BOOLEAN DEFAULT FALSE,
    created_at TIMESTAMPTZ DEFAULT NOW()
);

-- 5. SOLICITUDES DE CAMBIO DE CONTRASEÑA (Solo Dueños -> BackOffice)
CREATE TABLE IF NOT EXISTS password_reset_requests (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    reason TEXT,
    status VARCHAR(20) NOT NULL DEFAULT 'PENDING'
        CHECK (status IN ('PENDING', 'RESOLVED', 'REJECTED')),
    resolved_by UUID REFERENCES users(id) ON DELETE SET NULL,
    resolved_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ DEFAULT NOW()
);

-- 6. MOTOR DE ROLES Y PERMISOS GRANULARES
CREATE TABLE IF NOT EXISTS roles (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    name VARCHAR(80) NOT NULL,
    scope VARCHAR(20) NOT NULL CHECK (scope IN ('COMPANY', 'PROJECT', 'TEAM')),
    is_system BOOLEAN DEFAULT TRUE
);

CREATE TABLE IF NOT EXISTS permissions (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    code VARCHAR(100) UNIQUE NOT NULL,
    description TEXT
);

CREATE TABLE IF NOT EXISTS role_permissions (
    role_id UUID NOT NULL REFERENCES roles(id) ON DELETE CASCADE,
    permission_id UUID NOT NULL REFERENCES permissions(id) ON DELETE CASCADE,
    effect VARCHAR(10) NOT NULL CHECK (effect IN ('ALLOW', 'DENY')),
    PRIMARY KEY (role_id, permission_id)
);

CREATE TABLE IF NOT EXISTS user_role_assignments (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    role_id UUID NOT NULL REFERENCES roles(id) ON DELETE CASCADE,
    resource_type VARCHAR(20) NOT NULL CHECK (resource_type IN ('COMPANY', 'PROJECT', 'TEAM', 'AREA')),
    resource_id UUID NOT NULL,
    created_at TIMESTAMPTZ DEFAULT NOW()
);

-- SEED DE ROLES Y PERMISOS BASE
INSERT INTO roles (name, scope, is_system) VALUES
('Company Admin', 'COMPANY', TRUE),
('Project Admin', 'PROJECT', TRUE),
('Contributor', 'PROJECT', TRUE),
('Reader', 'PROJECT', TRUE),
('Stakeholder', 'PROJECT', TRUE)
ON CONFLICT DO NOTHING;

INSERT INTO permissions (code, description) VALUES
('company.edit', 'Editar nombre, info y dominio de correo de la empresa'),
('project.create', 'Crear nuevos proyectos dentro de la empresa'),
('employee.manage', 'Crear, editar y desactivar empleados de la empresa'),
('workitem.create', 'Crear Épicas, User Stories, Tasks o Bugs'),
('workitem.edit', 'Editar Work Items'),
('workitem.delete', 'Eliminar Work Items'),
('workitem.move_state', 'Mover tarjetas de estado en el tablero'),
('backlog.reorder', 'Reordenar y priorizar el Product Backlog'),
('sprint.manage', 'Crear y gestionar Sprints / Iteraciones'),
('board.configure', 'Configurar columnas, límites WIP y reglas del tablero')
ON CONFLICT (code) DO NOTHING;
