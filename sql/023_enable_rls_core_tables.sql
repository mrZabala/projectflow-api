-- Habilita Row Level Security (RLS) en todas las tablas core (001-014) para proteger acceso directo PostgREST en Supabase.
-- El backend Express conecta con el rol de base de datos propietario/service que omite RLS automáticamente.

DO $$
DECLARE
  tbl TEXT;
  core_tables TEXT[] := ARRAY[
    'users',
    'companies',
    'projects',
    'project_members',
    'project_roles',
    'project_role_permissions',
    'work_items',
    'work_item_comments',
    'work_item_attachments',
    'work_item_dependencies',
    'sprints',
    'area_paths',
    'ceremonies',
    'refresh_tokens',
    'password_reset_requests',
    'audit_logs',
    'notifications',
    'project_repositories',
    'pull_requests',
    'client_pulse_links',
    'blueprints',
    'wiki_pages',
    'project_documents',
    'automation_rules',
    'outbound_webhooks'
  ];
BEGIN
  FOREACH tbl IN ARRAY core_tables LOOP
    IF EXISTS (
      SELECT 1 FROM information_schema.tables
      WHERE table_schema = 'public' AND table_name = tbl
    ) THEN
      EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY;', tbl);
    END IF;
  END LOOP;
END $$;
